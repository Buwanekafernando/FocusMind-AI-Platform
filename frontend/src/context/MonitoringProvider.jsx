import { useCallback, useEffect, useRef, useState } from "react";
import useStudySession from "../hooks/useStudySession";
import useFaceMonitoring from "../hooks/useFaceMonitoring";
import useDrowsinessMonitoring from "../hooks/useDrowsinessMonitoring";
import useEyeCalibration from "../hooks/useEyeCalibration";
import useAudioAlert from "../hooks/useAudioAlert";
import useNotifications from "../hooks/useNotifications";
import MonitoringContext from "./monitoringStateContext";
import { useAccountStudy } from "./accountStudyState";
import { MonitoringHistoryCollector } from "../services/monitoringHistory";

export function MonitoringProvider({ children }) {
  const recommendations = useNotifications();
  const { ingest: ingestRecommendation, reportAudio: reportRecommendationAudio, updateMonitoring: updateMonitoringRecommendation } = recommendations;
  const [grant, setGrant] = useState(null);
  const [recovery, setRecovery] = useState(null);
  const [hidden, setHidden] = useState(() => document.visibilityState === "hidden");
  const [blurred, setBlurred] = useState(false);
  useEffect(() => {
    const visibility = () => setHidden(document.visibilityState === "hidden");
    const blur = () => setBlurred(true);
    const focus = () => setBlurred(false);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("blur", blur);
    window.addEventListener("focus", focus);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("blur", blur);
      window.removeEventListener("focus", focus);
    };
  }, []);
  const [showLandmarkOverlay, setShowLandmarkOverlay] = useState(false);
  const stopMonitoringRef = useRef(() => {});
  const study = useStudySession();
  const privacy = useAccountStudy()?.monitoringPrivacy;
  const historyConsent = privacy?.pausedLocally ? null : privacy?.consent;
  const finalizeHistory = privacy?.registerFinalizer;
  const archive = useRef(null);
  const phase = study.snapshot.phase;
  const active = phase === "FOCUS_ACTIVE";
  const sessionStatus = active ? "active" : phase === "FOCUS_PAUSED" ? "paused" : ["BREAK_ACTIVE", "BREAK_PAUSED", "AWAITING_NEXT_INTERVAL"].includes(phase) ? "break" : phase === "COMPLETED" ? "completed" : phase === "CANCELLED" ? "cancelled" : "idle";
  const sessionId = study.snapshot.record?.session_id ?? null;
  const epoch = study.snapshot.cameraConsentEpoch;
  const cameraAuthorized = Boolean(sessionId && grant?.sessionId === sessionId && !["COMPLETED", "CANCELLED"].includes(phase));
  const backgroundConsent = cameraAuthorized && grant.background;
  const failure = cameraAuthorized && recovery?.sessionId === sessionId ? recovery : null;
  const cameraConsent = cameraAuthorized && active && !failure && (!hidden || backgroundConsent);
  const cameraSuspended = cameraAuthorized && active && Boolean(failure);
  const { clearMonitoringContinuity, setMonitoringExpected, recordMonitoringObservation, recordExpressionObservation, recordDrowsinessEvent } = study;
  const session = { status: sessionStatus };
  useEffect(() => {
    if (!sessionId || !historyConsent?.enabled) archive.current = null;
    else if (active && (archive.current?.sessionId !== sessionId || archive.current?.generation !== historyConsent.generation)) {
      archive.current = new MonitoringHistoryCollector(sessionId, historyConsent.generation, historyConsent.effective_ms);
    }
    if (active && cameraConsent) archive.current?.enable(Date.now());
    else archive.current?.suspend(Date.now());
  }, [sessionId, active, cameraConsent, historyConsent]);
  useEffect(() => {
    if (!finalizeHistory) return undefined;
    const unregister = finalizeHistory((record) => {
      if (!record) { archive.current = null; return null; }
      const collector = archive.current;
      archive.current = null;
      return collector?.sessionId === record.session_id ? collector.finish(record) : null;
    });
    return () => { unregister(); archive.current = null; };
  }, [finalizeHistory]);
  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === "hidden" && archive.current) archive.current.previousExpression = null;
    };
    document.addEventListener("visibilitychange", hidden);
    return () => document.removeEventListener("visibilitychange", hidden);
  }, []);
  const observeExpression = useCallback((label, captureEpoch, timestamp) => {
    if (captureEpoch === epoch && document.visibilityState !== "hidden") archive.current?.expression(label, timestamp);
    recordExpressionObservation(label, captureEpoch);
  }, [epoch, recordExpressionObservation]);
  const audioRef = useRef(null);
  const drowsinessRef = useRef(null);
  const handleDrowsinessAlert = useCallback(async (event) => {
    if (!recordDrowsinessEvent(epoch)) return;
    ingestRecommendation({ id: event.id, type: "PROLONGED_EYE_CLOSURE", source: "drowsiness-monitor", sessionId: event.sessionId, timestamp: event.timestamp, severity: event.repeated ? "high" : "warning", metadata: { repeated: event.repeated === true, closureDurationMs: event.closureDurationMs } });
    const played = await audioRef.current?.play(event.id) ?? false;
    reportRecommendationAudio(event.id, played);
    drowsinessRef.current?.markAlert(event.id, played);
  }, [ingestRecommendation, reportRecommendationAudio, recordDrowsinessEvent, epoch]);
  const calibration = useEyeCalibration({ sessionId, sessionActive: active, cameraEnabled: cameraConsent });
  const drowsiness = useDrowsinessMonitoring({
    sessionId,
    sessionActive: active,
    cameraEnabled: cameraConsent,
    calibration: calibration.calibration,
    onAlertEvent: handleDrowsinessAlert,
    onAlarmEnd: recommendations.stopDrowsinessAudio,
  });
  useEffect(() => { drowsinessRef.current = drowsiness; }, [drowsiness]);
  const observeCalibration = calibration.observe;
  const observeDrowsiness = drowsiness.observe;
  const observeLandmarks = useCallback((result, metadata) => {
    if (metadata && metadata.epoch !== epoch) return;
    if (!metadata || result?.status === "observation-gap") clearMonitoringContinuity();
    observeCalibration(result, metadata);
    const outcome = observeDrowsiness(result, metadata);
    archive.current?.observe(result, metadata, outcome);
    if (cameraConsent && metadata) {
      recordMonitoringObservation(result, { ...metadata, eyeUsable: outcome?.monitoringAvailability === "available" });
    }
  }, [observeCalibration, observeDrowsiness, recordMonitoringObservation, clearMonitoringContinuity, cameraConsent, epoch]);
  const cancelCalibration = calibration.cancel;
  const pauseEyeMonitoring = drowsiness.pause;
  const interrupt = useCallback(() => {
    archive.current?.suspend(Date.now());
    cancelCalibration("Camera monitoring interrupted. Calibration stopped.");
    pauseEyeMonitoring();
    clearMonitoringContinuity();
  }, [cancelCalibration, pauseEyeMonitoring, clearMonitoringContinuity]);
  const requireResume = useCallback((reason = "resume-required", message) => {
    setRecovery({ sessionId, reason, message: reason === "model-unavailable" ? `MediaPipe eye monitoring unavailable. ${message}` : message });
    setShowLandmarkOverlay(false);
    interrupt();
    stopMonitoringRef.current();
  }, [sessionId, interrupt]);
  const revokeCamera = useCallback(() => {
    setMonitoringExpected(false);
    setGrant(null);
    setRecovery(null);
    setShowLandmarkOverlay(false);
    interrupt();
    stopMonitoringRef.current();
  }, [interrupt, setMonitoringExpected]);
  const stopCamera = () => {
    setMonitoringExpected(false);
    requireResume("user-stopped");
  };
  const resumeCamera = () => {
    if (!active || !cameraAuthorized || document.visibilityState === "hidden") return;
    setMonitoringExpected(true);
    setRecovery(null);
  };
  const setBackgroundConsent = (background) => {
    if (!cameraAuthorized) return;
    setGrant({ sessionId, background });
  };
  // The always-available lifecycle controller stops camera tracks on finish/logout.
  const cameraHook = useFaceMonitoring({
    sessionId,
    sessionActive: active,
    cameraConsent,
    captureEpoch: epoch,
    backgroundConsent,
    onResumeRequired: requireResume,
    onExpressionObservation: observeExpression,
    onLandmarkObservation: observeLandmarks,
  });
  const audio = useAudioAlert({ active: active && cameraConsent && cameraHook.cameraStatus === "active", allowed: recommendations.preferences.enabled && recommendations.preferences.drowsiness && recommendations.preferences.drowsinessAudioAllowed, volume: recommendations.preferences.audioVolume });
  useEffect(() => { audioRef.current = audio; }, [audio]);
  useEffect(() => { stopMonitoringRef.current = cameraHook.stop; }, [cameraHook.stop]);
  useEffect(() => {
    window.addEventListener("auth:expired", revokeCamera);
    window.addEventListener("auth:logout", revokeCamera);
    return () => { window.removeEventListener("auth:expired", revokeCamera); window.removeEventListener("auth:logout", revokeCamera); };
  }, [revokeCamera]);
  useEffect(() => {
    if (!cameraAuthorized || active || failure) return undefined;
    const suspend = () => requireResume("resume-required");
    document.addEventListener("freeze", suspend);
    window.addEventListener("pagehide", suspend);
    return () => {
      document.removeEventListener("freeze", suspend);
      window.removeEventListener("pagehide", suspend);
    };
  }, [active, cameraAuthorized, failure, requireResume]);
  const { videoRef, previewStream, ...monitoring } = cameraHook;
  useEffect(() => {
    if (!cameraConsent || backgroundConsent || monitoring.cameraStatus !== "active") return undefined;
    const suspend = () => {
      requireResume("resume-required");
    };
    window.addEventListener("blur", suspend);
    return () => window.removeEventListener("blur", suspend);
  }, [cameraConsent, backgroundConsent, monitoring.cameraStatus, requireResume]);
  const currentAlert = drowsiness.alarm;
  const alarmNotification = currentAlert && recommendations.notifications.find((item) => item.sourceEventId === currentAlert.id);
  const alarmDismissed = Boolean(alarmNotification?.dismissed);
  const alarmId = currentAlert?.id;
  const dismissEyeAlarm = drowsiness.dismissEvent;
  const stopAlarm = audio.stop;
  useEffect(() => {
    if (alarmDismissed && alarmId) {
      stopAlarm();
      dismissEyeAlarm(alarmId);
    }
  }, [alarmDismissed, alarmId, dismissEyeAlarm, stopAlarm]);

  const monitoringActive = active && cameraConsent && monitoring.cameraStatus === "active" && monitoring.eyeModelStatus === "ready";

  useEffect(() => {
    const qualityStatus = drowsiness.monitoringAvailability === "limited" ? "limited"
      : drowsiness.monitoringAvailability === "unavailable" ? "unavailable" : monitoring.monitoringStatus;
    updateMonitoringRecommendation({ status: qualityStatus, optedIn: cameraConsent, timestamp: Date.now() });
  }, [active, cameraConsent, drowsiness.monitoringAvailability, drowsiness.monitoringQuality, monitoring.monitoringStatus, updateMonitoringRecommendation]);

  const begin = study.start;
  const pauseSession = () => {
    study.pause();
    stopMonitoringRef.current();
  };
  const grantCameraConsent = (consented) => {
    if (!consented) { revokeCamera(); return; }
    if (!active || document.visibilityState === "hidden") return;
    setGrant({ sessionId, background: false });
    setRecovery(null);
    setMonitoringExpected(true);
  };
  const end = (status = "completed") => {
    if (status === "cancelled") study.cancel();
    else study.endEarly();
    revokeCamera();
  };
  const status = !cameraAuthorized || failure?.reason === "user-stopped" ? "Camera disabled"
    : failure?.reason === "permission-denied" ? "Camera permission denied"
    : failure?.reason === "model-unavailable" ? "Model unavailable"
    : failure ? "Monitoring interrupted"
    : !active ? "Camera suspended for pause or break"
    : !cameraConsent ? "Camera suspended while page is hidden"
    : monitoring.eyeModelStatus !== "ready" ? "Initializing camera monitoring"
    : drowsiness.monitoringAvailability !== "available" ? "Monitoring interrupted"
    : backgroundConsent && (hidden || blurred) ? "Background monitoring active" : "Monitoring active";
  const value = { session, phase, active, failure, cameraConsent, cameraAuthorized, cameraSuspended, backgroundConsent,
    stopCamera, resumeCamera, setBackgroundConsent, grantCameraConsent, monitoring, monitoringActive,
    drowsiness, calibration, audio, currentAlert, alarmDismissed, alarmNotification, status,
    showLandmarkOverlay, setShowLandmarkOverlay, begin, pauseSession,
    resumeSession: study.resume, end, previewStream };
  return <MonitoringContext.Provider value={value}>
    <video ref={videoRef} className="monitoring-source" autoPlay muted playsInline aria-hidden="true" />
    {children}
  </MonitoringContext.Provider>;
}
