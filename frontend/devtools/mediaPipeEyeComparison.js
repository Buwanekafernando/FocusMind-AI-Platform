import { FaceLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";
import { hasUsableEyePose } from "../src/utils/eyeAspectRatio";

// Match the face-api.js image-side eye order. MediaPipe blendshape names use the subject's sides.
const IMAGE_LEFT = [33, 160, 158, 133, 153, 144];
const IMAGE_RIGHT = [362, 385, 387, 263, 373, 380];
const MODEL_SHA256 = "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff";

export async function createMediaPipeLandmarker() {
  const response = await fetch("/devtools/face_landmarker.task");
  if (!response.ok || response.headers.get("content-type")?.includes("text/html")) {
    throw new Error("Local face_landmarker.task is missing. Follow the MediaPipe setup in README.md.");
  }
  const bundle = await response.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", bundle);
  const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (sha256 !== MODEL_SHA256) throw new Error("Unexpected model checksum. Download the versioned model listed in README.md.");
  const wasm = await FilesetResolver.forVisionTasks("/node_modules/@mediapipe/tasks-vision/wasm");
  return FaceLandmarker.createFromOptions(wasm, {
    baseOptions: { modelAssetBuffer: new Uint8Array(bundle), delegate: "CPU" },
    runningMode: "VIDEO", numFaces: 2, outputFaceBlendshapes: true,
    minFaceDetectionConfidence: 0.6, minFacePresenceConfidence: 0.6, minTrackingConfidence: 0.6,
  });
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
  const coefficients = result.faceBlendshapes?.[0]?.categories ?? [];
  const blink = (name) => coefficients.find((item) => item.categoryName === name)?.score ?? null;
  return {
    ...observation, status: "face-detected", quality: inFrame ? "usable" : "eyes-outside-frame",
    landmarks, eyePoseUsable: hasUsableEyePose(landmarks),
    blinkLeft: blink("eyeBlinkLeft"), blinkRight: blink("eyeBlinkRight"),
  };
}
