import { useCallback, useEffect, useRef, useState } from "react";
import { DROWSINESS_CONFIG as config } from "../config/drowsinessConfig";
import { MONITORING_THRESHOLDS } from "../config/monitoringConfig";
import { calculateEyeMetrics } from "../utils/eyeAspectRatio";
import { buildEyeCalibration, median } from "../utils/calibrationUtils";

const initial = { status: "not-calibrated", stage: "idle", calibration: null, observationCount: 0, message: "Personal calibration is optional. The experimental default threshold is used until calibration succeeds." };

export default function useEyeCalibration({ sessionId, sessionActive, cameraEnabled }) {
  const [state, setState] = useState(initial);
  const data = useRef({ stage: "idle", startedAt: null, open: [], natural: [], closed: [], calibration: null });

  const cancel = useCallback((message = "Calibration cancelled.") => {
    if (!["open", "natural", "closed"].includes(data.current.stage)) return;
    data.current.stage = "idle";
    data.current.startedAt = null;
    data.current.open = [];
    data.current.natural = [];
    data.current.closed = [];
    setState((current) => ({ ...initial, message, calibration: current.calibration, status: current.calibration ? "calibrated" : "not-calibrated" }));
  }, []);

  useEffect(() => {
    data.current = { stage: "idle", startedAt: null, open: [], natural: [], closed: [], calibration: null };
  }, [sessionId]);

  const start = useCallback(() => {
    if (!sessionActive || !cameraEnabled) {
      setState((current) => ({ ...current, message: "Start a session and grant camera consent before calibrating." }));
      return false;
    }
    data.current = { stage: "open", startedAt: null, open: [], natural: [], closed: [], calibration: null };
    setState((current) => ({ ...initial, status: "calibrating", stage: "open", calibration: current.calibration, message: "Look comfortably toward the camera for about five seconds. Blink naturally." }));
    return true;
  }, [sessionActive, cameraEnabled]);

  const observe = useCallback((observation, { inferenceDurationMs = 0 } = {}) => {
    const current = data.current;
    if (!["open", "natural", "closed"].includes(current.stage)) return;
    const metrics = calculateEyeMetrics(observation?.landmarks);
    const timestamp = observation?.timestamp;
    if (!Number.isFinite(timestamp) || !Number.isFinite(observation.detectionConfidence)
      || observation.detectionConfidence < MONITORING_THRESHOLDS.minimumFaceConfidence
      || observation.status !== "face-detected" || observation.faceCount !== 1 || observation.quality !== "usable") {
      cancel("Calibration stopped because a reliable single-face observation was lost.");
      return;
    }
    if (current.startedAt === null) current.lastAt = null;
    const gap = current.lastAt === null ? null : timestamp - current.lastAt;
    if (inferenceDurationMs >= config.maximumObservationGapMs || (gap !== null && (gap <= 0 || gap > config.maximumObservationGapMs))) {
      current.stage = "failed";
      setState((state) => ({ ...state, status: "rejected", stage: "failed", message: "Calibration observations were interrupted. Try again when the camera feed is steady." }));
      return;
    }
    current.lastAt = timestamp;
    if (current.startedAt === null) current.startedAt = timestamp;
    // Blinks can count toward natural sampling cadence, while the open baseline uses open-eye samples.
    if (metrics.valid && observation.eyePoseUsable !== false) {
      if (current.stage === "open" && metrics.combined > 0.12) current.open.push(metrics.combined);
      else if (current.stage === "natural") current.natural.push(metrics.combined);
      else if (current.stage === "closed" && Math.max(metrics.left, metrics.right) < current.calibration?.openBaseline * 0.8) current.closed.push(metrics.combined);
    }

    if (current.stage === "open" && timestamp - current.startedAt >= config.calibrationOpenDurationMs) {
      if (current.open.length < config.calibrationMinimumOpenSamples) {
        current.stage = "failed";
        setState((state) => ({ ...state, status: "rejected", stage: "failed", observationCount: current.open.length, message: "Calibration needs at least ten reliable open-eye observations. Improve lighting or camera position and try again." }));
        return;
      }
      current.stage = "natural";
      current.startedAt = timestamp;
      setState((state) => ({ ...state, stage: "natural", observationCount: current.open.length, message: "Keep looking comfortably toward the camera and blink naturally for two seconds." }));
    } else if (current.stage === "natural" && timestamp - current.startedAt >= config.calibrationNaturalDurationMs) {
      const openMad = median(current.open.map((value) => Math.abs(value - median(current.open))));
      if (current.natural.length < config.calibrationMinimumNaturalSamples || openMad > config.calibrationMaximumMad) {
        current.stage = "failed";
        setState((state) => ({ ...state, status: "rejected", stage: "failed", observationCount: current.open.length + current.natural.length, message: "Calibration observations were insufficient or unstable. Try again with a steady, well-lit view." }));
        return;
      }
      current.stage = "choose-closed";
      current.startedAt = null;
      current.calibration = buildEyeCalibration({ openSamples: current.open });
      if (!current.calibration.valid) {
        current.stage = "failed";
        setState((state) => ({ ...state, status: "rejected", stage: "failed", observationCount: current.open.length, message: "The open-eye baseline was not stable enough for calibration." }));
        return;
      }
      setState((state) => ({ ...state, stage: "choose-closed", observationCount: current.open.length + current.natural.length, message: "Open-eye calibration is ready. You may optionally collect a brief closed-eye sample while safely seated, or finish using the relative threshold." }));
    } else if (current.stage === "closed" && timestamp - current.startedAt >= config.calibrationClosedDurationMs) {
      const measured = buildEyeCalibration({ openSamples: current.open, closedSamples: current.closed });
      const calibration = measured.valid ? measured : buildEyeCalibration({ openSamples: current.open });
      current.stage = calibration.valid ? "complete" : "failed";
      current.calibration = calibration.valid ? calibration : null;
      const usedFallback = calibration.valid && calibration.mode === "open-relative";
      setState({ status: calibration.valid ? "calibrated" : "rejected", stage: current.stage, calibration: current.calibration, observationCount: current.open.length + current.natural.length + current.closed.length, message: usedFallback ? "Closed-eye samples were not reliably separated; a personal relative threshold based on open-eye observations is active." : calibration.valid ? "Personal eye calibration completed." : "Open and closed observations did not separate reliably. The experimental default threshold will be used." });
    }
  }, [cancel]);

  const finishOpenOnly = useCallback(() => {
    const current = data.current;
    if (current.stage !== "choose-closed" || !current.calibration?.valid) return false;
    current.stage = "complete";
    setState({ status: "calibrated", stage: "complete", calibration: current.calibration, observationCount: current.open.length + current.natural.length, message: "Personal relative threshold calibrated from the open-eye baseline." });
    return true;
  }, []);

  const collectClosed = useCallback(() => {
    const current = data.current;
    if (current.stage !== "choose-closed" || !current.calibration?.valid || !sessionActive || !cameraEnabled) return false;
    current.stage = "closed";
    current.startedAt = null;
    current.closed = [];
    setState((state) => ({ ...state, stage: "closed", message: "If comfortable and safely seated, briefly close your eyes naturally. This step is optional; do not perform it if unsafe." }));
    return true;
  }, [sessionActive, cameraEnabled]);

  const reset = useCallback(() => {
    data.current = { stage: "idle", startedAt: null, open: [], natural: [], closed: [], calibration: null };
    setState(initial);
  }, []);

  return { ...state, start, observe, finishOpenOnly, collectClosed, reset, cancel };
}
