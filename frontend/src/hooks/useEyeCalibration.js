import { useCallback, useEffect, useRef, useState } from "react";
import { DROWSINESS_CONFIG as config } from "../config/drowsinessConfig";
import { eyeObservationRejection } from "../services/drowsinessDetectionService";
import { calculateEyeMetrics } from "../utils/eyeAspectRatio";
import { buildBilateralCalibration } from "../utils/calibrationUtils";

const emptySamples = (stage = "idle") => ({ stage, startedAt: null, settleUntil: null, lastAt: null, open: [], natural: [], closed: [], rejected: {}, calibration: null });

const initial = { status: "not-calibrated", stage: "idle", calibration: null, observationCount: 0, sampleCounts: null, rejected: {}, closedAttempt: null, message: "Personal calibration is optional. The experimental default threshold is used until calibration succeeds." };

export default function useEyeCalibration({ sessionId, sessionActive, cameraEnabled }) {
  const [state, setState] = useState(initial);
  const data = useRef(emptySamples());

  const cancel = useCallback((message = "Calibration cancelled.") => {
    if (!["open", "natural", "closed"].includes(data.current.stage)) return;
    data.current.stage = "idle";
    data.current.startedAt = null;
    data.current.open = [];
    data.current.natural = [];
    data.current.closed = [];
    setState((current) => ({ ...current, stage: "idle", message, calibration: current.calibration, status: current.calibration ? "calibrated" : "not-calibrated" }));
  }, []);

  useEffect(() => {
    data.current = emptySamples();
  }, [sessionId]);

  const start = useCallback(() => {
    if (!sessionActive || !cameraEnabled) {
      setState((current) => ({ ...current, message: "Start a session and grant camera consent before calibrating." }));
      return false;
    }
    data.current = emptySamples("open");
    setState((current) => ({ ...initial, status: "calibrating", stage: "open", calibration: current.calibration, message: "Look comfortably toward the camera for about five seconds. Blink naturally." }));
    return true;
  }, [sessionActive, cameraEnabled]);

  const observe = useCallback((observation, { inferenceDurationMs = 0, frameAgeMs = 0 } = {}) => {
    const current = data.current;
    if (!["open", "natural", "closed"].includes(current.stage)) return;
    const timestamp = observation?.timestamp;
    const gap = current.lastAt === null ? null : timestamp - current.lastAt;
    const faceRejection = eyeObservationRejection(observation);
    const geometryRejection = ["missing-landmarks", "face-angle"].includes(faceRejection);
    const interrupted = Math.max(inferenceDurationMs ?? 0, frameAgeMs ?? 0) >= config.maximumObservationGapMs
      || (gap !== null && (gap <= 0 || gap > config.maximumObservationGapMs));
    const metrics = calculateEyeMetrics(observation?.landmarks);
    const rejection = interrupted ? "interrupted-or-stale-frame" : faceRejection ?? metrics.reason;
    const summary = () => ({
      sampleCounts: { open: current.open.length, natural: current.natural.length, closed: current.closed.length },
      observationCount: current.open.length + current.natural.length + current.closed.length,
      rejected: { ...current.rejected },
    });

    if (rejection) current.rejected[rejection] = (current.rejected[rejection] ?? 0) + 1;
    if (interrupted || (faceRejection && !geometryRejection)) {
      if (interrupted) {
        current.stage = "failed";
        setState((state) => ({ ...state, status: "rejected", stage: "failed", ...summary(), message: "Calibration observations were interrupted. Try again when the camera feed is steady." }));
      } else {
        const counts = summary();
        cancel(`Calibration stopped: ${faceRejection}.`);
        setState((state) => ({ ...state, ...counts }));
      }
      return;
    }

    current.lastAt = timestamp;
    if (current.startedAt === null) {
      if (current.stage === "closed" && current.settleUntil === null) current.settleUntil = timestamp + config.calibrationClosedSettleMs;
      if (current.settleUntil !== null && timestamp < current.settleUntil) return;
      current.startedAt = timestamp;
    }

    // Collect labeled geometry without using the tentative EAR threshold as a filter.
    if (!rejection) current[current.stage].push(metrics);
    const elapsed = timestamp - current.startedAt;

    if (current.stage === "open" && elapsed >= config.calibrationOpenDurationMs) {
      const candidate = buildBilateralCalibration(current.open);
      if (!candidate.valid) {
        current.stage = "failed";
        setState((state) => ({ ...state, status: "rejected", stage: "failed", ...summary(), message: candidate.rejection.join("; ") }));
        return;
      }
      current.calibration = candidate;
      current.stage = "natural";
      current.startedAt = timestamp;
      setState((state) => ({ ...state, stage: "natural", ...summary(), message: "Keep looking comfortably toward the camera and blink naturally for two seconds." }));
    } else if (current.stage === "natural" && elapsed >= config.calibrationNaturalDurationMs) {
      if (current.natural.length < config.calibrationMinimumNaturalSamples) {
        current.stage = "failed";
        setState((state) => ({ ...state, status: "rejected", stage: "failed", ...summary(), message: "Too few usable observations during natural blinking." }));
        return;
      }
      current.stage = "choose-closed";
      setState((state) => ({ ...state, stage: "choose-closed", ...summary(), message: "Open-eye baseline ready. Collect an optional closed-eye sample, or finish with an unverified closed-eye response." }));
    } else if (current.stage === "closed" && elapsed >= config.calibrationClosedDurationMs) {
      const measured = buildBilateralCalibration(current.open, current.closed);
      if (measured.valid) current.calibration = measured;
      current.stage = "complete";
      setState({
        status: "calibrated", stage: "complete", calibration: current.calibration,
        closedAttempt: measured, ...summary(),
        message: measured.valid ? "Personal open and closed eye calibration completed."
          : `Closed-eye response unverified (${measured.rejection.join("; ")}). The open-eye relative thresholds are active.`,
      });
    } else {
      setState((state) => ({ ...state, ...summary() }));
    }
  }, [cancel]);

  const finishOpenOnly = useCallback(() => {
    const current = data.current;
    if (current.stage !== "choose-closed" || !current.calibration?.valid) return false;
    current.stage = "complete";
    setState((state) => ({ ...state, status: "calibrated", stage: "complete", calibration: current.calibration, message: "Open-eye relative thresholds active. Closed-eye response unverified." }));
    return true;
  }, []);

  const collectClosed = useCallback(() => {
    const current = data.current;
    if (current.stage !== "choose-closed" || !current.calibration?.valid || !sessionActive || !cameraEnabled) return false;
    current.stage = "closed";
    current.startedAt = null;
    current.closed = [];
    current.lastAt = null;
    current.settleUntil = null;
    setState((state) => ({ ...state, stage: "closed", message: "If comfortable and safely seated, briefly close your eyes naturally. This step is optional; do not perform it if unsafe." }));
    return true;
  }, [sessionActive, cameraEnabled]);

  const reset = useCallback(() => {
    data.current = emptySamples();
    setState(initial);
  }, []);

  return { ...state, start, observe, finishOpenOnly, collectClosed, reset, cancel };
}
