import * as faceapi from "face-api.js";
import { hasUsableEyePose } from "../utils/eyeAspectRatio";
import { EXPRESSION_LABELS, MONITORING_THRESHOLDS } from "../config/monitoringConfig";

export function extractLandmarkGroups(landmarks) {
  if (!landmarks || landmarks.positions?.length !== 68) return null;
  try {
    const groups = {
      jaw: landmarks.getJawOutline(),
      leftEyebrow: landmarks.getLeftEyeBrow(),
      rightEyebrow: landmarks.getRightEyeBrow(),
      leftEye: landmarks.getLeftEye(),
      rightEye: landmarks.getRightEye(),
      mouth: landmarks.getMouth(),
      nose: landmarks.getNose(),
    };
    const expected = { jaw: 17, leftEyebrow: 5, rightEyebrow: 5, leftEye: 6, rightEye: 6, mouth: 20, nose: 9 };
    return Object.entries(expected).every(([key, length]) => Array.isArray(groups[key])
      && groups[key].length === length
      && groups[key].every((point) => Number.isFinite(point?.x) && Number.isFinite(point?.y))) ? groups : null;
  } catch {
    return null;
  }
}

export function getInputDimensions(input) {
  const width = input?.videoWidth || input?.naturalWidth || input?.width || 0;
  const height = input?.videoHeight || input?.naturalHeight || input?.height || 0;
  const isVideo = typeof input?.videoWidth === "number";
  const ready = !isVideo || input.readyState >= 2;
  return ready && width > 0 && height > 0 ? { width, height } : null;
}

export async function detectFaces(input, { includeLandmarks = false, includeExpressions = true, now = Date.now() } = {}) {
  const frameSize = getInputDimensions(input);
  if (!frameSize) {
    return { status: "waiting", faceCount: 0, observations: [], timestamp: now };
  }
  let landmarkPipelineFailed = false;
  let expressionPipelineFailed = false;
  let detectionTask = faceapi.detectAllFaces(input, new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.1 }));
  let detections;
  if (includeLandmarks) {
    try {
      const landmarkTask = detectionTask.withFaceLandmarks(false);
      if (includeExpressions) {
        try { detections = await landmarkTask.withFaceExpressions(); }
        catch {
          expressionPipelineFailed = true;
          const retryTask = faceapi.detectAllFaces(input, new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.1 }));
          detections = await retryTask.withFaceLandmarks(false).run();
        }
      } else detections = await landmarkTask.run();
    } catch {
      landmarkPipelineFailed = true;
      detectionTask = faceapi.detectAllFaces(input, new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.1 }));
      detections = await (includeExpressions ? detectionTask.withFaceExpressions() : detectionTask.run());
    }
  } else detections = await (includeExpressions ? detectionTask.withFaceExpressions() : detectionTask.run());

  if (!Array.isArray(detections)) throw new Error("Face detection returned an invalid result.");
  if (!detections.length) return { status: "no-face", faceCount: 0, observations: [], timestamp: now };
  if (detections.length > 1) return { status: "multiple-faces", faceCount: detections.length, observations: [], timestamp: now };

  const face = detections[0];

  const detectionConfidence = finiteProbability(face.detection?.score);
  if (detectionConfidence === null || detectionConfidence < MONITORING_THRESHOLDS.minimumFaceConfidence) {
    return { status: "uncertain", faceCount: 1, detectionConfidence, observations: [], timestamp: now };
  }

  const probabilities = includeExpressions ? normalizeProbabilities(face.expressions) : null;
  const candidate = probabilities ? Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0] : null;
  const expressionConfidence = candidate?.[1] ?? null;
  const box = face.detection?.box ?? null;
  const quality = assessFrameQuality(frameSize, box);
  const landmarkGroups = extractLandmarkGroups(face.landmarks);
  return {
    status: quality.status,
    faceCount: 1,
    detectionConfidence,
    box,
    frameSize,
    landmarks: landmarkGroups,
    eyePoseUsable: landmarkGroups ? hasUsableEyePose(landmarkGroups) : null,
    landmarkError: landmarkPipelineFailed || (includeLandmarks && !landmarkGroups)
      ? "The landmark model did not return valid 68-point coordinates. Expression monitoring remains available."
      : null,
    expressionsAnalyzed: includeExpressions && !expressionPipelineFailed,
    expressionError: expressionPipelineFailed ? "Expression inference failed for this observation; eye landmark monitoring can continue." : null,
    timestamp: now,
    quality: quality.quality,
    candidateExpression: candidate?.[0] ?? null,
    expressionConfidence: expressionPipelineFailed ? null : expressionConfidence,
    probabilities: expressionPipelineFailed ? null : probabilities,
    observations: !expressionPipelineFailed && expressionConfidence !== null && expressionConfidence >= MONITORING_THRESHOLDS.minimumExpressionConfidence
      ? [{ expression: candidate[0], confidence: expressionConfidence, timestamp: now }]
      : [],
  };
}

function finiteProbability(value) {
  return Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
}

export function normalizeProbabilities(input) {
  if (!input || typeof input !== "object") return null;
  const result = {};
  for (const label of EXPRESSION_LABELS) {
    const value = finiteProbability(input[label]);
    if (value === null) return null;
    result[label] = value;
  }
  const total = Object.values(result).reduce((sum, value) => sum + value, 0);
  if (total < 0.95 || total > 1.05) return null;
  return result;
}

function assessFrameQuality(frameSize, box) {
  if (!box || !Number.isFinite(box.width) || box.width < frameSize.width * 0.08) {
    return { status: "uncertain", quality: "face-too-small" };
  }
  if (box.x < 0 || box.y < 0 || box.x + box.width > frameSize.width || box.y + box.height > frameSize.height) {
    return { status: "uncertain", quality: "face-partially-outside-frame" };
  }
  return { status: "face-detected", quality: "usable" };
}
