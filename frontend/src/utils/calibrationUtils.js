import { DROWSINESS_CONFIG as config } from "../config/drowsinessConfig";

export function median(values) {
  if (!Array.isArray(values) || values.length === 0 || values.some((value) => !Number.isFinite(value))) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function medianAbsoluteDeviation(values, center = median(values)) {
  return center === null ? null : median(values.map((value) => Math.abs(value - center)));
}

export function buildEyeCalibration({ openSamples, closedSamples }) {
  if (!Array.isArray(openSamples) || openSamples.length < config.calibrationMinimumOpenSamples) {
    return { valid: false, reason: "insufficient-open-observations" };
  }
  const openBaseline = median(openSamples);
  const openMad = medianAbsoluteDeviation(openSamples, openBaseline);
  if (openBaseline === null || openBaseline < 0.12 || openBaseline > 0.8 || openMad > config.calibrationMaximumMad) {
    return { valid: false, reason: "unstable-open-observations", openBaseline, openMad };
  }
  const hasClosed = closedSamples !== undefined;
  if (hasClosed && closedSamples.length < config.calibrationMinimumClosedSamples) {
    return { valid: false, reason: "insufficient-closed-observations" };
  }
  const closedBaseline = hasClosed ? median(closedSamples) : null;
  const closedMad = hasClosed ? medianAbsoluteDeviation(closedSamples, closedBaseline) : null;
  if (hasClosed && (closedBaseline === null || closedBaseline >= openBaseline - config.calibrationMinimumSeparation)) {
    return { valid: false, reason: "closed-observations-not-separated", openBaseline, openMad, closedBaseline, closedMad };
  }
  if (hasClosed && closedMad > config.calibrationMaximumMad) {
    return { valid: false, reason: "unstable-closed-observations", openBaseline, closedBaseline, closedMad };
  }
  const rawThreshold = hasClosed ? (openBaseline + closedBaseline) / 2 : openBaseline * config.fallbackThresholdRatio;
  const threshold = Math.min(config.calibratedThresholdMaximum, Math.max(config.calibratedThresholdMinimum, rawThreshold));
  if (!(threshold < openBaseline) || (hasClosed && !(threshold > closedBaseline))) return { valid: false, reason: "threshold-out-of-bounds" };
  return {
    valid: true,
    mode: hasClosed ? "open-and-closed" : "open-relative",
    openBaseline,
    closedBaseline,
    threshold,
    openMad,
    closedMad,
    observationCount: openSamples.length + (hasClosed ? closedSamples.length : 0),
    quality: openMad <= 0.025 && (!hasClosed || closedMad <= 0.025) ? "good" : "usable",
  };
}

export function buildBilateralCalibration(open, closed) {
  const measure = (key) => buildEyeCalibration({
    openSamples: open.map((sample) => sample[key]),
    closedSamples: closed?.map((sample) => sample[key]),
  });
  const left = measure("left");
  const right = measure("right");
  const combined = measure("combined");
  const rejection = [["left eye", left], ["right eye", right], ["both eyes", combined]]
    .filter(([, result]) => !result.valid)
    .map(([eye, result]) => `${eye}: ${result.reason}`);
  return {
    ...combined,
    valid: rejection.length === 0,
    rejection,
    eyes: { left, right },
    thresholds: rejection.length === 0 ? { left: left.threshold, right: right.threshold } : null,
  };
}
