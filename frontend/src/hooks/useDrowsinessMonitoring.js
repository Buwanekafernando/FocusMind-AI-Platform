import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DROWSINESS_CONFIG } from "../config/drowsinessConfig";
import { DrowsinessDetectionService } from "../services/drowsinessDetectionService";

export default function useDrowsinessMonitoring({ sessionId, sessionActive, cameraEnabled, calibration, onAlertEvent, onAlarmEnd }) {
  const service = useMemo(() => new DrowsinessDetectionService({ sessionId }), [sessionId]);
  const calibrationRef = useRef(calibration);
  const activeRef = useRef({ sessionActive, cameraEnabled });
  const alertCallback = useRef(onAlertEvent);
  const lastInterfaceUpdate = useRef(0);
  const alarmEndCallback = useRef(onAlarmEnd);
  const observationTimeout = useRef(null);
  const [storedState, setStoredState] = useState(() => ({ sessionId, value: service.snapshot() }));
  const state = storedState.sessionId === sessionId ? storedState.value : service.snapshot();
  const stateRef = useRef(state);

  useEffect(() => {
    stateRef.current = state;
    calibrationRef.current = calibration;
    activeRef.current = { sessionActive, cameraEnabled };
    alertCallback.current = onAlertEvent;
    alarmEndCallback.current = onAlarmEnd;
  }, [state, calibration, sessionActive, cameraEnabled, onAlertEvent, onAlarmEnd]);

  useEffect(() => {
    service.reset(sessionId);
    lastInterfaceUpdate.current = 0;
  }, [service, sessionId]);

  const interrupt = useCallback(() => {
    window.clearTimeout(observationTimeout.current);
    alarmEndCallback.current?.({ includeTest: true });
    setStoredState({ sessionId, value: service.pause() });
  }, [service, sessionId]);

  useEffect(() => {
    if (!sessionActive || !cameraEnabled) return undefined;
    return () => {
      window.clearTimeout(observationTimeout.current);
      service.pause();
      alarmEndCallback.current?.({ includeTest: true });
    };
  }, [service, sessionActive, cameraEnabled]);

  const observe = useCallback((result, metadata = {}) => {
    if (!activeRef.current.sessionActive || !activeRef.current.cameraEnabled) return;
    window.clearTimeout(observationTimeout.current);
    if (result?.status === "inactive") {
      interrupt();
      return;
    }
    service.resume();
    const currentCalibration = calibrationRef.current;
    const previousAlarm = service.snapshot().alarm;
    const output = service.observe(result, {
      threshold: currentCalibration?.valid ? currentCalibration.threshold : DROWSINESS_CONFIG.initialEarThreshold,
      thresholds: currentCalibration?.thresholds,
      frameAgeMs: metadata.frameAgeMs ?? null,
      calibrationStatus: currentCalibration?.valid ? currentCalibration.mode : "threshold-based",
      inferenceDurationMs: metadata.inferenceDurationMs ?? null,
    });
    if (previousAlarm && !output.alarm) alarmEndCallback.current?.();
    if (output.event) alertCallback.current?.(output.event);

    if (output.monitoringAvailability === "available" || output.monitoringAvailability === "limited") {
      observationTimeout.current = window.setTimeout(() => {
        alarmEndCallback.current?.();
        const unavailable = service.observe({ status: "observation-gap", timestamp: Date.now() });
        setStoredState({ sessionId, value: unavailable });
      }, DROWSINESS_CONFIG.maximumObservationGapMs);
    }

    const changed = output.drowsinessState !== stateRef.current.drowsinessState
      || output.monitoringQuality !== stateRef.current.monitoringQuality || Boolean(output.event);
    if (changed || performance.now() - lastInterfaceUpdate.current >= DROWSINESS_CONFIG.interfaceUpdateIntervalMs) {
      lastInterfaceUpdate.current = performance.now();
      setStoredState({ sessionId, value: output });
    }
    return output;
  }, [interrupt, service, sessionId]);

  const finish = useCallback(({ audibleAlerts = 0 } = {}) => service.summary({ audibleAlerts, calibration: calibrationRef.current }), [service]);
  const markAlert = useCallback((eventId, triggered) => {
    if (service.snapshot().events.some((event) => event.id === eventId)) {
      setStoredState({ sessionId, value: service.markAlert(eventId, triggered) });
    }
  }, [service, sessionId]);
  const dismissEvent = useCallback((eventId) => setStoredState({ sessionId, value: service.dismissEvent(eventId) }), [service, sessionId]);
  const reportIncorrect = useCallback((eventId) => setStoredState({ sessionId, value: service.reportIncorrectEvent(eventId) }), [service, sessionId]);
  const reset = useCallback(() => { window.clearTimeout(observationTimeout.current); service.reset(sessionId); setStoredState({ sessionId, value: service.snapshot() }); }, [service, sessionId]);

  const displayed = !sessionActive || !cameraEnabled ? { ...state, monitoringAvailability: "inactive", eyeState: "unavailable", drowsinessState: "inactive", leftEar: null, rightEar: null, combinedEar: null, closureDurationMs: 0, alarm: null, monitoringQuality: "inactive" } : state;
  return { ...displayed, observe, finish, markAlert, dismissEvent, reportIncorrect, pause: interrupt, reset };
}
