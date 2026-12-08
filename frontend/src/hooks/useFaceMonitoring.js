import { useCallback, useEffect, useRef, useState } from "react";
import useCamera from "./useCamera";
import { trackVideoFrames } from "../utils/videoFrameTracker";
import { getFaceModelState, loadFaceModels } from "../services/faceModelService";
import { detectFaces } from "../services/faceDetectionService";
import { ExpressionSmoother } from "../utils/expressionSmoothing";
import { DROWSINESS_CONFIG } from "../config/drowsinessConfig";

const initial = {
  modelStatus: "idle", detectorStatus: "idle", expressionModelStatus: "idle", landmarkModelStatus: "idle",
  monitoringStatus: "inactive", faceCount: null, detectionConfidence: null, expression: null,
  expressionConfidence: null, expressionProbabilities: null, candidateExpression: null,
  qualityStatus: "unmonitored", lastObservationAt: null, inferenceDurationMs: null,
  observationFrequencyHz: 0, observationGapMs: null, error: null, landmarkError: null,
  expressionError: null, box: null, frameSize: null, landmarks: null,
};

export default function useFaceMonitoring({ sessionId, sessionActive, cameraConsent, onMonitoringState, onExpressionObservation, onLandmarkObservation, onResumeRequired }) {
  const videoRef = useRef(null);
  const smoother = useRef(new ExpressionSmoother());
  const generation = useRef(0);
  const timer = useRef(null);
  const frameTracker = useRef(null);
  const lastExpressionAt = useRef(-Infinity);
  const lastInterfaceUpdateAt = useRef(-Infinity);
  const sampleTimes = useRef([]);
  const lastDisplayedStatus = useRef(null);
  const [state, setState] = useState(initial);
  const stateRef = useRef(state);
  stateRef.current = state;
  const [retryVersion, setRetryVersion] = useState(0);
  const callbacks = useRef({ onMonitoringState, onExpressionObservation, onLandmarkObservation });
  useEffect(() => { callbacks.current = { onMonitoringState, onExpressionObservation, onLandmarkObservation }; }, [onMonitoringState, onExpressionObservation, onLandmarkObservation]);
  const resumeCallback = useRef(onResumeRequired);
  useEffect(() => { resumeCallback.current = onResumeRequired; }, [onResumeRequired]);
  const setMonitoring = useCallback((update) => setState((current) => ({ ...current, ...update })), []);
  const enabled = Boolean(sessionId && sessionActive && cameraConsent);

  const handleStream = useCallback((stream) => {
    const request = ++generation.current;
    setMonitoring({ monitoringStatus: "waiting-camera", error: null });
    let inFlight = false;
    frameTracker.current?.stop();
    const frames = trackVideoFrames(videoRef.current);
    frameTracker.current = frames;
    lastExpressionAt.current = -Infinity;
    lastInterfaceUpdateAt.current = -Infinity;
    sampleTimes.current = [];
    lastDisplayedStatus.current = null;

    const loop = async () => {
      if (request !== generation.current || document.visibilityState === "hidden" || inFlight) return;
      const video = videoRef.current;
      if (!video || video.readyState < 2) {
        timer.current = window.setTimeout(loop, DROWSINESS_CONFIG.minimumScheduleDelayMs);
        return;
      }
      const start = performance.now();
      const models = getFaceModelState();
      if (!models.coreReady) {
        timer.current = window.setTimeout(loop, DROWSINESS_CONFIG.minimumScheduleDelayMs);
        return;
      }
      const frame = frames.take(start);
      if (!frame) {
        timer.current = window.setTimeout(loop, DROWSINESS_CONFIG.minimumScheduleDelayMs);
        return;
      }
      const timestamp = performance.timeOrigin + frame.at;
      inFlight = true;
      const expressionDue = models.expressions === "ready" && start - lastExpressionAt.current >= DROWSINESS_CONFIG.expressionIntervalMs;
      if (expressionDue) lastExpressionAt.current = start;
      try {
        const result = await detectFaces(video, {
          now: timestamp,
          includeLandmarks: models.landmarksAvailable,
          includeExpressions: expressionDue,
        });
        const inferenceDurationMs = performance.now() - start;
        if (request !== generation.current || !stream.active || document.visibilityState === "hidden") return;
        const observedAt = performance.now();
        const frameAgeMs = observedAt - frame.at;
        sampleTimes.current.push(frame.at);
        sampleTimes.current = sampleTimes.current.filter((sample) => observedAt - sample <= DROWSINESS_CONFIG.samplingWindowMs);
        const observationFrequencyHz = sampleTimes.current.length > 1
          ? (sampleTimes.current.length - 1) / ((sampleTimes.current.at(-1) - sampleTimes.current[0]) / 1000)
          : 0;
        const observationGapMs = sampleTimes.current.length > 1 ? sampleTimes.current.at(-1) - sampleTimes.current.at(-2) : null;
        callbacks.current.onLandmarkObservation?.(result, { inferenceDurationMs, frameAgeMs, observationFrequencyHz, observationGapMs });

        if (result.status !== "face-detected") smoother.current.reset();
        let validatedExpression = null;
        if (result.expressionsAnalyzed && result.status === "face-detected") {
          const candidate = result.observations?.[0];
          if (candidate) validatedExpression = smoother.current.add(candidate);
          else smoother.current.reset();
        }
        const modelState = getFaceModelState();
        const previous = stateRef.current;
        const hasFace = result.status === "face-detected";
        const current = {
          monitoringStatus: result.status,
          faceCount: result.faceCount,
          detectionConfidence: result.detectionConfidence ?? null,
          expression: result.status === "face-detected" ? validatedExpression ?? smoother.current.getCurrent(timestamp) : null,
          expressionConfidence: result.expressionsAnalyzed ? result.expressionConfidence ?? null : (!hasFace || result.expressionError ? null : previous.expressionConfidence),
          expressionProbabilities: result.expressionsAnalyzed ? result.probabilities ?? null : (!hasFace || result.expressionError ? null : previous.expressionProbabilities),
          candidateExpression: result.expressionsAnalyzed ? result.candidateExpression ?? null : (!hasFace || result.expressionError ? null : previous.candidateExpression),
          expressionError: result.expressionError ?? null,
          qualityStatus: result.quality ?? result.status,
          lastObservationAt: result.timestamp,
          inferenceDurationMs,
          observationFrequencyHz,
          observationGapMs,
          error: null,
          landmarkError: result.landmarkError ?? (modelState.landmarks === "failed"
            ? "68-point landmarks are unavailable. Face and expression monitoring can continue."
            : null),
          landmarkModelStatus: modelState.landmarks,
          box: result.box ?? null, frameSize: result.frameSize ?? null, landmarks: result.landmarks ?? null,
        };
        const statusChanged = result.status !== lastDisplayedStatus.current;
        if (observedAt - lastInterfaceUpdateAt.current >= DROWSINESS_CONFIG.interfaceUpdateIntervalMs || statusChanged) {
          lastInterfaceUpdateAt.current = observedAt;
          lastDisplayedStatus.current = result.status;
          setMonitoring(current);
          callbacks.current.onMonitoringState?.(result.status, result.timestamp);
        }
        if (validatedExpression) callbacks.current.onExpressionObservation?.(validatedExpression);
      } catch {
        if (request !== generation.current || !stream.active || document.visibilityState === "hidden") return;
        smoother.current.reset();
        callbacks.current.onLandmarkObservation?.({ status: "error", faceCount: 0, timestamp: Date.now(), landmarks: null }, { inferenceDurationMs: performance.now() - start });
        setMonitoring({ monitoringStatus: "error", qualityStatus: "unavailable", expression: null, landmarks: null, error: "Face monitoring encountered an error. You may continue without camera monitoring." });
      } finally {
        inFlight = false;
        if (request === generation.current && stream.active && document.visibilityState !== "hidden") {
          const spent = performance.now() - start;
          const targetInterval = Math.max(DROWSINESS_CONFIG.targetLandmarkIntervalMs, spent * 1.25);
          const delay = Math.min(DROWSINESS_CONFIG.maximumScheduleDelayMs, Math.max(DROWSINESS_CONFIG.minimumScheduleDelayMs, targetInterval - spent));
          timer.current = window.setTimeout(loop, delay);
        }
      }
    };
    timer.current = window.setTimeout(loop, 0);
  }, [setMonitoring]);

  const handleUnavailable = useCallback((status, message) => {
    generation.current += 1;
    window.clearTimeout(timer.current);
    frameTracker.current?.stop();
    smoother.current.reset();
    sampleTimes.current = [];
    callbacks.current.onLandmarkObservation?.({ status: status === "disconnected" ? "camera-disconnected" : "unavailable", faceCount: 0, timestamp: Date.now(), landmarks: null });
    setMonitoring({ monitoringStatus: status === "resume-required" ? "paused" : "unavailable", qualityStatus: "unavailable", expression: null, landmarks: null, error: message });
  }, [setMonitoring]);

  const handleStopped = useCallback(() => {
    generation.current += 1;
    window.clearTimeout(timer.current);
    frameTracker.current?.stop();
    smoother.current.reset();
    sampleTimes.current = [];
    callbacks.current.onLandmarkObservation?.({ status: "inactive", faceCount: 0, timestamp: Date.now(), landmarks: null });
    callbacks.current.onMonitoringState?.("paused", Date.now());
  }, []);

  const camera = useCamera({ enabled, videoRef, onStream: handleStream, onUnavailable: handleUnavailable, onStopped: handleStopped, restartKey: retryVersion });
  const stopCamera = camera.stop;

  useEffect(() => {
    if (!enabled) {
      generation.current += 1;
      smoother.current.reset();
      sampleTimes.current = [];
      setState({ ...initial, monitoringStatus: sessionActive ? "waiting-camera" : "inactive" });
      return undefined;
    }
    let cancelled = false;
    setMonitoring({ modelStatus: "loading", detectorStatus: "loading", expressionModelStatus: "loading", landmarkModelStatus: "loading", monitoringStatus: "loading-models" });
    loadFaceModels({ includeLandmarks: true, retry: retryVersion > 0 }).then((models) => {
      if (!cancelled) setMonitoring({
        modelStatus: models.coreReady ? "ready" : "failed",
        detectorStatus: models.detector,
        expressionModelStatus: models.expressions,
        landmarkModelStatus: models.landmarks,
        landmarkError: models.landmarks === "failed" ? "68-point landmarks are unavailable. Face and expression monitoring can continue." : null,
      });
    }).catch(() => {
      if (!cancelled) {
        generation.current += 1;
        window.clearTimeout(timer.current);
        stopCamera();
        setMonitoring({ modelStatus: "failed", detectorStatus: getFaceModelState().detector, expressionModelStatus: getFaceModelState().expressions, landmarkModelStatus: getFaceModelState().landmarks, monitoringStatus: "unavailable", qualityStatus: "unavailable", landmarks: null, error: "Face detector or expression models failed to load. Check local model files and retry." });
      }
    });
    return () => { cancelled = true; };
  }, [enabled, retryVersion, sessionActive, setMonitoring, stopCamera]);

  useEffect(() => {
    if (!enabled) return undefined;
    const visibility = () => {
      if (document.visibilityState === "hidden") {
        stopCamera();
        generation.current += 1;
        window.clearTimeout(timer.current);
        smoother.current.reset();
        sampleTimes.current = [];
        setMonitoring({ monitoringStatus: "paused", qualityStatus: "unmonitored", expression: null, landmarks: null, error: "Monitoring stopped because this tab is hidden. Resume intentionally to continue." });
        resumeCallback.current?.();
      }
    };
    document.addEventListener("visibilitychange", visibility);
    return () => document.removeEventListener("visibilitychange", visibility);
  }, [enabled, stopCamera, setMonitoring]);

  const retry = useCallback(() => setRetryVersion((version) => version + 1), []);
  return { ...state, cameraStatus: camera.status, videoRef, retry, stop: camera.stop, enabled };
}
