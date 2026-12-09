import { Maximize2, Minimize2, Timer, Video } from "lucide-react";
import { formatTimer } from "../utils/formatTimer";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { EXPRESSION_LABELS, MONITORING_MESSAGES } from "../config/monitoringConfig";
import useStudySession from "../hooks/useStudySession";
import useFaceMonitoring from "../hooks/useFaceMonitoring";
import useDrowsinessMonitoring from "../hooks/useDrowsinessMonitoring";
import useEyeCalibration from "../hooks/useEyeCalibration";
import useAudioAlert from "../hooks/useAudioAlert";
import { DROWSINESS_CONFIG, DROWSINESS_MESSAGES } from "../config/drowsinessConfig";
import { createSessionStatistics, applyStatisticsTick, addExpressionObservation } from "../utils/monitoringStatistics";
import { mirrorLandmarkPoint } from "../utils/landmarkOverlay";
import useNotifications from "../hooks/useNotifications";
import { DEFAULT_SESSION_CONFIG, TIMER_PRESETS, validateSessionConfig } from "../config/timerPresets";

const displayTime = formatTimer;
const currentTimestamp = () => Date.now();

function SessionSummary({ summary, cameraUsed }) {
  if (!summary) return null;
  return <section className="content-card session-summary" aria-labelledby="session-summary-title">
    <h2 id="session-summary-title">Session summary</h2>
    <dl className="monitoring-stats">
      <div><dt>Session duration</dt><dd>{displayTime(summary.activeMs)}</dd></div>
      <div><dt>Valid monitored time</dt><dd>{displayTime(summary.monitoredMs)}</dd></div>
      <div><dt>Monitoring coverage</dt><dd>{summary.monitoringCoveragePercent.toFixed(1)}%</dd></div>
      <div><dt>Face-present share of monitored time</dt><dd>{summary.monitoredMs ? `${summary.facePresencePercent.toFixed(1)}%` : "Unavailable"}</dd></div>
      <div><dt>Valid expression observations</dt><dd>{summary.validExpressionObservations}</dd></div>
      <div><dt>Unmonitored duration</dt><dd>{displayTime(summary.unmonitoredMs)}</dd></div>
    </dl>
    {summary.drowsiness && <><h3>Eye monitoring summary</h3><dl className="monitoring-stats">
      <div><dt>Valid eye monitoring</dt><dd>{displayTime(summary.drowsiness.validEyeMonitoringDurationMs)}</dd></div>
      <div><dt>Unavailable eye monitoring</dt><dd>{displayTime(summary.drowsiness.unavailableMonitoringDurationMs)}</dd></div>
      <div><dt>Prolonged eye closures</dt><dd>{summary.drowsiness.prolongedClosureEvents}</dd></div>
      <div><dt>Audible alerts</dt><dd>{summary.drowsiness.audibleAlerts}</dd></div>
      <div><dt>Repeated-event count</dt><dd>{summary.drowsiness.repeatedDrowsinessEvents}</dd></div>
      <div><dt>Maximum validated closure</dt><dd>{displayTime(summary.drowsiness.maximumClosureMs)}</dd></div>
      <div><dt>Calibration</dt><dd>{summary.drowsiness.calibrationStatus}</dd></div>
    </dl><p>Eye monitoring limitations: {summary.drowsiness.eyeMonitoringLimitations ?? "No additional limitations recorded."}</p></>}
    {!cameraUsed && <p>Facial expression statistics are unavailable because this was a camera-free session.</p>}
    {cameraUsed && summary.validExpressionObservations > 0 && <ul className="expression-distribution">
      {Object.entries(summary.expressions).map(([label, percent]) => <li key={label}>{label}: {percent.toFixed(1)}%</li>)}
    </ul>}
    {cameraUsed && !summary.validExpressionObservations && <p>No reliable expression observations were recorded.</p>}
    <p>Expressions are model estimates, not definitive emotional or mental health assessments. Face presence is not a focus score.</p>
  </section>;
}

