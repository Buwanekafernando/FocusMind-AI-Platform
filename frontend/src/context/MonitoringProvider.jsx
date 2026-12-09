import { useCallback, useEffect, useRef, useState } from "react";
import useStudySession from "../hooks/useStudySession";
import useFaceMonitoring from "../hooks/useFaceMonitoring";
import useDrowsinessMonitoring from "../hooks/useDrowsinessMonitoring";
import useEyeCalibration from "../hooks/useEyeCalibration";
import useAudioAlert from "../hooks/useAudioAlert";
import { createSessionStatistics, applyStatisticsTick, addExpressionObservation } from "../utils/monitoringStatistics";
import useNotifications from "../hooks/useNotifications";
import MonitoringContext from "./monitoringStateContext";
import { createMonitoringAvailability } from "../utils/monitoringAvailability";

export function MonitoringProvider({ children }) {
  const recommendations = useNotifications();
  const { ingest: ingestRecommendation, reportAudio: reportRecommendationAudio, updateMonitoring: updateMonitoringRecommendation } = recommendations;
  const [grant, setGrant] = useState(null);
  const [runningEpoch, setRunningEpoch] = useState(null);
  const [hidden, setHidden] = useState(() => document.visibilityState === "hidden");
  const [blurred, setBlurred] = useState(false);
  const availability = useRef(null);
  const [metrics, setMetrics] = useState(null);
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
  const [stats, setStats] = useState(null);
  const [cameraWasUsed, setCameraWasUsed] = useState(false);
  const [showLandmarkOverlay, setShowLandmarkOverlay] = useState(false);
  const stopMonitoringRef = useRef(() => {});
  const study = useStudySession();
  const phase = study.snapshot.phase;
  const active = phase === "FOCUS_ACTIVE";
  const sessionStatus = active ? "active" : phase === "FOCUS_PAUSED" ? "paused" : ["BREAK_ACTIVE", "BREAK_PAUSED", "AWAITING_NEXT_INTERVAL"].includes(phase) ? "break" : phase === "COMPLETED" ? "completed" : phase === "CANCELLED" ? "cancelled" : "idle";
  const sessionId = study.snapshot.record?.session_id ?? null;
  const epoch = study.snapshot.cameraConsentEpoch;
  const cameraAuthorized = Boolean(sessionId && grant?.sessionId === sessionId && !["COMPLETED", "CANCELLED"].includes(phase));
  const backgroundConsent = cameraAuthorized && grant.background;
  const cameraConsent = cameraAuthorized && active && runningEpoch === epoch;
  const cameraSuspended = active && cameraAuthorized && !cameraConsent;
  const recordAvailability = useCallback((valid) => {
    if (!cameraAuthorized || !active) return;
    if (availability.current?.sessionId !== sessionId) availability.current = createMonitoringAvailability(sessionId);
    setMetrics(availability.current.sample(performance.now(), valid));
  }, [active, cameraAuthorized, sessionId]);
  const clearMonitoringContinuity = study.clearMonitoringContinuity;
  const startedAt = study.snapshot.record?.started_at ?? 0;
  const recordDrowsinessEvent = study.recordDrowsinessEvent;
  const recordMonitoringObservation = study.recordMonitoringObservation;
  const recordExpressionObservation = study.recordExpressionObservation;
  const sessionStats = stats?.sessionId === sessionId ? stats : null;
  const session = { status: sessionStatus, sessionId, startedAt, stats: sessionStats, summary: sessionStats?.summary ?? null };
  const audioRef = useRef(null);
  const monitoringAvailabilityRef = useRef(null);
  const drowsinessRef = useRef(null);
  const handleDrowsinessAlert = useCallback(async (event) => {
    ingestRecommendation({ id: event.id, type: "PROLONGED_EYE_CLOSURE", source: "drowsiness-monitor", sessionId: event.sessionId, timestamp: event.timestamp, severity: event.repeated ? "high" : "warning", metadata: { repeated: event.repeated === true, closureDurationMs: event.closureDurationMs } });
    recordDrowsinessEvent();
    const played = await audioRef.current?.play(event.id) ?? false;
    reportRecommendationAudio(event.id, played);
    drowsinessRef.current?.markAlert(event.id, played);
  }, [ingestRecommendation, reportRecommendationAudio, recordDrowsinessEvent]);
  const calibration = useEyeCalibration({ sessionId: session.sessionId, sessionActive: active, cameraEnabled: cameraConsent });
  const drowsiness = useDrowsinessMonitoring({
    sessionId: session.sessionId,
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
    if (result?.status === "inactive" || result?.status === "observation-gap") clearMonitoringContinuity();
    else recordMonitoringObservation(result, { cameraConsented: cameraConsent });
    observeCalibration(result, metadata);
    const outcome = observeDrowsiness(result, metadata);
    monitoringAvailabilityRef.current = outcome?.monitoringAvailability;
    if (cameraConsent) recordAvailability(outcome?.monitoringAvailability === "available");
  }, [observeCalibration, observeDrowsiness, recordMonitoringObservation, clearMonitoringContinuity, cameraConsent, recordAvailability]);
  const cancelCalibration = calibration.cancel;
  const pauseEyeMonitoring = drowsiness.pause;
  const interrupt = useCallback(() => {
    cancelCalibration("Camera monitoring interrupted. Calibration stopped.");
    pauseEyeMonitoring();
    clearMonitoringContinuity();
  }, [cancelCalibration, pauseEyeMonitoring, clearMonitoringContinuity]);
  const requireResume = useCallback(() => {
    setRunningEpoch(null);
    setShowLandmarkOverlay(false);
    interrupt();
  }, [interrupt]);
  const stopCamera = useCallback(() => {
    setGrant(null);
    requireResume();
    stopMonitoringRef.current();
  }, [requireResume]);
  const resumeCamera = () => {
    if (active && cameraAuthorized && document.visibilityState !== "hidden") setRunningEpoch(epoch);
  };
  const setBackgroundConsent = (background) => {
    if (!cameraAuthorized) return;
    setGrant({ sessionId, background });
  };
  // The always-available lifecycle controller stops camera tracks on finish/logout.
  const cameraHook = useFaceMonitoring({
    sessionId: session.sessionId,
    sessionActive: active,
    cameraConsent,
    backgroundConsent,
    onResumeRequired: requireResume,
    onMonitoringState: (status, timestamp) => setStats((current) => current ? applyStatisticsTick(current, { timestamp, sessionActive: active, cameraActive: cameraConsent && active, monitoringStatus: status }) : current),
    onExpressionObservation: (expression) => { recordExpressionObservation(expression); setStats((current) => current ? addExpressionObservation(current, expression) : current); },
    onLandmarkObservation: observeLandmarks,
  });
  const audio = useAudioAlert({ active: active && cameraConsent && cameraHook.cameraStatus === "active", allowed: recommendations.preferences.enabled && recommendations.preferences.drowsiness && recommendations.preferences.drowsinessAudioAllowed, volume: recommendations.preferences.audioVolume });
  useEffect(() => { audioRef.current = audio; }, [audio]);
  useEffect(() => { stopMonitoringRef.current = cameraHook.stop; }, [cameraHook.stop]);
  useEffect(() => {
    window.addEventListener("auth:expired", stopCamera);
    window.addEventListener("auth:logout", stopCamera);
    return () => { window.removeEventListener("auth:expired", stopCamera); window.removeEventListener("auth:logout", stopCamera); };
  }, [stopCamera]);
  useEffect(() => {
    if (!cameraAuthorized || !active) {
      availability.current?.suspend();
      monitoringAvailabilityRef.current = null;
      return undefined;
    }
    const updateAvailability = () => {
      if (!cameraConsent || monitoringAvailabilityRef.current !== "available") recordAvailability(false);
    };
    updateAvailability();
    const timer = window.setInterval(updateAvailability, 250);
    return () => window.clearInterval(timer);
  }, [cameraAuthorized, active, cameraConsent, recordAvailability]);
  const { videoRef, previewStream, ...monitoring } = cameraHook;
  useEffect(() => {
    if (!cameraConsent || backgroundConsent || monitoring.cameraStatus !== "active") return undefined;
    const suspend = () => {
      requireResume();
      stopMonitoringRef.current();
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

  const summary = session.summary;
  const monitoringActive = active && cameraConsent && monitoring.cameraStatus === "active" && monitoring.eyeModelStatus === "ready";

  useEffect(() => {
    const qualityStatus = drowsiness.monitoringAvailability === "limited" ? "limited"
      : drowsiness.monitoringAvailability === "unavailable" ? "unavailable" : monitoring.monitoringStatus;
    updateMonitoringRecommendation({ status: qualityStatus, optedIn: cameraConsent, timestamp: Date.now() });
  }, [active, cameraConsent, drowsiness.monitoringAvailability, drowsiness.monitoringQuality, monitoring.monitoringStatus, updateMonitoringRecommendation]);

  const begin = (config) => {
    stopCamera();
    setStats(null);
    setCameraWasUsed(false);
    study.start(config);
  };
  const pauseSession = () => { requireResume(); stopMonitoringRef.current(); study.pause(); };
  const grantCameraConsent = (consented) => {
    if (!consented) { stopCamera(); return; }
    if (!active || document.visibilityState === "hidden") return;
    if (!stats || stats.sessionId !== sessionId) {
      setStats(createSessionStatistics(sessionId, Date.now()));
      setCameraWasUsed(true);
    }
    setGrant({ sessionId, background: false });
    setRunningEpoch(epoch);
  };
  const end = (status = "completed") => {
    calibration.cancel("Session ended. Calibration stopped.");
    const drowsinessSummary = drowsiness.finish({ audibleAlerts: audio.playedCount });
    if (!cameraWasUsed) drowsinessSummary.eyeMonitoringLimitations = "Camera-free session; no eye measurements were collected.";
    else if (drowsinessSummary.validEyeMonitoringDurationMs === 0) drowsinessSummary.eyeMonitoringLimitations = "No valid eye-monitoring interval was available during this session.";
    if (stats) {
      const endedAt = Date.now();
      const finalStats = applyStatisticsTick(stats, { timestamp: endedAt, sessionActive: active, cameraActive: monitoringActive, monitoringStatus: monitoring.monitoringStatus });
      finalStats.activeMs = session.stats?.activeMs ?? Math.max(0, endedAt - session.startedAt);
      finalStats.unmonitoredMs = Math.max(0, finalStats.activeMs - finalStats.monitoredMs - finalStats.uncertainMs);
      finalStats.endedAt = endedAt;
      finalStats.drowsiness = drowsinessSummary;
      setStats(finalStats);
      status === "cancelled" ? study.cancel() : study.endEarly();
    } else {
      const endedAt = Date.now();
      const baseStats = session.stats ?? createSessionStatistics(session.sessionId, session.startedAt ?? endedAt);
      const finalStats = applyStatisticsTick(baseStats, { timestamp: endedAt, sessionActive: active, cameraActive: false, monitoringStatus: "stopped" });
      finalStats.endedAt = endedAt;
      finalStats.drowsiness = drowsinessSummary;
      status === "cancelled" ? study.cancel() : study.endEarly();
    }
    stopCamera();
  };
  const status = cameraSuspended || (cameraAuthorized && !active) ? "Monitoring interrupted"
    : !cameraConsent ? "Camera disabled"
    : monitoring.cameraStatus === "permission-denied" ? "Camera permission denied"
    : monitoring.eyeModelStatus === "failed" ? "Model unavailable"
    : monitoring.error ? "Monitoring interrupted"
    : monitoring.eyeModelStatus !== "ready" ? "Initializing"
    : drowsiness.monitoringAvailability !== "available" ? "Monitoring interrupted"
    : backgroundConsent && (hidden || blurred) ? "Background monitoring active" : "Monitoring active";
  const value = { session, phase, active, cameraConsent, cameraAuthorized, cameraSuspended, backgroundConsent,
    stopCamera, resumeCamera, setBackgroundConsent, grantCameraConsent, monitoring, monitoringActive,
    drowsiness, calibration, audio, currentAlert, alarmDismissed, alarmNotification, status,
    showLandmarkOverlay, setShowLandmarkOverlay, sessionStats, summary, cameraWasUsed, begin, pauseSession,
    resumeSession: study.resume, end, previewStream,
    metrics: metrics?.sessionId === sessionId ? metrics : null };
  return <MonitoringContext.Provider value={value}>
    <video ref={videoRef} className="monitoring-source" autoPlay muted playsInline aria-hidden="true" />
    {children}
  </MonitoringContext.Provider>;
}
