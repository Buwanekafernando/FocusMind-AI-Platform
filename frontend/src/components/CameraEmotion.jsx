import { useTaskQuery, taskError } from "../hooks/useTaskQuery";
import { useAccountStudy } from "../context/accountStudyState";
import { studyFocusPreferences } from "../services/studyPersistence";
import { Maximize2, Minimize2, Timer, Video } from "lucide-react";
import { formatTimer } from "../utils/formatTimer";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { EXPRESSION_LABELS, MONITORING_MESSAGES } from "../config/monitoringConfig";
import useStudySession from "../hooks/useStudySession";
import useMonitoring from "../hooks/useMonitoring";
import { DROWSINESS_CONFIG } from "../config/drowsinessConfig";
import { mirrorLandmarkPoint } from "../utils/landmarkOverlay";
import useNotifications from "../hooks/useNotifications";
import { DEFAULT_SESSION_CONFIG, TIMER_PRESETS, validateSessionConfig } from "../config/timerPresets";

const displayTime = formatTimer;

const coverage = (value) => value == null ? "Unavailable" : `${value.toFixed(1)}%`;

function SessionMetrics({ stats }) {
  return <>
    <div><dt>Session active focus</dt><dd>{displayTime(stats.activeFocusSeconds * 1000)}</dd></div>
    <div><dt>Monitoring-eligible focus</dt><dd>{displayTime(stats.monitoringEligibleSeconds * 1000)}</dd></div>
    <div><dt>Valid camera observation time</dt><dd>{displayTime(stats.validMonitoringSeconds * 1000)}</dd></div>
    <div><dt>Face-present time</dt><dd>{displayTime(stats.facePresentSeconds * 1000)}</dd></div>
    <div><dt>Valid eye-monitoring time</dt><dd>{displayTime(stats.validEyeMonitoringSeconds * 1000)}</dd></div>
    <div><dt>Monitoring interruptions</dt><dd>{displayTime(stats.monitoringInterruptedSeconds * 1000)}</dd></div>
    <div><dt>Expression observations</dt><dd>{stats.expressionObservationCount}</dd></div>
  </>;
}

