import * as faceapi from "face-api.js";

const MODEL_URL = `${import.meta.env.BASE_URL}models`;
const modelStates = { detector: "idle", expressions: "idle", landmarks: "idle" };
const modelErrors = { detector: null, expressions: null, landmarks: null };
const promises = { detector: null, expressions: null, landmarks: null };
const nets = {
  detector: faceapi.nets.tinyFaceDetector,
  expressions: faceapi.nets.faceExpressionNet,
  landmarks: faceapi.nets.faceLandmark68Net,
};

export const getFaceModelState = () => ({
  ...modelStates,
  errors: { ...modelErrors },
  coreReady: modelStates.detector === "ready" && modelStates.expressions === "ready",
  landmarksAvailable: modelStates.landmarks === "ready",
});

function loadOne(key, retry) {
  const net = nets[key];
  if (net.isLoaded) {
    modelStates[key] = "ready";
    modelErrors[key] = null;
    return Promise.resolve();
  }
  if (promises[key]) return promises[key];
  if (modelStates[key] === "failed" && !retry) return Promise.reject(modelErrors[key]);

  modelStates[key] = "loading";
  modelErrors[key] = null;
  promises[key] = net.loadFromUri(MODEL_URL).then(() => {
    if (!net.isLoaded) throw new Error("Model initialization did not complete.");
    modelStates[key] = "ready";
  }).catch(() => {
    modelStates[key] = "failed";
    modelErrors[key] = new Error(`${key === "landmarks" ? "Landmark" : key === "detector" ? "Face detector" : "Expression"} model could not be loaded from local assets.`);
    throw modelErrors[key];
  }).finally(() => { promises[key] = null; });
  return promises[key];
}

export const loadExpressionModel = () => loadOne("expressions", true);

export async function loadFaceModels({ includeLandmarks = true, retry = false } = {}) {
  await Promise.all([
    loadOne("detector", retry),
    loadOne("expressions", retry),
  ]);
  if (includeLandmarks) {
    try { await loadOne("landmarks", retry); } catch { /* Preserve expression-only monitoring when landmarks are unavailable. */ }
  }
  return getFaceModelState();
}

export const __resetFaceModelServiceForTests = () => {
  for (const key of Object.keys(modelStates)) {
    modelStates[key] = "idle";
    modelErrors[key] = null;
    promises[key] = null;
  }
};
