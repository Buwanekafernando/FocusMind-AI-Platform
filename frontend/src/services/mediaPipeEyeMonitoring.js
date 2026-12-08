import { hasUsableEyePose } from "../utils/eyeAspectRatio";

// Match the face-api.js image-side eye order. MediaPipe blendshape names use the subject's sides.
const IMAGE_LEFT = [33, 160, 158, 133, 153, 144];
const IMAGE_RIGHT = [362, 385, 387, 263, 373, 380];
const MODEL_SHA256 = "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff";

export async function createMediaPipeLandmarker({ signal, blendshapes = false } = {}) {
  const base = import.meta.env.BASE_URL;
  const assetRoot = import.meta.env.DEV ? `${base}devtools/` : `${base}mediapipe/`;
  const wasmRoot = import.meta.env.DEV ? `${base}node_modules/@mediapipe/tasks-vision/wasm` : `${assetRoot}wasm`;
  const response = await fetch(`${assetRoot}face_landmarker.task`, { signal });
  if (!response.ok || response.headers.get("content-type")?.includes("text/html")) {
    throw new Error("Local face_landmarker.task is missing. Follow the MediaPipe setup in README.md.");
  }
  const bundle = await response.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", bundle);
  const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (sha256 !== MODEL_SHA256) throw new Error("Unexpected model checksum. Download the versioned model listed in README.md.");
  signal?.throwIfAborted();
  const { FaceLandmarker, FilesetResolver } = await import("@mediapipe/tasks-vision");
  const wasm = await FilesetResolver.forVisionTasks(wasmRoot);
  signal?.throwIfAborted();
  const task = await FaceLandmarker.createFromOptions(wasm, {
    baseOptions: { modelAssetBuffer: new Uint8Array(bundle), delegate: "CPU" },
    runningMode: "VIDEO", numFaces: 2, outputFaceBlendshapes: blendshapes,
    minFaceDetectionConfidence: 0.6, minFacePresenceConfidence: 0.6, minTrackingConfidence: 0.6,
  });
  if (signal?.aborted) {
    task.close();
    signal.throwIfAborted();
  }
  return task;
}

export function toEyeObservation(result, { width, height }, timestamp) {
  const faceCount = result.faceLandmarks.length;
  const observation = { source: "mediapipe", faceCount, timestamp };
  if (faceCount !== 1) return { ...observation, status: faceCount === 0 ? "no-face" : "multiple-faces" };
  const mesh = result.faceLandmarks[0];
  const required = [...IMAGE_LEFT, ...IMAGE_RIGHT, 1];
  if (!required.every((index) => Number.isFinite(mesh[index]?.x) && Number.isFinite(mesh[index]?.y))) {
    return { ...observation, status: "missing-landmarks" };
  }
  const pixel = (index) => ({ x: mesh[index].x * width, y: mesh[index].y * height });
  const leftEye = IMAGE_LEFT.map(pixel);
  const rightEye = IMAGE_RIGHT.map(pixel);
  const nose = Array(4).fill(pixel(1));
  const landmarks = { leftEye, rightEye, nose };
  const inFrame = required.every((index) => mesh[index].x >= 0 && mesh[index].x <= 1 && mesh[index].y >= 0 && mesh[index].y <= 1);
  // Reuse the mesh bounds for expression crops so face-api.js does not run a second detector.
  const bounds = { left: width, right: 0, top: height, bottom: 0 };
  for (const point of mesh) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    bounds.left = Math.min(bounds.left, point.x * width);
    bounds.right = Math.max(bounds.right, point.x * width);
    bounds.top = Math.min(bounds.top, point.y * height);
    bounds.bottom = Math.max(bounds.bottom, point.y * height);
  }
  const x = Math.max(0, Math.floor(bounds.left));
  const y = Math.max(0, Math.floor(bounds.top));
  const cropWidth = Math.min(width, Math.ceil(bounds.right)) - x;
  const cropHeight = Math.min(height, Math.ceil(bounds.bottom)) - y;
  const expressionCrop = cropWidth > 0 && cropHeight > 0 ? { x, y, width: cropWidth, height: cropHeight } : null;
  const coefficients = result.faceBlendshapes?.[0]?.categories ?? [];
  const blink = (name) => coefficients.find((item) => item.categoryName === name)?.score ?? null;
  return {
    ...observation, status: "face-detected", quality: inFrame ? "usable" : "eyes-outside-frame",
    frameSize: { width, height }, landmarks, expressionCrop, eyePoseUsable: hasUsableEyePose(landmarks),
    blinkLeft: blink("eyeBlinkLeft"), blinkRight: blink("eyeBlinkRight"),
  };
}