function LinkedTaskCompletion({ taskId }) {
  const account = useAccountStudy();
  const { data: task } = useTaskQuery(taskId ? `/api/tasks/${taskId}` : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const complete = async () => {
    setBusy(true);
    setError("");
    try {
      await account.request({ method: "post", url: `/api/tasks/${taskId}/complete` });
      account.reload();
    } catch (error) {
      setError(taskError(error, "Could not mark the task complete."));
    } finally { setBusy(false); }
  };
  if (!task) return null;
  return <div className="control-actions">
    {task.status !== "completed" ? <button className="secondary-button" disabled={busy} onClick={() => void complete()}>Mark Task Complete</button>
      : <span role="status">Task completed</span>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

export default function CameraEmotion() {
  const recommendations = useNotifications();
  const study = useStudySession();
  const { phase, active, session, cameraConsent, cameraAuthorized, cameraSuspended, backgroundConsent, failure, status, resumeCamera,
    setBackgroundConsent, grantCameraConsent, monitoring, monitoringActive, previewStream,
    drowsiness, calibration, audio, currentAlert, alarmDismissed, showLandmarkOverlay, setShowLandmarkOverlay,
    begin, pauseSession, resumeSession, end } = useMonitoring();
  const [focusMode, setFocusMode] = useState(false);
  const account = useAccountStudy();
  const [search] = useSearchParams();
  const planId = search.get("plan");
  const planQuery = useTaskQuery(planId && /^[a-f0-9]{24}$/.test(planId) ? `/api/planner/occurrences/${planId}` : null);
  const plan = planQuery.data;
  const [taskChoice, setTaskChoice] = useState(null);
  const requestedTask = taskChoice?.planId === planId ? taskChoice.taskId : search.get("task");
  const selected = useTaskQuery(requestedTask && /^[a-f0-9]{24}$/.test(requestedTask) ? `/api/tasks/${requestedTask}` : null);
  const linkedTask = selected.data && (planId ? plan?.tasks.some((task) => task.id === selected.data.id && !task.archived)
    : selected.data.status !== "completed") ? selected.data : null;
  const [timerDraft, setTimerDraft] = useState(null);
  const recommendation = plan ? Math.min(7200, Math.max(1, Math.ceil(plan.remaining_seconds) || 300)) : null;
  const savedConfig = { ...DEFAULT_SESSION_CONFIG, ...account?.settings.focus,
    ...(plan && { mode: "custom", focusSeconds: recommendation, focusCycles: 1 }) };
  const timerConfig = timerDraft?.planId === planId ? timerDraft.config : savedConfig;
  const setTimerConfig = (update) => setTimerDraft((current) => ({
    planId, config: update(current?.planId === planId ? current.config : savedConfig),
  }));
  const videoRef = useRef(null);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    video.srcObject = previewStream;
    if (previewStream) void video.play()?.catch(() => {});
    return () => { video.srcObject = null; };
  }, [previewStream, cameraConsent]);
  const breakPhase = phase.startsWith("BREAK");
  const stopwatchMode = study.snapshot.config?.mode === "stopwatch" && !breakPhase;
  const intervalElapsed = study.snapshot.currentIntervalElapsedMs;
  const stats = study.snapshot.summary;
  const finishedSession = ["COMPLETED", "CANCELLED"].includes(phase);

  const configuring = ["READY", "COMPLETED", "CANCELLED"].includes(phase);
  const canStart = (!requestedTask || Boolean(linkedTask)) && (!planId || Boolean(plan?.can_start));
  const currentTask = configuring ? linkedTask?.title : study.snapshot.config?.taskTitle;
  const currentPlan = configuring ? plan?.title : study.snapshot.config?.studyPlanTitle;
  const currentSubject = configuring ? (linkedTask?.subject ?? plan?.subject_name) : study.snapshot.config?.subjectLabel;
  const start = () => {
    if (!canStart) return;
    const label = linkedTask?.title || plan?.title;
    const config = validateSessionConfig({
      ...timerConfig,
      title: label && timerConfig.title === DEFAULT_SESSION_CONFIG.title ? label : timerConfig.title,
      taskId: linkedTask?.id ?? null, taskTitle: linkedTask?.title ?? "",
      subjectId: linkedTask?.subject_id ?? plan?.subject_id ?? null,
      subjectLabel: linkedTask || plan ? linkedTask?.subject ?? plan?.subject_name ?? "" : timerConfig.subjectLabel,
      studyPlanOccurrenceId: plan?.id ?? null, studyPlanTitle: plan?.title ?? "", studyPlanRevision: plan?.link_revision ?? null,
    });
    if (!plan) account?.updateSettings({ focus: studyFocusPreferences(config) });
    begin(config);
  };
  const shownStopwatch = configuring ? timerConfig.mode === "stopwatch" : stopwatchMode;
  const shownTime = configuring ? (shownStopwatch ? 0 : timerConfig.focusSeconds * 1000)
    : stopwatchMode ? study.snapshot.stopwatchElapsedMs : study.snapshot.remainingMs ?? intervalElapsed;
  const plannedTime = breakPhase
    ? (study.snapshot.record?.break_intervals.at(-1)?.planned_seconds ?? 0) * 1000
    : (study.snapshot.config?.focusSeconds ?? 0) * 1000;
  const ringProgress = shownStopwatch ? 1 : configuring || plannedTime <= 0 ? 0 : Math.max(0, Math.min(1, 1 - shownTime / plannedTime));
  const presets = { ...TIMER_PRESETS, custom: { label: "Custom" }, stopwatch: { label: "Stopwatch" } };
  return <div className={`page-stack focus-workspace${focusMode ? " focus-mode" : ""}`}>
    <header className="page-heading page-heading-row"><div><p className="eyebrow">Study space</p><h1>Focus Workspace</h1><p>Set your pace and make time for one thing.</p></div><button type="button" className="secondary-button icon-label" aria-pressed={focusMode} onClick={() => setFocusMode((value) => !value)}>{focusMode ? <Minimize2 size={17} /> : <Maximize2 size={17} />}{focusMode ? "Exit focus mode" : "Focus mode"}</button></header>
    {focusMode && active && <p className="focus-mode-camera" role="status">{status}</p>}
    <section className="content-card session-controls" aria-label="Session controls">
      <div className="timer-panel"><span className={`session-state state-${session.status}`} aria-live="polite"><span className="state-dot" />{phase.toLowerCase().replaceAll("_", " ")}</span>
        <div className="timer-ring" style={{ "--timer-progress": `${ringProgress}turn` }}>
          <div className="timer-ring-inner"><Timer size={23} aria-hidden="true" /><strong role="timer">{displayTime(shownTime, { countdown: !shownStopwatch })}</strong><span>{shownStopwatch ? "Focus time" : breakPhase ? "Break remaining" : "Focus remaining"}</span></div>
        </div>
        {study.snapshot.record && <p className="cycle-status">{study.snapshot.record.planned_focus_cycles ? `Cycle ${Math.min(study.snapshot.record.completed_focus_cycles + (active ? 1 : 0), study.snapshot.record.planned_focus_cycles)} of ${study.snapshot.record.planned_focus_cycles}` : "Stopwatch"} ? {study.snapshot.record.session_title}</p>}
      </div>
      {currentPlan && <p><strong>Study plan:</strong> {currentPlan}</p>}
      {(currentTask || currentSubject) && <p>{currentTask && <><strong>Task:</strong> {currentTask}</>}{currentSubject && <> <span>Subject: {currentSubject}</span></>}</p>}
      {configuring && planId && !plan?.can_start && <p role="status">{planQuery.loading ? "Loading study plan..." : "This occurrence is unavailable or outside its study day."} <Link to="/focus">Continue without a plan</Link></p>}
      {configuring && plan && <div className="focus-fields">
        <label>Study plan task <select value={requestedTask ?? ""} onChange={(event) => setTaskChoice({ planId, taskId: event.target.value || null })}>
          <option value="">Study the plan without a task</option>
          {plan.tasks.filter((task) => !task.archived).map((task) => <option key={task.id} value={task.id}>{task.title}</option>)}
        </select></label>
        <p>Recommended timer {displayTime(recommendation * 1000)} ? Remaining plan target {displayTime(Math.ceil(plan.remaining_seconds) * 1000)}.</p>
        <button type="button" className="secondary-button" onClick={() => setTimerConfig((value) => ({ ...value, mode: "custom", focusSeconds: recommendation, focusCycles: 1 }))}>Use recommended timer</button>
      </div>}
      {configuring && requestedTask && !linkedTask && <p role="status">{selected.loading ? "Loading linked task?" : "This task is unavailable for a new focus session."} <Link to="/focus">Continue without a task</Link></p>}
      {configuring && <div className="session-setup">
        <h2>Session preset</h2>
        <div className="preset-grid" role="group" aria-label="Timer mode">{Object.entries(presets).map(([mode, preset]) =>
          <button type="button" key={mode} aria-pressed={timerConfig.mode === mode} onClick={() => setTimerConfig((value) => ({ ...value, ...(TIMER_PRESETS[mode] ?? {}), mode }))}><strong>{preset.label}</strong><small>{preset.focusSeconds ? `${preset.focusSeconds / 60} min` : mode === "custom" ? "Set duration" : "Count up"}</small></button>)}</div>
        <details className="focus-customization" open={timerConfig.mode === "custom" || undefined}><summary>Session settings</summary><div className="focus-fields">
        <label>Session title <input maxLength="80" value={timerConfig.title} onChange={(event) => setTimerConfig((value) => ({ ...value, title: event.target.value }))} /></label>
        {!linkedTask && !plan && <label>Subject label (optional) <input maxLength="80" value={timerConfig.subjectLabel} onChange={(event) => setTimerConfig((value) => ({ ...value, subjectLabel: event.target.value }))} /></label>}
        {timerConfig.mode !== "stopwatch" && <div className="timer-config-grid">{plan ? <label>Focus seconds <input type="number" min="1" max="7200" value={timerConfig.focusSeconds} onChange={(event) => setTimerConfig((value) => ({ ...value, focusSeconds: Number(event.target.value) }))} /></label> : <label>Focus minutes <input type="number" min="5" max="120" value={Math.round(timerConfig.focusSeconds / 60)} onChange={(event) => setTimerConfig((value) => ({ ...value, focusSeconds: Number(event.target.value) * 60 }))} /></label>}<label>Short break minutes <input type="number" min="1" max="30" value={Math.round(timerConfig.shortBreakSeconds / 60)} onChange={(event) => setTimerConfig((value) => ({ ...value, shortBreakSeconds: Number(event.target.value) * 60 }))} /></label><label>Long break minutes <input type="number" min="5" max="60" value={Math.round(timerConfig.longBreakSeconds / 60)} onChange={(event) => setTimerConfig((value) => ({ ...value, longBreakSeconds: Number(event.target.value) * 60 }))} /></label><label>Focus cycles <input type="number" min="1" max="12" value={timerConfig.focusCycles} onChange={(event) => setTimerConfig((value) => ({ ...value, focusCycles: Number(event.target.value) }))} /></label><label>Long break every cycles <input type="number" min="1" max="12" value={timerConfig.longBreakEvery} onChange={(event) => setTimerConfig((value) => ({ ...value, longBreakEvery: Number(event.target.value) }))} /></label></div>}
        <label><input type="checkbox" checked={timerConfig.completionSound} onChange={(event) => setTimerConfig((value) => ({ ...value, completionSound: event.target.checked }))} /> Play timer completion sound (enable audio below first)</label>
        <label><input type="checkbox" checked={timerConfig.autoBreakStart} onChange={(event) => setTimerConfig((value) => ({ ...value, autoBreakStart: event.target.checked }))} /> Start scheduled breaks automatically</label>
        <label><input type="checkbox" checked={timerConfig.autoNextFocus} onChange={(event) => setTimerConfig((value) => ({ ...value, autoNextFocus: event.target.checked }))} /> Start next focus interval automatically after breaks</label>
        </div></details><button className="primary-link start-session" disabled={!canStart} onClick={start}>Start Session</button>
      </div>}
      {study.snapshot.record?.unverified_elapsed_seconds > 0 && <p role="status">{displayTime(study.snapshot.record.unverified_elapsed_seconds * 1000)} unverified elapsed time. Unverified focus time does not count toward your daily goal.</p>}
      {!["READY", "COMPLETED", "CANCELLED"].includes(phase) && <div className="control-actions">
        {active && <><button className="secondary-button" onClick={pauseSession}>Pause Session</button><button className="secondary-button" onClick={() => study.takeBreak()}>Take Break</button></>}
        {phase === "FOCUS_PAUSED" || phase === "BREAK_PAUSED" ? <button className="primary-link" onClick={resumeSession}>Resume Session</button> : null}
        {phase === "AWAITING_NEXT_INTERVAL" && <><button className="primary-link" onClick={() => study.continueNext()}>Continue Focus</button>{study.snapshot.pendingNext?.kind === "scheduled-break" && <button className="secondary-button" onClick={() => study.takeBreak()}>Start Scheduled Break</button>}</>}
        {phase.startsWith("BREAK") && <button className="secondary-button" onClick={() => study.skipBreak()}>Skip Break</button>}
        <button className="secondary-button" onClick={() => end("completed")}>End Session</button><button className="secondary-button" onClick={() => end("cancelled")}>Cancel Session</button>
      </div>}
    </section>
    {recommendations.preferences.timerSoundsAllowed && <section className="content-card" aria-label="Timer audio"><h2>Timer completion sound</h2>{!recommendations.audioEnabled ? <button className="secondary-button" onClick={recommendations.enableAudio}>Enable timer audio</button> : <p>Audio enabled. Timer completion sounds also need to be selected for this session.</p>}<p role="status">{recommendations.audioStatus}</p></section>}
    {active && <section className="content-card" aria-label="Browser notifications">
      <label><input type="checkbox" checked={recommendations.desktopEnabled}
        onChange={(event) => void recommendations.setDesktopNotifications(event.target.checked)} /> Show break and wellness reminders outside FocusMind</label>
      <p role="status">Browser notifications: {recommendations.desktopStatus}. Requires separate browser permission.</p>
    </section>}
    {active && <section className="content-card camera-consent">
      <h2 className="icon-label"><Video size={18} aria-hidden="true" /> Optional camera monitoring</h2>
      <p>Camera frames are processed locally to estimate face presence and facial expression categories. No image, video, identity profile, or facial data is uploaded. This is not an assessment of concentration or mental health.</p>
      <label><input type="checkbox" checked={cameraAuthorized} onChange={(event) => grantCameraConsent(event.target.checked)} /> I consent to enable camera monitoring for this study session.</label>
      {cameraAuthorized && <label><input type="checkbox" checked={backgroundConsent} onChange={(event) => setBackgroundConsent(event.target.checked)} /> Allow camera monitoring in other tabs and apps for this session. Availability depends on your browser and device.</label>}
      {cameraSuspended && <p role="status">{failure.message || (failure.reason === "user-stopped" ? "Camera stopped. Use Resume Camera to turn it back on." : "Camera monitoring was interrupted. Use Resume Camera to restart it.")}</p>}
      {failure?.reason === "model-unavailable" && <button type="button" className="secondary-button" onClick={resumeCamera}>Retry eye model</button>}
      <p>Camera-free session: you can study without enabling this option.</p>
    </section>}
    {active && cameraConsent && <section className="content-card monitoring-panel" aria-label="Live monitoring">
      <div className="monitoring-header"><div><h2>Local camera monitoring</h2><span className={`monitoring-indicator ${monitoringActive ? "active" : "inactive"}`}><span aria-hidden="true">●</span> {monitoringActive ? "Monitoring active" : "Monitoring inactive"}</span></div></div>
      <dl className="monitoring-stats model-readiness" aria-label="Model readiness">
        <div><dt>face-api.js expression model</dt><dd>{monitoring.expressionModelStatus}</dd></div>
        <div><dt>MediaPipe eye model</dt><dd>{monitoring.eyeModelStatus}</dd></div>
        <div><dt>Camera</dt><dd>{monitoring.cameraStatus}</dd></div>
      </dl>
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
          <div><dt>Camera observation coverage</dt><dd>{coverage(stats?.monitoringCoveragePercent)}</dd></div>
          <div><dt>Valid eye-monitoring coverage</dt><dd>{coverage(stats?.eyeMonitoringCoveragePercent)}</dd></div>
          <div><dt>Rolling window coverage</dt><dd>{drowsiness.eyeWindowCoveragePercent.toFixed(1)}%</dd></div>
          <div><dt>Observation frequency</dt><dd>{drowsiness.observationFrequencyHz.toFixed(1)} Hz</dd></div>
          <div><dt>Observation gap</dt><dd>{drowsiness.observationGapMs === null ? "Unavailable" : `${drowsiness.observationGapMs.toFixed(0)} ms`}</dd></div>
          <div><dt>Valid eye-monitoring time</dt><dd>{displayTime((stats?.validEyeMonitoringSeconds ?? 0) * 1000)}</dd></div>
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
    {stats && <section className="content-card session-summary" aria-labelledby="session-summary-title">
      <h2 id="session-summary-title">{finishedSession ? "Session summary" : "Session statistics"}</h2>
      {finishedSession && <p>{study.snapshot.record.session_title} ? {study.snapshot.record.status}</p>}
      <dl className="monitoring-stats">
        <SessionMetrics stats={stats} />
        {active && <div><dt>Current focus interval</dt><dd>{displayTime(intervalElapsed)}</dd></div>}
        <div><dt>Unverified focus time</dt><dd>{displayTime(stats.unverifiedFocusSeconds * 1000)}</dd></div>
        <div><dt>Camera-free focus time</dt><dd>{displayTime(stats.cameraFreeFocusSeconds * 1000)}</dd></div>
        <div><dt>Break time</dt><dd>{displayTime(stats.breakSeconds * 1000)}</dd></div>
        <div><dt>Paused time</dt><dd>{displayTime(stats.pausedSeconds * 1000)}</dd></div>
        <div><dt>Completed focus cycles</dt><dd>{stats.completedFocusCycles}</dd></div>
        {finishedSession && <>
          <div><dt>Camera observation coverage</dt><dd>{coverage(stats.monitoringCoveragePercent)}</dd></div>
          <div><dt>Valid eye-monitoring coverage</dt><dd>{coverage(stats.eyeMonitoringCoveragePercent)}</dd></div>
        </>}
      </dl>
      {finishedSession && study.snapshot.record?.task_id && <LinkedTaskCompletion key={study.snapshot.record.session_id} taskId={study.snapshot.record.task_id} />}
      {finishedSession && <p><Link to="/sessions">View session history</Link> ? <Link to="/dashboard">Dashboard</Link></p>}
    </section>}
    {!active && session.status === "idle" && <p className="privacy-note">The camera is off. Start a session first; camera monitoring still requires separate consent.</p>}
    <p className="privacy-note">Camera processing stays in your browser. Expression estimates are experimental.</p>
  </div>;
}
