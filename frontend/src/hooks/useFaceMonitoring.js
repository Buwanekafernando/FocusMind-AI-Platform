import { useCallback, useEffect, useRef, useState } from "react";
import useCamera from "./useCamera";
import { readTrackFrames } from "../utils/readTrackFrames";
import { trackVideoFrames } from "../utils/videoFrameTracker";
import { createMediaPipeLandmarker, toEyeObservation } from "../services/mediaPipeEyeMonitoring";
import { createExpressionWorker } from "../services/expressionWorkerClient";
import { MONITORING_THRESHOLDS } from "../config/monitoringConfig";
import { ExpressionSmoother } from "../utils/expressionSmoothing";
import { DROWSINESS_CONFIG as config } from "../config/drowsinessConfig";

const initial = {
  eyeModelStatus: "idle", expressionModelStatus: "idle", monitoringStatus: "inactive",
  faceCount: null, expression: null, expressionConfidence: null, expressionProbabilities: null,
  qualityStatus: "unmonitored", inferenceDurationMs: null, frameAgeMs: null, frameSource: null,
  error: null, eyeError: null, expressionError: null, frameSize: null, landmarks: null,
};
const noExpression = { expression: null, expressionConfidence: null, expressionProbabilities: null };

export default function useFaceMonitoring({ sessionId, sessionActive, cameraConsent, backgroundConsent = false, onMonitoringState, onExpressionObservation, onLandmarkObservation, onResumeRequired }) {
  const videoRef = useRef(null);
  const backgroundAllowed = useRef(backgroundConsent);
  useEffect(() => { backgroundAllowed.current = backgroundConsent; }, [backgroundConsent]);
  const dispose = useRef(null);
  const [previewStream, setPreviewStream] = useState(null);
  const [state, setState] = useState(initial);
  const [retryVersion, setRetryVersion] = useState(0);
  const callbacks = useRef({});
  useEffect(() => {
    callbacks.current = { onMonitoringState, onExpressionObservation, onLandmarkObservation, onResumeRequired };
  }, [onMonitoringState, onExpressionObservation, onLandmarkObservation, onResumeRequired]);
  const update = useCallback((fields) => setState((current) => ({ ...current, ...fields })), []);
  const enabled = Boolean(sessionId && sessionActive && cameraConsent);

  const handleStream = useCallback((stream) => {
    dispose.current?.();
    setPreviewStream(stream);
    const video = videoRef.current;
    const frames = trackVideoFrames(video, { allowClockFallback: false });
    const controller = new AbortController();
    const { signal } = controller;
    const smoother = new ExpressionSmoother();
    let eyeTask;
    let expressionWorker;
    let pendingExpression = false;
    let timer;
    let lastFrameAt;
    let lastFrameWall;
    let lastStatus;
    let expressionGeneration = 0;
    let lastDisplayAt = -Infinity;
    let nextExpressionAt = 0;
    let pendingFrameReset = false;
    let sourceReader = null;
    let backgroundCanvas = null;
    const videoTrack = stream.getVideoTracks?.()[0];
    let waitingSince = performance.now();
    const active = () => !signal.aborted && stream.active && (document.visibilityState !== "hidden" || backgroundAllowed.current);
    const reportEye = (result, metadata) => callbacks.current.onLandmarkObservation?.(result, metadata);

    dispose.current = () => {
      controller.abort();
      window.clearTimeout(timer);
      frames.stop();
      sourceReader?.();
      document.removeEventListener("visibilitychange", switchSource);
      videoTrack?.removeEventListener("mute", interruptFrames);
      eyeTask?.close();
      expressionWorker?.close();
    };
    setState({ ...initial, eyeModelStatus: "loading", expressionModelStatus: "loading", monitoringStatus: "loading-models" });

    void createMediaPipeLandmarker({ signal }).then((task) => {
      if (!active()) { task.close(); return; }
      eyeTask = task;
      waitingSince = performance.now();
      update({ eyeModelStatus: "ready" });
    }).catch((error) => {
      if (!active()) return;
      reportEye({ status: "model-unavailable", timestamp: Date.now(), faceCount: 0 });
      update({ eyeModelStatus: "failed", monitoringStatus: "unavailable", qualityStatus: "model-unavailable", eyeError: error.message });
    });

    void createExpressionWorker({ signal }).then((worker) => {
      if (!active()) { worker.close(); return; }
      expressionWorker = worker;
      update({ expressionModelStatus: "ready" });
    }).catch((error) => {
      if (active()) update({ expressionModelStatus: "failed", expressionError: `face-api.js expressions unavailable. ${error.message}` });
    });

    const interruptFrames = () => {
      if (pendingFrameReset || !active()) return;
      pendingFrameReset = true;
      expressionGeneration += 1;
      smoother.reset();
      reportEye({ status: "observation-gap", timestamp: Date.now(), faceCount: 0 });
      update({ monitoringStatus: "uncertain", qualityStatus: "observation-gap", landmarks: null, ...noExpression });
    };

    const processFrame = (frame, image, width, height, start) => {
      if (!active() || !eyeTask || videoTrack?.muted || frame.at <= (lastFrameAt ?? -Infinity)) return;
      const hidden = document.visibilityState === "hidden";
      const gap = lastFrameAt === undefined ? 0 : frame.at - lastFrameAt;
      const wall = Date.now();
      if (lastFrameWall !== undefined && Math.abs(wall - lastFrameWall - gap) >= config.maximumObservationGapMs) {
        // Some platforms stop the monotonic clock during sleep. Break eye continuity first.
        expressionGeneration += 1;
        smoother.reset();
        update(noExpression);
        reportEye({ status: "observation-gap", timestamp: wall, faceCount: 0 });
      }
      lastFrameWall = wall;
      pendingFrameReset = false;
      lastFrameAt = frame.at;
      const timestamp = performance.timeOrigin + frame.at;
      let result;
      try {
        result = toEyeObservation(eyeTask.detectForVideo(image, frame.at), { width, height }, timestamp);
      } catch {
        result = { status: "inference-error", timestamp, faceCount: 0 };
      }
      const finished = performance.now();
      const inferenceDurationMs = finished - start;
      const frameAgeMs = finished - frame.at + (frame.ageMs ?? 0);
      if (!active()) return;
      const observation = frameAgeMs >= config.maximumObservationGapMs
        ? { ...result, status: "stale-observation", quality: "stale-observation", landmarks: null }
        : result;
      reportEye(observation, { inferenceDurationMs, frameAgeMs, observationGapMs: gap });
      const usable = observation.status === "face-detected" && observation.quality === "usable" && observation.eyePoseUsable;
      if (!usable) {
        expressionGeneration += 1;
        smoother.reset();
        update(noExpression);
      }
      if (observation.status !== lastStatus || finished - lastDisplayAt >= config.interfaceUpdateIntervalMs) {
        lastStatus = observation.status;
        lastDisplayAt = finished;
        update({
          monitoringStatus: observation.status, qualityStatus: observation.quality ?? observation.status,
          faceCount: observation.faceCount, landmarks: usable ? observation.landmarks : null, frameSize: observation.frameSize ?? null,
          inferenceDurationMs, frameAgeMs, frameSource: frame.source,
          expression: usable ? smoother.getCurrent(timestamp) : null,
        });
        callbacks.current.onMonitoringState?.(observation.status, timestamp);
      }

      // Reserve the existing eye cadence budget. A slow expression run backs off;
      // sustained contention suspends expressions until eye frames have room again.
      const budget = 1000 / config.minimumObservationHz;
      const expressionFits = Math.max(inferenceDurationMs, frameAgeMs) + config.minimumScheduleDelayMs < budget;
      if (!hidden && expressionWorker && !pendingExpression && finished >= nextExpressionAt && usable && observation.expressionCrop) {
        if (!expressionFits || gap > budget) {
          nextExpressionAt = finished + config.expressionIntervalMs;
          smoother.reset();
          update({ ...noExpression, expressionModelStatus: "deferred" });
        } else {
          const requestGeneration = expressionGeneration;
          const request = expressionWorker.detect(video, timestamp, observation.expressionCrop);
          pendingExpression = true;
          void request.then((expressionResult) => {
            if (!active() || document.visibilityState === "hidden" || requestGeneration !== expressionGeneration || performance.now() - frame.at >= MONITORING_THRESHOLDS.staleAfterMs) return;
            const candidate = expressionResult.observations?.[0];
            if (!candidate) smoother.reset();
            const validated = candidate ? smoother.add(candidate) : null;
            update({
              expression: validated ?? smoother.getCurrent(timestamp),
              expressionConfidence: expressionResult.expressionConfidence ?? null,
              expressionProbabilities: expressionResult.probabilities ?? null,
              expressionModelStatus: "ready", expressionError: null,
            });
            if (validated) callbacks.current.onExpressionObservation?.(validated);
          }).catch((error) => {
            if (active()) {
              smoother.reset();
              update({ ...noExpression, expressionModelStatus: "deferred", expressionError: `face-api.js expression inference failed. Eye monitoring continues. ${error.message}` });
            }
          }).finally(() => {
            pendingExpression = false;
            nextExpressionAt = Math.max(performance.now(), finished + config.expressionIntervalMs);
          });
        }
      }
    };

    const switchSource = () => {
      if (!active()) return;
      sourceReader?.();
      sourceReader = null;
      frames.discard();
      interruptFrames();
      if (document.visibilityState !== "hidden" || !videoTrack) return;
      backgroundCanvas ??= document.createElement("canvas");
      const context = backgroundCanvas.getContext("2d");
      if (!context) return;
      sourceReader = readTrackFrames(videoTrack, (image, frame) => {
        if (!active() || document.visibilityState !== "hidden" || !eyeTask || videoTrack.muted) return;
        const width = image.displayWidth;
        const height = image.displayHeight;
        try {
          if (backgroundCanvas.width !== width || backgroundCanvas.height !== height) {
            backgroundCanvas.width = width;
            backgroundCanvas.height = height;
          }
          context.drawImage(image, 0, 0);
          processFrame(frame, backgroundCanvas, width, height, frame.at);
        } catch {
          interruptFrames();
        }
      }, interruptFrames, () => { sourceReader = null; });
    };

    const loop = () => {
      if (!active()) return;
      const start = performance.now();
      const hidden = document.visibilityState === "hidden";
      const frame = eyeTask && !sourceReader && !videoTrack?.muted
        ? frames.take(start, { requirePresentedFrame: hidden }) : null;
      if (frame) processFrame(frame, video, video.videoWidth, video.videoHeight, start);
      else if (eyeTask && start - (lastFrameAt ?? waitingSince) >= config.maximumObservationGapMs) interruptFrames();
      const delay = frame ? config.targetLandmarkIntervalMs - (performance.now() - start) : config.minimumScheduleDelayMs;
      timer = window.setTimeout(loop, Math.max(0, delay));
    };
    document.addEventListener("visibilitychange", switchSource);
    videoTrack?.addEventListener("mute", interruptFrames);
    if (document.visibilityState === "hidden") switchSource();
    timer = window.setTimeout(loop, 0);
  }, [update]);

  const stopProcessing = useCallback(() => {
    dispose.current?.();
    dispose.current = null;
    callbacks.current.onLandmarkObservation?.({ status: "inactive", faceCount: 0, timestamp: Date.now() });
    callbacks.current.onMonitoringState?.("paused", Date.now());
    setPreviewStream(null);
    setState(initial);
  }, []);
  const handleUnavailable = useCallback((status, message) => {
    stopProcessing();
    update({ monitoringStatus: status === "resume-required" ? "paused" : "unavailable", qualityStatus: "unavailable", error: message });
  }, [stopProcessing, update]);
  const camera = useCamera({ enabled, videoRef, onStream: handleStream, onUnavailable: handleUnavailable, onStopped: stopProcessing, restartKey: retryVersion, allowHidden: backgroundConsent });
  useEffect(() => {
    if (!enabled) return undefined;
    const visibility = () => {
      if (document.visibilityState === "hidden" && !backgroundAllowed.current) callbacks.current.onResumeRequired?.();
    };
    document.addEventListener("visibilitychange", visibility);
    const suspend = () => callbacks.current.onResumeRequired?.();
    window.addEventListener("pagehide", suspend);
    document.addEventListener("freeze", suspend);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", suspend);
      document.removeEventListener("freeze", suspend);
    };
  }, [enabled]);

  const retry = useCallback(() => setRetryVersion((version) => version + 1), []);
  return { ...state, cameraStatus: camera.status, videoRef, previewStream: enabled ? previewStream : null, retry, stop: camera.stop, enabled };
}
