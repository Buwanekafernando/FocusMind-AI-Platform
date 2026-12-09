import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StudySessionController, SESSION_HISTORY_LIMIT, localDateKey } from "../services/sessionController";
import useNotifications from "../hooks/useNotifications";
import StudySessionContext from "./studySessionStateContext";

const terminal = (phase) => ["COMPLETED", "CANCELLED"].includes(phase);

export function StudySessionProvider({ children }) {
  const controller = useMemo(() => new StudySessionController(), []);
  const notifications = useNotifications();
  const [snapshot, setSnapshot] = useState(() => controller.snapshot());
  const [history, setHistory] = useState([]);
  const [dailyGoalMinutes, setDailyGoalMinutesState] = useState(null);
  const [today, setToday] = useState(() => localDateKey(Date.now()));
  const goalEvents = useRef(new Set());
  const lastPhase = useRef("READY");

  const publish = useCallback(() => {
    const next = controller.snapshot();
    setSnapshot(next);
    const previous = lastPhase.current;
    lastPhase.current = next.phase;
    for (const event of controller.drainEvents()) {
      if (event.type === "SESSION_STARTED") notifications.startSession(event.sessionId, event.timestamp, { reconciled: true });
      else if (event.type === "SESSION_PAUSED") notifications.pauseSession(event.timestamp);
      else if ((event.type === "SESSION_RESUMED" && event.metadata.phase === "FOCUS_ACTIVE") || event.type === "FOCUS_INTERVAL_STARTED") notifications.resumeSession(event.timestamp);
      else if (event.type === "BREAK_STARTED") notifications.pauseSession(event.timestamp);
      else if (event.type === "FOCUS_INTERVAL_COMPLETED" || event.type === "BREAK_COMPLETED" || event.type === "STUDY_GOAL_REACHED") {
        if (event.type === "FOCUS_INTERVAL_COMPLETED") notifications.pauseSession(event.timestamp);
        notifications.ingest(event);
        if (["FOCUS_INTERVAL_COMPLETED", "BREAK_COMPLETED"].includes(event.type) && next.config?.completionSound) void notifications.playTimerAudio(event.id);
      } else if (event.type === "SESSION_COMPLETED" || event.type === "SESSION_CANCELLED") notifications.finishSession(event.metadata.status, event.timestamp);
      else if (event.type === "BREAK_SKIPPED") notifications.pauseSession(event.timestamp);
    }
    if (!terminal(previous) && terminal(next.phase) && next.record) {
      setHistory((items) => [next.record, ...items.filter((item) => item.session_id !== next.record.session_id)].slice(0, SESSION_HISTORY_LIMIT));
    }
    if (next.record) {
      notifications.syncStudyElapsed(next.record.session_id, (next.record.active_focus_seconds - next.record.unverified_focus_seconds) * 1000);
    }
    return next;
  }, [controller, notifications]);

  const publishRef = useRef(publish);
  useEffect(() => { publishRef.current = publish; }, [publish]);
  useEffect(() => {
    const reconcile = () => { controller.tick(); publishRef.current(); setToday(localDateKey(Date.now())); };
    const onVisibility = () => {
      controller.setBackground(document.visibilityState === "hidden");
      publishRef.current();
      setToday(localDateKey(Date.now()));
    };
    const onFreeze = () => { controller.suspend(); publishRef.current(); };
    const onPageHide = (event) => { if (event.persisted) onFreeze(); };
    onVisibility();
    const timer = window.setInterval(reconcile, 250);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", reconcile);
    window.addEventListener("pageshow", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("freeze", onFreeze);
    document.addEventListener("resume", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", reconcile);
      window.removeEventListener("pageshow", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("freeze", onFreeze);
      document.removeEventListener("resume", onVisibility);
    };
  }, [controller]);

  const call = useCallback((method, ...args) => { const result = controller[method](...args); publish(); return result; }, [controller, publish]);
  const configure = useCallback((config) => call("configure", config), [call]);
  const start = useCallback((config) => call("start", config), [call]);
  const pause = useCallback(() => call("pause"), [call]);
  const resume = useCallback(() => call("resume"), [call]);
  const takeBreak = useCallback(() => call("takeBreak"), [call]);
  const skipBreak = useCallback(() => call("skipBreak"), [call]);
  const continueNext = useCallback(() => call("continueNext"), [call]);
  const endEarly = useCallback(() => call("endEarly"), [call]);
  const cancel = useCallback(() => call("cancel"), [call]);
  const reset = useCallback(() => { controller.reset(); goalEvents.current.clear(); setSnapshot(controller.snapshot()); setHistory([]); setDailyGoalMinutesState(null); lastPhase.current = "READY"; notifications.reset(); }, [controller, notifications]);
  const clearHistory = useCallback(() => setHistory([]), []);
  const setDailyGoal = useCallback((minutes) => { const value = Number(minutes); setDailyGoalMinutesState(Number.isFinite(value) && value > 0 ? value : null); }, []);
  const recordMonitoringObservation = useCallback((...args) => controller.recordMonitoringObservation(...args), [controller]);
  const setMonitoringExpected = useCallback((expected) => controller.setMonitoringExpected(expected), [controller]);
  const clearMonitoringContinuity = useCallback(() => controller.clearMonitoringContinuity(), [controller]);
  const recordExpressionObservation = useCallback((...args) => { const result = controller.recordExpressionObservation(...args); if (result) publish(); return result; }, [controller, publish]);
  const recordDrowsinessEvent = useCallback((epoch) => controller.recordDrowsinessEvent(epoch), [controller]);
  const recordIncorrectAlert = useCallback(() => controller.recordIncorrectAlert(), [controller]);

  const dailyGoalProgressSeconds = history.reduce((sum, record) => sum + (record.daily_active_seconds?.[today] ?? 0), 0)
    + (snapshot.record && !terminal(snapshot.phase) ? (snapshot.record.daily_active_seconds?.[today] ?? 0) : 0);
  useEffect(() => {
    if (!dailyGoalMinutes || dailyGoalProgressSeconds < dailyGoalMinutes * 60) return;
    const key = `${today}:${dailyGoalMinutes}`;
    if (goalEvents.current.has(key)) return;
    goalEvents.current.add(key);
    notifications.ingest({ id: `goal-${key}`, type: "STUDY_GOAL_REACHED", source: "study-session", sessionId: snapshot.record?.session_id, timestamp: Date.now(), severity: "info", metadata: { durationMs: dailyGoalProgressSeconds * 1000 } });
  }, [dailyGoalMinutes, dailyGoalProgressSeconds, notifications, snapshot.record?.session_id, today]);

  const value = useMemo(() => ({ snapshot, history, dailyGoalMinutes, dailyGoalProgressSeconds, configure, start, pause, resume, takeBreak, skipBreak, continueNext, endEarly, cancel, clearHistory, setDailyGoal, reset, recordMonitoringObservation, setMonitoringExpected, clearMonitoringContinuity, recordExpressionObservation, recordDrowsinessEvent, recordIncorrectAlert }), [snapshot, history, dailyGoalMinutes, dailyGoalProgressSeconds, configure, start, pause, resume, takeBreak, skipBreak, continueNext, endEarly, cancel, clearHistory, setDailyGoal, reset, recordMonitoringObservation, setMonitoringExpected, clearMonitoringContinuity, recordExpressionObservation, recordDrowsinessEvent, recordIncorrectAlert]);
  return <StudySessionContext.Provider value={value}>{children}</StudySessionContext.Provider>;
}
