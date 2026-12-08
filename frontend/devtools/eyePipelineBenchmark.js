import { DROWSINESS_CONFIG as config } from "../src/config/drowsinessConfig";
import { getInputDimensions } from "../src/services/faceDetectionService";
import { createExpressionWorker } from "../src/services/expressionWorkerClient";
import { createMediaPipeLandmarker, toEyeObservation } from "../src/services/mediaPipeEyeMonitoring";
import { calculateEyeMetrics } from "../src/utils/eyeAspectRatio";
import { trackVideoFrames } from "../src/utils/videoFrameTracker";

const wait = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));

function timings(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const at = (fraction) => sorted[Math.ceil(sorted.length * fraction) - 1] ?? null;
  return { median: at(0.5), p95: at(0.95), max: sorted.at(-1) ?? null };
}

export async function benchmarkEyePipeline(input, { combined, durationMs, shouldStop = () => false }) {
  const size = getInputDimensions(input);
  if (!size) throw new Error("Wait for the selected source to be ready.");
  const task = await createMediaPipeLandmarker();
  const frames = typeof input.videoWidth === "number" ? trackVideoFrames(input) : null;
  const eyeMs = [];
  const expressionMs = [];
  const frameGaps = [];
  const refreshGaps = [];
  let valid = 0;
  let lastValid;
  let lastRefresh;
  let refreshId;
  let nextExpressionAt = 0;
  let expressions;
  let pending = false;
  let measuring = true;
  let expressionResults = 0;
  let expressionFailures = 0;
  let expressionError = null;
  let warmup = 0;
  let started;
  let elapsed = 0;
  const heartbeat = (now) => {
    if (lastRefresh !== undefined) refreshGaps.push(now - lastRefresh);
    lastRefresh = now;
    refreshId = requestAnimationFrame(heartbeat);
  };
  try {
    if (combined) expressions = await createExpressionWorker();
    while (!shouldStop()) {
      const cycleAt = performance.now();
      if (started !== undefined && cycleAt - started >= durationMs) break;
      const frame = frames ? frames.take(cycleAt) : { at: cycleAt };
      if (!frame) { await wait(config.minimumScheduleDelayMs); continue; }
      const observation = toEyeObservation(task.detectForVideo(input, frame.at), size, frame.at);
      const eyeFinishedAt = performance.now();
      const eyeDuration = eyeFinishedAt - cycleAt;
      const validEye = observation.quality === "usable" && observation.eyePoseUsable
        && calculateEyeMetrics(observation.landmarks).valid && eyeFinishedAt - frame.at < config.maximumObservationGapMs;
      const validGap = lastValid === undefined ? 0 : frame.at - lastValid;
      if (started !== undefined) {
        eyeMs.push(eyeDuration);
        if (validEye) {
          valid += 1;
          if (lastValid !== undefined) frameGaps.push(validGap);
          lastValid = frame.at;
        }
      }
      const eyeBudget = 1000 / config.minimumObservationHz;
      if (expressions && !pending && validEye && observation.expressionCrop && eyeFinishedAt >= nextExpressionAt && validGap <= eyeBudget
          && eyeFinishedAt - frame.at + config.minimumScheduleDelayMs < eyeBudget) {
        const observedDuringMeasurement = started !== undefined;
        pending = true;
        void expressions.detect(input, frame.at, observation.expressionCrop).then((result) => {
          if (measuring && observedDuringMeasurement && result.expressionsAnalyzed) expressionResults += 1;
        }).catch((error) => {
          expressionError = error.message;
          if (measuring && observedDuringMeasurement) expressionFailures += 1;
        }).finally(() => {
          const finished = performance.now();
          if (measuring && observedDuringMeasurement) expressionMs.push(finished - eyeFinishedAt);
          nextExpressionAt = Math.max(finished, eyeFinishedAt + config.expressionIntervalMs);
          pending = false;
        });
      }
      await wait(Math.max(0, config.targetLandmarkIntervalMs - (performance.now() - cycleAt)));
      if (started === undefined && ++warmup === 4) {
        started = performance.now();
        nextExpressionAt = started;
        refreshId = requestAnimationFrame(heartbeat);
      }
    }
    elapsed = started === undefined ? 0 : performance.now() - started;
  } finally {
    measuring = false;
    expressions?.close();
    cancelAnimationFrame(refreshId);
    frames?.stop();
    task.close();
  }
  return {
    combined, source: frames ? "Live webcam" : "Selected still image",
    dimensions: `${size.width} × ${size.height}`, elapsed,
    samples: eyeMs.length, valid, validHz: elapsed ? valid * 1000 / elapsed : 0,
    eye: timings(eyeMs), expression: timings(expressionMs), expressionCalls: expressionMs.length,
    expressionResults, expressionFailures, expressionError, validGap: timings(frameGaps), refreshGap: timings(refreshGaps),
  };
}
