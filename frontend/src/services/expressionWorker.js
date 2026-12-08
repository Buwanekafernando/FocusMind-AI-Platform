import * as faceapi from "face-api.js";
import { normalizeProbabilities } from "./faceDetectionService";
import { loadExpressionModel } from "./faceModelService";
import { MONITORING_THRESHOLDS } from "../config/monitoringConfig";

let canvas;
let context;
self.onmessage = async ({ data }) => {
  try {
    if (data.type === "initialize") {
      canvas = new OffscreenCanvas(1, 1);
      context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context || !faceapi.tf.setBackend("cpu")) throw new Error("Worker CPU inference is unavailable.");
      faceapi.env.setEnv({ Canvas: OffscreenCanvas, Image: ImageBitmap, Video: ImageBitmap, fetch: self.fetch.bind(self) });
      await loadExpressionModel();
      self.postMessage({ result: true });
      return;
    }
    const { frame, timestamp } = data;
    let input;
    try {
      if (canvas.width !== frame.width) canvas.width = frame.width;
      if (canvas.height !== frame.height) canvas.height = frame.height;
      context.drawImage(frame, 0, 0);
      input = faceapi.tf.browser.fromPixels(context.getImageData(0, 0, canvas.width, canvas.height));
      const probabilities = normalizeProbabilities(await faceapi.nets.faceExpressionNet.predictExpressions(input));
      const candidate = probabilities ? Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0] : null;
      const confidence = candidate?.[1] ?? null;
      self.postMessage({ result: {
        probabilities, expressionConfidence: confidence,
        expressionsAnalyzed: probabilities !== null,
        observations: candidate && confidence >= MONITORING_THRESHOLDS.minimumExpressionConfidence
          ? [{ expression: candidate[0], confidence, timestamp }] : [],
      } });
    } finally {
      frame.close();
      input?.dispose();
      context.clearRect(0, 0, canvas.width, canvas.height);
    }
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