export default function CameraEmotion() {
  const recommendations = useNotifications();
  const { ingest: ingestRecommendation, reportAudio: reportRecommendationAudio, updateMonitoring: updateMonitoringRecommendation } = recommendations;
  const [focusMode, setFocusMode] = useState(false);
  const [cameraConsentEpoch, setCameraConsentEpoch] = useState(null);
  const [suspendedCameraEpoch, setSuspendedCameraEpoch] = useState(null);
  const [stats, setStats] = useState(null);
  const [cameraWasUsed, setCameraWasUsed] = useState(false);
  const [showLandmarkOverlay, setShowLandmarkOverlay] = useState(false);
  const [timerConfig, setTimerConfig] = useState({ ...DEFAULT_SESSION_CONFIG });
  const stopMonitoringRef = useRef(() => {});
  const study = useStudySession();
  const phase = study.snapshot.phase;
  const active = phase === "FOCUS_ACTIVE";
  const sessionStatus = active ? "active" : phase === "FOCUS_PAUSED" ? "paused" : ["BREAK_ACTIVE", "BREAK_PAUSED", "AWAITING_NEXT_INTERVAL"].includes(phase) ? "break" : phase === "COMPLETED" ? "completed" : phase === "CANCELLED" ? "cancelled" : "idle";
  const sessionId = study.snapshot.record?.session_id ?? null;
  const cameraAuthorized = active && cameraConsentEpoch === study.snapshot.cameraConsentEpoch;
  const cameraSuspended = cameraAuthorized && suspendedCameraEpoch === cameraConsentEpoch;
  const cameraConsent = cameraAuthorized && !cameraSuspended;
  const clearMonitoringContinuity = study.clearMonitoringContinuity;
  const startedAt = study.snapshot.record?.started_at ?? 0;
  const recordDrowsinessEvent = study.recordDrowsinessEvent;
  const recordMonitoringObservation = study.recordMonitoringObservation;
  const recordExpressionObservation = study.recordExpressionObservation;
  const session = { status: sessionStatus, sessionId, startedAt, stats, summary: stats?.summary ?? null };
  const audioRef = useRef(null);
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
    observeDrowsiness(result, metadata);
  }, [observeCalibration, observeDrowsiness, recordMonitoringObservation, clearMonitoringContinuity, cameraConsent]);
  const cancelCalibration = calibration.cancel;
  const pauseEyeMonitoring = drowsiness.pause;
  const requireResume = useCallback(() => {
    setSuspendedCameraEpoch(cameraConsentEpoch);
    setShowLandmarkOverlay(false);
    cancelCalibration("Camera suspended while the page was hidden.");
    pauseEyeMonitoring();
    clearMonitoringContinuity();
  }, [cameraConsentEpoch, cancelCalibration, pauseEyeMonitoring, clearMonitoringContinuity]);
  // The always-available lifecycle controller stops camera tracks on finish/logout.
  const cameraHook = useFaceMonitoring({
    sessionId: session.sessionId,
    sessionActive: active,
    cameraConsent,
    onResumeRequired: requireResume,
    onMonitoringState: (status, timestamp) => setStats((current) => current ? applyStatisticsTick(current, { timestamp, sessionActive: active, cameraActive: cameraConsent && active, monitoringStatus: status }) : current),
    onExpressionObservation: (expression) => { recordExpressionObservation(expression); setStats((current) => current ? addExpressionObservation(current, expression) : current); },
    onLandmarkObservation: observeLandmarks,
  });
  const audio = useAudioAlert({ active: active && cameraConsent && cameraHook.cameraStatus === "active", allowed: recommendations.preferences.enabled && recommendations.preferences.drowsiness && recommendations.preferences.drowsinessAudioAllowed, volume: recommendations.preferences.audioVolume });
  useEffect(() => { audioRef.current = audio; }, [audio]);
  useEffect(() => { stopMonitoringRef.current = cameraHook.stop; }, [cameraHook.stop]);
  useEffect(() => {
    const stopForLogout = () => { stopMonitoringRef.current(); setCameraConsentEpoch(null); setShowLandmarkOverlay(false); };
    window.addEventListener("auth:expired", stopForLogout);
    window.addEventListener("auth:logout", stopForLogout);
    return () => { window.removeEventListener("auth:expired", stopForLogout); window.removeEventListener("auth:logout", stopForLogout); };
  }, []);
  const { videoRef, ...monitoring } = cameraHook;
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

  const sessionStats = stats ?? session.stats;
  const summary = session.summary;
  const monitoringActive = active && cameraConsent && monitoring.cameraStatus === "active" && monitoring.eyeModelStatus === "ready";

  useEffect(() => {
    const qualityStatus = drowsiness.monitoringAvailability === "limited" ? "limited"
      : drowsiness.monitoringAvailability === "unavailable" ? "unavailable" : monitoring.monitoringStatus;
    updateMonitoringRecommendation({ status: qualityStatus, optedIn: cameraConsent, timestamp: Date.now() });
  }, [active, cameraConsent, drowsiness.monitoringAvailability, drowsiness.monitoringQuality, monitoring.monitoringStatus, updateMonitoringRecommendation]);

  const begin = (config) => { setSuspendedCameraEpoch(null); setStats(null); calibration.reset(); drowsiness.reset(); setCameraWasUsed(false); setCameraConsentEpoch(null); setShowLandmarkOverlay(false); if (config) setTimerConfig(validateSessionConfig(config, timerConfig)); study.start(config); };
  const pauseSession = () => { calibration.cancel("Session paused. Calibration stopped."); drowsiness.pause(); setCameraConsentEpoch(null); setShowLandmarkOverlay(false); study.pause(); };
  const resumeSession = () => { study.resume(); };
  const grantCameraConsent = (consented) => {
    setSuspendedCameraEpoch(null);
    if (consented && active && !stats) {
      setStats(createSessionStatistics(session.sessionId, Date.now()));
      setCameraWasUsed(true);
    }
    if (!consented) { calibration.cancel("Camera monitoring stopped. Calibration cancelled."); drowsiness.pause(); setShowLandmarkOverlay(false); }
    setCameraConsentEpoch(consented ? study.snapshot.cameraConsentEpoch : null);
  };
  const end = (status = "completed") => {
    calibration.cancel("Session ended. Calibration stopped.");
    const drowsinessSummary = drowsiness.finish({ audibleAlerts: audio.playedCount });
    if (!cameraWasUsed) drowsinessSummary.eyeMonitoringLimitations = "Camera-free session; no eye measurements were collected.";
    else if (drowsinessSummary.validEyeMonitoringDurationMs === 0) drowsinessSummary.eyeMonitoringLimitations = "No valid eye-monitoring interval was available during this session.";
    if (stats) {
      const endedAt = currentTimestamp();
      const finalStats = applyStatisticsTick(stats, { timestamp: endedAt, sessionActive: active, cameraActive: monitoringActive, monitoringStatus: monitoring.monitoringStatus });
      finalStats.activeMs = session.stats?.activeMs ?? Math.max(0, endedAt - session.startedAt);
      finalStats.unmonitoredMs = Math.max(0, finalStats.activeMs - finalStats.monitoredMs - finalStats.uncertainMs);
      finalStats.endedAt = endedAt;
      finalStats.drowsiness = drowsinessSummary;
      setStats(finalStats);
      status === "cancelled" ? study.cancel() : study.endEarly();
    } else {
      const endedAt = currentTimestamp();
      const baseStats = session.stats ?? createSessionStatistics(session.sessionId, session.startedAt ?? endedAt);
      const finalStats = applyStatisticsTick(baseStats, { timestamp: endedAt, sessionActive: active, cameraActive: false, monitoringStatus: "stopped" });
      finalStats.endedAt = endedAt;
      finalStats.drowsiness = drowsinessSummary;
      status === "cancelled" ? study.cancel() : study.endEarly();
    }
    setCameraConsentEpoch(null);
    setShowLandmarkOverlay(false);
    drowsiness.pause();
  };
  const breakPhase = phase.startsWith("BREAK");
  const stopwatchMode = study.snapshot.config?.mode === "stopwatch" && !breakPhase;
  const elapsed = active ? study.snapshot.currentIntervalElapsedMs : (study.snapshot.record?.active_focus_seconds ?? 0) * 1000;

  const configuring = ["READY", "COMPLETED", "CANCELLED"].includes(phase);
  const shownStopwatch = configuring ? timerConfig.mode === "stopwatch" : stopwatchMode;
  const shownTime = configuring ? (shownStopwatch ? 0 : timerConfig.focusSeconds * 1000)
    : stopwatchMode ? study.snapshot.stopwatchElapsedMs : study.snapshot.remainingMs ?? elapsed;
  const plannedTime = breakPhase
    ? (study.snapshot.record?.break_intervals.at(-1)?.planned_seconds ?? 0) * 1000
    : (study.snapshot.config?.focusSeconds ?? 0) * 1000;
  const ringProgress = shownStopwatch ? 1 : configuring || plannedTime <= 0 ? 0 : Math.max(0, Math.min(1, 1 - shownTime / plannedTime));
  const presets = { ...TIMER_PRESETS, custom: { label: "Custom" }, stopwatch: { label: "Stopwatch" } };
  return <div className={`page-stack focus-workspace${focusMode ? " focus-mode" : ""}`}>
    <header className="page-heading page-heading-row"><div><p className="eyebrow">Study space</p><h1>Focus Workspace</h1><p>Set your pace and make time for one thing.</p></div><button type="button" className="secondary-button icon-label" aria-pressed={focusMode} onClick={() => setFocusMode((value) => !value)}>{focusMode ? <Minimize2 size={17} /> : <Maximize2 size={17} />}{focusMode ? "Exit focus mode" : "Focus mode"}</button></header>
    {focusMode && active && <p className="focus-mode-camera" role="status">{cameraSuspended ? "Camera suspended" : cameraConsent ? "Camera monitoring enabled" : "Camera off"}</p>}
    <section className="content-card session-controls" aria-label="Session controls">
      <div className="timer-panel"><span className={`session-state state-${session.status}`} aria-live="polite"><span className="state-dot" />{phase.toLowerCase().replaceAll("_", " ")}</span>
        <div className="timer-ring" style={{ "--timer-progress": `${ringProgress}turn` }}>
          <div className="timer-ring-inner"><Timer size={23} aria-hidden="true" /><strong role="timer">{displayTime(shownTime, { countdown: !shownStopwatch })}</strong><span>{shownStopwatch ? "Focus time" : breakPhase ? "Break remaining" : "Focus remaining"}</span></div>
        </div>
        {study.snapshot.record && <p className="cycle-status">{study.snapshot.record.planned_focus_cycles ? `Cycle ${Math.min(study.snapshot.record.completed_focus_cycles + (active ? 1 : 0), study.snapshot.record.planned_focus_cycles)} of ${study.snapshot.record.planned_focus_cycles}` : "Stopwatch"} ? {study.snapshot.record.session_title}</p>}
      </div>
      {configuring && <div className="session-setup">
        <h2>Session preset</h2>
        <div className="preset-grid" role="group" aria-label="Timer mode">{Object.entries(presets).map(([mode, preset]) =>
          <button type="button" key={mode} aria-pressed={timerConfig.mode === mode} onClick={() => setTimerConfig((value) => ({ ...value, ...(TIMER_PRESETS[mode] ?? {}), mode }))}><strong>{preset.label}</strong><small>{preset.focusSeconds ? `${preset.focusSeconds / 60} min` : mode === "custom" ? "Set duration" : "Count up"}</small></button>)}</div>
        <details className="focus-customization" open={timerConfig.mode === "custom" || undefined}><summary>Session settings</summary><div className="focus-fields">
        <label>Session title <input maxLength="80" value={timerConfig.title} onChange={(event) => setTimerConfig((value) => ({ ...value, title: event.target.value }))} /></label>
        <label>Subject label (optional) <input maxLength="80" value={timerConfig.subjectLabel} onChange={(event) => setTimerConfig((value) => ({ ...value, subjectLabel: event.target.value }))} /></label>
        {timerConfig.mode !== "stopwatch" && <div className="timer-config-grid"><label>Focus minutes <input type="number" min="5" max="120" value={Math.round(timerConfig.focusSeconds / 60)} onChange={(event) => setTimerConfig((value) => ({ ...value, focusSeconds: Number(event.target.value) * 60 }))} /></label><label>Short break minutes <input type="number" min="1" max="30" value={Math.round(timerConfig.shortBreakSeconds / 60)} onChange={(event) => setTimerConfig((value) => ({ ...value, shortBreakSeconds: Number(event.target.value) * 60 }))} /></label><label>Long break minutes <input type="number" min="5" max="60" value={Math.round(timerConfig.longBreakSeconds / 60)} onChange={(event) => setTimerConfig((value) => ({ ...value, longBreakSeconds: Number(event.target.value) * 60 }))} /></label><label>Focus cycles <input type="number" min="1" max="12" value={timerConfig.focusCycles} onChange={(event) => setTimerConfig((value) => ({ ...value, focusCycles: Number(event.target.value) }))} /></label><label>Long break every cycles <input type="number" min="1" max="12" value={timerConfig.longBreakEvery} onChange={(event) => setTimerConfig((value) => ({ ...value, longBreakEvery: Number(event.target.value) }))} /></label></div>}
        <label><input type="checkbox" checked={timerConfig.completionSound} onChange={(event) => setTimerConfig((value) => ({ ...value, completionSound: event.target.checked }))} /> Play timer completion sound (enable audio below first)</label>
        <label><input type="checkbox" checked={timerConfig.autoBreakStart} onChange={(event) => setTimerConfig((value) => ({ ...value, autoBreakStart: event.target.checked }))} /> Start scheduled breaks automatically</label>
        <label><input type="checkbox" checked={timerConfig.autoNextFocus} onChange={(event) => setTimerConfig((value) => ({ ...value, autoNextFocus: event.target.checked }))} /> Start next focus interval automatically after breaks</label>
        </div></details><button className="primary-link start-session" onClick={() => begin(timerConfig)}>Start Session</button>
      </div>}
      {study.snapshot.record?.unverified_elapsed_seconds > 0 && <p role="status">{displayTime(study.snapshot.record.unverified_elapsed_seconds * 1000)} unverified elapsed time. Unverified focus time does not count toward your daily goal.</p>}
      {!["READY", "COMPLETED", "CANCELLED"].includes(phase) && <div className="control-actions">
        {active && <><button className="secondary-button" onClick={pauseSession}>Pause Session</button><button className="secondary-button" onClick={() => { setCameraConsentEpoch(null); study.takeBreak(); }}>Take Break</button></>}
        {phase === "FOCUS_PAUSED" || phase === "BREAK_PAUSED" ? <button className="primary-link" onClick={resumeSession}>Resume Session</button> : null}
        {phase === "AWAITING_NEXT_INTERVAL" && <><button className="primary-link" onClick={() => study.continueNext()}>Continue Focus</button>{study.snapshot.pendingNext?.kind === "scheduled-break" && <button className="secondary-button" onClick={() => study.takeBreak()}>Start Scheduled Break</button>}</>}
        {phase.startsWith("BREAK") && <button className="secondary-button" onClick={() => study.skipBreak()}>Skip Break</button>}
        <button className="secondary-button" onClick={() => end("completed")}>End Session</button><button className="secondary-button" onClick={() => end("cancelled")}>Cancel Session</button>
      </div>}
    </section>
    {recommendations.preferences.timerSoundsAllowed && <section className="content-card" aria-label="Timer audio"><h2>Timer completion sound</h2>{!recommendations.audioEnabled ? <button className="secondary-button" onClick={recommendations.enableAudio}>Enable timer audio</button> : <p>Audio enabled. Timer completion sounds also need to be selected for this session.</p>}<p role="status">{recommendations.audioStatus}</p></section>}
    {active && <section className="content-card camera-consent">
      <h2 className="icon-label"><Video size={18} aria-hidden="true" /> Optional camera monitoring</h2>
      <p>Camera frames are processed locally to estimate face presence and facial expression categories. No image, video, identity profile, or facial data is uploaded. This is not an assessment of concentration or mental health.</p>
      <label><input type="checkbox" checked={cameraAuthorized} onChange={(event) => grantCameraConsent(event.target.checked)} /> I consent to enable camera monitoring for this active session.</label>
      {cameraSuspended && <>
        <p role="status">Camera suspended while this page was hidden. Your focus timer kept running.</p>
        <button className="secondary-button" onClick={() => {
          if (document.visibilityState !== "hidden" && cameraAuthorized) setSuspendedCameraEpoch(null);
        }}>Resume Camera</button>
      </>}
      <p>Camera-free session: you can study without enabling this option.</p>
    </section>}
    {active && cameraConsent && <section className="content-card monitoring-panel" aria-label="Live monitoring">
      <div className="monitoring-header"><div><h2>Local camera monitoring</h2><span className={`monitoring-indicator ${monitoringActive ? "active" : "inactive"}`}><span aria-hidden="true">●</span> {monitoringActive ? "Monitoring active" : "Monitoring inactive"}</span></div></div>
      <dl className="monitoring-stats model-readiness" aria-label="Model readiness">
        <div><dt>face-api.js expression model</dt><dd>{monitoring.expressionModelStatus}</dd></div>
        <div><dt>MediaPipe eye model</dt><dd>{monitoring.eyeModelStatus}</dd></div>
        <div><dt>Camera</dt><dd>{monitoring.cameraStatus}</dd></div>
      </dl>
      {monitoring.error && <p className="monitoring-notice" role="status">{monitoring.error}</p>}
      {monitoring.eyeError && <div className="monitoring-notice" role="status">MediaPipe eye monitoring unavailable. {monitoring.eyeError} <button onClick={monitoring.retry}>Retry eye model</button></div>}
      {monitoring.expressionError && <div className="monitoring-notice" role="status">{monitoring.expressionError}</div>}
      {monitoring.monitoringStatus === "no-face" && <p role="status">{MONITORING_MESSAGES.noFace}</p>}
      {monitoring.monitoringStatus === "multiple-faces" && <p role="status">{MONITORING_MESSAGES.multipleFaces}</p>}
      {monitoring.monitoringStatus === "uncertain" && <p role="status">{MONITORING_MESSAGES.uncertain}</p>}
      {monitoring.monitoringStatus === "paused" && <p role="status">{MONITORING_MESSAGES.paused}</p>}
      <div className="camera-stage">
        <video ref={videoRef} autoPlay muted playsInline className="camera-preview mirrored" aria-label="Local camera preview" />
        {monitoring.frameSize && <svg className="camera-overlay" viewBox={`0 0 ${monitoring.frameSize.width} ${monitoring.frameSize.height}`} preserveAspectRatio="xMidYMid slice" aria-hidden="true">
          {showLandmarkOverlay && [...(monitoring.landmarks?.leftEye ?? []), ...(monitoring.landmarks?.rightEye ?? [])].map((point, index) => {
            const mirrored = mirrorLandmarkPoint(point, monitoring.frameSize.width);
            return <circle key={`${index}-${point.x}-${point.y}`} cx={mirrored.x} cy={mirrored.y} r={Math.max(2, monitoring.frameSize.width / 320)} />;
          })}
        </svg>}
      </div>
      <label className="overlay-toggle"><input type="checkbox" checked={showLandmarkOverlay} disabled={!monitoring.landmarks || !monitoringActive} onChange={(event) => setShowLandmarkOverlay(event.target.checked)} /> Show MediaPipe eye landmarks</label>
      <dl className="monitoring-stats">
        <div><dt>Camera status</dt><dd>{monitoring.cameraStatus}</dd></div>
        <div><dt>Face status</dt><dd>{monitoring.faceCount === null ? "Waiting" : monitoring.faceCount === 0 ? "No face detected" : monitoring.faceCount > 1 ? `Multiple faces (${monitoring.faceCount})` : "One face detected"}</dd></div>
        <div><dt>face-api.js expression</dt><dd>{monitoring.expression ?? "uncertain"}</dd></div>
        <div><dt>Expression confidence</dt><dd>{monitoring.expressionConfidence === null ? "—" : `${(monitoring.expressionConfidence * 100).toFixed(0)}%`}</dd></div>
        <div><dt>Monitoring quality</dt><dd>{monitoring.qualityStatus}</dd></div>
      </dl>
      <details className="expression-probabilities"><summary>Expression details</summary>
        {EXPRESSION_LABELS.map((label) => <div className="probability-row" key={label}><span>{label}</span><progress max="1" value={monitoring.expressionProbabilities?.[label] ?? 0} /><span>{monitoring.expressionProbabilities ? `${(monitoring.expressionProbabilities[label] * 100).toFixed(0)}%` : "—"}</span></div>)}
      </details>
    </section>}
    {active && <section className="content-card drowsiness-panel" aria-label="Drowsiness monitoring">
      <h2>MediaPipe eye monitoring</h2>
      <p>This experimental feature estimates eye closure from facial landmarks. It is not a medical assessment or safety-critical monitor, and it cannot determine whether someone is asleep. Camera-free study remains available.</p>
      {!cameraConsent && <p role="status">Eye monitoring is inactive. Start a session and grant camera consent to enable local eye measurements.</p>}
      {cameraConsent && <>
        {drowsiness.monitoringAvailability === "unavailable" && <p>{MONITORING_MESSAGES.uncertain} Eye closure measurements are unavailable until one face and valid landmarks are visible.</p>}
        {drowsiness.monitoringAvailability === "limited" && <p>{drowsiness.monitoringQuality === "warming-up" ? "Warming up eye observation frequency. Closure alerts are suspended until sampling is adequate." : "Sampling continuity is insufficient; blink-duration and drowsiness classification are suspended."}</p>}
        <dl className="monitoring-stats">
          <div><dt>Eye state</dt><dd>{{ open: "Open", closed: "Closed" }[drowsiness.eyeState] ?? "Unavailable"}</dd></div>
          <div><dt>Alarm status</dt><dd>{currentAlert && !alarmDismissed ? "Active" : drowsiness.eyeState === "closed" ? "Monitoring closure" : "Idle"}</dd></div>
          <div><dt>Calibration status</dt><dd>{calibration.status.replaceAll("-", " ")}</dd></div>
          <div><dt>Continuous closure</dt><dd>{(drowsiness.closureDurationMs / 1000).toFixed(1)} s</dd></div>
          <div><dt>Eye monitoring quality</dt><dd>{drowsiness.monitoringQuality.replaceAll("-", " ")}</dd></div>
        </dl>
        <details className="eye-diagnostics">
          <summary>Eye monitoring diagnostics</summary>
          <dl className="monitoring-stats">
          <div><dt>Frame freshness</dt><dd>{["stale-observation", "observation-gap"].includes(drowsiness.monitoringQuality) ? "Interrupted" : monitoring.frameAgeMs === null ? "Waiting" : `${monitoring.frameAgeMs.toFixed(0)} ms old at result (${monitoring.frameSource})`}</dd></div>
          <div><dt>MediaPipe inference latency</dt><dd>{monitoring.inferenceDurationMs === null ? "Unavailable" : `${monitoring.inferenceDurationMs.toFixed(1)} ms`}</dd></div>
          <div><dt>Left eye EAR</dt><dd>{drowsiness.leftEar?.toFixed(3) ?? "Unavailable"}</dd></div>
          <div><dt>Right eye EAR</dt><dd>{drowsiness.rightEar?.toFixed(3) ?? "Unavailable"}</dd></div>
          <div><dt>Combined EAR</dt><dd>{drowsiness.combinedEar?.toFixed(3) ?? "Unavailable"}</dd></div>
          <div><dt>EAR thresholds (left / right)</dt><dd>{(calibration.calibration?.thresholds?.left ?? DROWSINESS_CONFIG.initialEarThreshold).toFixed(3)} / {(calibration.calibration?.thresholds?.right ?? DROWSINESS_CONFIG.initialEarThreshold).toFixed(3)}</dd></div>
          <div><dt>Eye closure percentage</dt><dd>{drowsiness.eyeClosurePercentage === null ? "Insufficient valid coverage" : `${drowsiness.eyeClosurePercentage.toFixed(1)}% EAR-based proxy`}</dd></div>
          <div><dt>Monitoring coverage</dt><dd>{elapsed ? `${((sessionStats?.monitoredMs ?? 0) / elapsed * 100).toFixed(1)}%` : "0.0%"}</dd></div>
          <div><dt>Rolling window coverage</dt><dd>{drowsiness.eyeWindowCoveragePercent.toFixed(1)}%</dd></div>
          <div><dt>Observation frequency</dt><dd>{drowsiness.observationFrequencyHz.toFixed(1)} Hz</dd></div>
          <div><dt>Observation gap</dt><dd>{drowsiness.observationGapMs === null ? "Unavailable" : `${drowsiness.observationGapMs.toFixed(0)} ms`}</dd></div>
          <div><dt>Valid eye-monitoring time</dt><dd>{displayTime(drowsiness.validEyeMonitoringDurationMs)}</dd></div>
          <div><dt>Prolonged closures</dt><dd>{drowsiness.prolongedClosureEvents}</dd></div>
          <div><dt>Repeated events in window</dt><dd>{drowsiness.repeatedEventCount}</dd></div>
          <div><dt>Maximum validated closure</dt><dd>{displayTime(drowsiness.maximumClosureMs)}</dd></div>
        </dl>
          <p>Rejected eye observations: {Object.entries(drowsiness.rejectedObservations).map(([reason, count]) => `${reason.replaceAll("-", " ")} (${count})`).join(", ") || "None"}.</p>
          {calibration.calibration && <p>Open-eye baseline {calibration.calibration.openBaseline.toFixed(3)} ? closed-eye baseline {calibration.calibration.closedBaseline?.toFixed(3) ?? "unverified"}.</p>}
          {calibration.sampleCounts && <p>Accepted calibration frames: {calibration.sampleCounts.open} open, {calibration.sampleCounts.natural} natural, {calibration.sampleCounts.closed} closed.</p>}
          {Object.entries(calibration.rejected).map(([reason, count]) => <p key={reason}>{reason.replaceAll("-", " ")}: {count} calibration frames rejected</p>)}
        {drowsiness.events.length > 0 && <div><h3>Temporary prolonged-closure events</h3><ul>{drowsiness.events.map((event) => <li key={event.id}>{new Date(event.timestamp).toLocaleTimeString()} · validated closure at least {displayTime(event.closureDurationMs)} · left/right EAR means {event.leftEarMean?.toFixed(3) ?? "—"}/{event.rightEarMean?.toFixed(3) ?? "—"} · {event.repeated ? "repeated event" : "single event"}{event.alertDismissed ? " · feedback recorded" : ""}</li>)}</ul></div>}
        </details>
        <details className="calibration-panel"><summary>Personal calibration</summary><div className="focus-fields">
          <p>{calibration.message}</p>
          {calibration.stage === "idle" || calibration.stage === "failed" || calibration.stage === "complete" ? <button className="secondary-button" disabled={!cameraConsent || drowsiness.monitoringAvailability !== "available"} onClick={calibration.start}>{calibration.calibration ? "Recalibrate" : "Start calibration"}</button> : <span>Calibration stage: {calibration.stage} ({calibration.observationCount} observations)</span>}
          {calibration.stage === "choose-closed" && <><button className="secondary-button" disabled={drowsiness.monitoringAvailability !== "available"} onClick={calibration.collectClosed}>Collect optional brief closed-eye sample</button><button className="secondary-button" onClick={calibration.finishOpenOnly}>Finish with open-eye baseline</button></>}
          {["open", "natural", "closed"].includes(calibration.stage) && <button className="secondary-button" onClick={() => calibration.cancel()}>Cancel calibration</button>}
          {calibration.calibration && <button className="secondary-button" onClick={calibration.reset}>Reset calibration</button>}
        </div></details>
        <section className="alert-controls" aria-label="Audible alert controls">
          <h3>Eye-closure alarm sound</h3>
          <p>The alarm repeats after five seconds of validated eye closure. The visual warning is available with audio muted.</p>
          <label>Alarm volume <input type="range" min="0" max="0.3" step="0.01" value={audio.volume} onChange={(event) => audio.setVolume(event.target.value)} /></label>
          {!audio.enabled
            ? <button className="secondary-button" disabled={!audio.allowed} onClick={audio.enable}>Enable alarm audio</button>
            : <><button className="secondary-button" disabled={!audio.canTest} onClick={audio.test}>Test Alarm Sound</button><button className="secondary-button" onClick={audio.disable}>Mute audio</button></>}
          <p role="status">Audio: {audio.status}</p>
        </section>

      </>}
    </section>}
        {currentAlert && !alarmDismissed && <aside className="drowsiness-alert workspace-eye-alarm" role="alert">
          <h3>Take a short break</h3>
          <p>{currentAlert.repeated ? DROWSINESS_MESSAGES.rest : DROWSINESS_MESSAGES.sustained}</p>
          <div>
            <button className="secondary-button" onClick={() => {
              audio.stop();
              if (alarmNotification) recommendations.dismiss(alarmNotification.id);
              drowsiness.dismissEvent(currentAlert.id);
            }}>Dismiss alarm</button>
            <button className="secondary-button" onClick={() => {
              audio.stop();
              if (alarmNotification) recommendations.reportFeedback(alarmNotification.id, "not-sleepy");
              drowsiness.reportIncorrect(currentAlert.id);
              study.recordIncorrectAlert();
            }}>Report incorrect alert</button>
          </div>
        </aside>}
    {active && <section className="summary-grid" aria-label="Current session statistics">
      <article className="content-card"><h2>Session statistics</h2><dl className="monitoring-stats">
        <div><dt>Elapsed active time</dt><dd>{displayTime(elapsed)}</dd></div>
        <div><dt>Valid monitored time</dt><dd>{displayTime(sessionStats?.monitoredMs ?? 0)}</dd></div>
        <div><dt>Face-present time</dt><dd>{displayTime(sessionStats?.facePresentMs ?? 0)}</dd></div>
        <div><dt>Expression observations</dt><dd>{sessionStats?.validExpressionObservations ?? 0}</dd></div>
      </dl></article>
    </section>}
    {study.snapshot.record && ["COMPLETED", "CANCELLED"].includes(phase) && <section className="content-card session-summary" aria-labelledby="session-summary-title"><h2 id="session-summary-title">Session summary</h2><p>{study.snapshot.record.session_title} · {study.snapshot.record.status}</p><dl className="monitoring-stats"><div><dt>Active focus</dt><dd>{displayTime(study.snapshot.record.active_focus_seconds * 1000)}</dd></div><div><dt>Break time</dt><dd>{displayTime(study.snapshot.record.break_seconds * 1000)}</dd></div><div><dt>Paused time</dt><dd>{displayTime(study.snapshot.record.paused_seconds * 1000)}</dd></div><div><dt>Completed focus cycles</dt><dd>{study.snapshot.record.completed_focus_cycles}</dd></div><div><dt>Monitoring coverage</dt><dd>{!study.snapshot.record.camera_enabled ? "Not monitored" : `${study.snapshot.summary?.monitoringCoveragePercent?.toFixed(1) ?? "0.0"}%`}</dd></div></dl><p><Link to="/sessions">View temporary session history</Link> · <Link to="/dashboard">Dashboard</Link></p><p>These time totals describe recorded timer activity; they are not a focus or learning score.</p></section>}
    {!active && session.status === "idle" && <p className="privacy-note">The camera is off. Start a session first; camera monitoring still requires separate consent.</p>}
    <SessionSummary summary={summary} cameraUsed={cameraWasUsed} />
    <p className="privacy-note">Camera processing stays in your browser. Expression estimates are experimental.</p>
  </div>;
}
