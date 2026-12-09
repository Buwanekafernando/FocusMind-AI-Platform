import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { NotificationManager } from "../services/notificationManager";
import { AudioAlertService } from "../services/audioAlertService";
import { useAccountStudy } from "./accountStudyState";
import NotificationContext from "./notificationStateContext";

export function NotificationProvider({ children }) {
  const account = useAccountStudy();
  const persistSettings = account?.updateSettings;
  const savedPreferences = account?.settings.notifications;
  const manager = useMemo(() => new NotificationManager(), []);
  const audioService = useMemo(() => new AudioAlertService(), []);
  const [state, setState] = useState(() => manager.snapshot());
  const [toast, setToast] = useState(null);
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [audioStatus, setAudioStatus] = useState("Enable audio to hear alarms");
  const [audioPlayedCount, setAudioPlayedCount] = useState(0);
  const audioEnabledRef = useRef(false);
  const previewVersion = useRef(0);
  const [desktopEnabled, setDesktopEnabled] = useState(false);
  const [desktopStatus, setDesktopStatus] = useState("Off");
  const desktopOptIn = useRef(false);
  const desktopEyeWarning = useRef(null);
  const setDesktopNotifications = useCallback(async (enabled) => {
    desktopOptIn.current = enabled;
    if (!enabled) {
      desktopEyeWarning.current?.close();
      desktopEyeWarning.current = null;
      setDesktopEnabled(false);
      setDesktopStatus("Off");
      return;
    }
    try {
      const permission = await window.Notification.requestPermission();
      if (!desktopOptIn.current) return;
      if (permission === "granted") {
        setDesktopEnabled(true);
        setDesktopStatus("Enabled");
      } else {
        desktopOptIn.current = false;
        setDesktopStatus(permission === "denied" ? "Permission denied" : "Permission not granted");
      }
    } catch {
      desktopOptIn.current = false;
      setDesktopStatus("Browser notifications unavailable");
    }
  }, []);
  const toastTimer = useRef(null);
  const toastPriority = useRef(null);
  const sync = useCallback((next, showToast = false) => {
    setState(next);
    if (showToast) {
      const item = next.notifications[0];
      if (item && desktopOptIn.current && window.Notification?.permission === "granted"
          && (document.visibilityState === "hidden" || !document.hasFocus())
          && ["drowsiness", "study-break", "hydration", "eye-relaxation", "stretching", "study-plan"].includes(item.category)) {
        try {
          const eyeWarning = item.category === "drowsiness";
          const notification = new window.Notification("FocusMind", {
            body: eyeWarning ? "Take a short break" : item.category === "study-plan" ? "A study plan starts soon." : "A study break or wellness reminder is available.",
            tag: item.id,
            silent: true,
          });
          if (eyeWarning) {
            desktopEyeWarning.current?.close();
            desktopEyeWarning.current = notification;
          }
        } catch {
          desktopOptIn.current = false;
          setDesktopEnabled(false);
          setDesktopStatus("Browser notifications unavailable on this device");
        }
      }
      const currentPriority = { high: 3, medium: 2, low: 1 }[toastPriority.current] ?? 0;
      const nextPriority = { high: 3, medium: 2, low: 1 }[item?.priority] ?? 0;
      if (item && nextPriority >= currentPriority) {
        toastPriority.current = item.priority;
        setToast(item);
        window.clearTimeout(toastTimer.current);
        toastTimer.current = window.setTimeout(() => { toastPriority.current = null; setToast(null); }, 8000);
      }
    }
    return next;
  }, []);
  const call = useCallback((method, ...args) => {
    const before = manager.snapshot().notifications[0]?.id;
    manager[method](...args);
    const next = manager.snapshot();
    return sync(next, Boolean(next.notifications[0]?.id && next.notifications[0].id !== before));
  }, [manager, sync]);
  const enableAudio = useCallback(async () => {
    try {
      if (!(await audioService.enable())) return false;
      audioEnabledRef.current = true;
      setAudioEnabled(true); setAudioStatus("ready");
      return true;
    } catch (error) {
      audioEnabledRef.current = false;
      setAudioEnabled(false); setAudioStatus(error instanceof Error ? error.message : "Audio output is unavailable.");
      return false;
    }
  }, [audioService]);
  const disableAudio = useCallback(() => {
    previewVersion.current += 1;
    audioEnabledRef.current = false; audioService.disable();
    setAudioEnabled(false); setAudioStatus("Muted");
  }, [audioService]);
  const setAudioVolume = useCallback((value) => {
    const next = Math.min(0.3, Math.max(0, Number(value)));
    audioService.setVolume(next);
    persistSettings?.({ notifications: { audioVolume: next } });
    return call("updatePreferences", { audioVolume: next });
  }, [audioService, call, persistSettings]);
  const playAudio = useCallback(async (eventId, kind) => {
    try {
      const played = await audioService.play(eventId, { kind });
      if (played) setAudioStatus(kind === "test" ? "Ready. Test alarm started." : "Ready");
      else if (kind === "test") setAudioStatus("Test sound unavailable. Check the volume or wait for the current sound to end.");
      return played;
    } catch (error) {
      setAudioStatus(error instanceof Error ? `Audio playback failed. ${error.message}` : "Audio playback failed.");
      return false;
    }
  }, [audioService]);
  const playDrowsinessAudio = useCallback(async (eventId) => {
    const preferences = manager.preferences;
    if (!audioEnabledRef.current || !preferences.enabled || !preferences.drowsiness || !preferences.drowsinessAudioAllowed) return false;
    const played = await playAudio(eventId, "drowsiness");
    if (played) setAudioPlayedCount((count) => count + 1);
    return played;
  }, [manager, playAudio]);
  const playTimerAudio = useCallback(async (eventId) => {
    const preferences = manager.preferences;
    if (!audioEnabledRef.current || !preferences.enabled || !preferences.timerSoundsAllowed) return false;
    return playAudio(eventId, "timer");
  }, [manager, playAudio]);
  const playTestSound = useCallback(async () => {
    const version = ++previewVersion.current;
    if (!(await enableAudio()) || version !== previewVersion.current) return false;
    return playAudio(null, "test");
  }, [enableAudio, playAudio]);
  const stopDrowsinessAudio = useCallback((options) => {
    if (options?.includeTest) previewVersion.current += 1;
    audioService.stopDrowsiness(options);
    desktopEyeWarning.current?.close();
    desktopEyeWarning.current = null;
  }, [audioService]);
  const actions = useMemo(() => ({
    ingest: (event) => call("ingest", event),
    syncStudyElapsed: (...args) => manager.syncStudyElapsed(...args),
    startSession: (...args) => call("startSession", ...args),
    pauseSession: (...args) => call("pauseSession", ...args),
    resumeSession: (...args) => call("resumeSession", ...args),
    finishSession: (...args) => call("finishSession", ...args),
    updateMonitoring: (...args) => call("updateMonitoring", ...args),
    updatePreferences: (values = {}) => { persistSettings?.({ notifications: values }); if ("audioVolume" in values) audioService.setVolume(Number(values.audioVolume)); return call("updatePreferences", values); },
    markRead: (...args) => call("markRead", ...args),
    markAllRead: (...args) => call("markAllRead", ...args),
    dismiss: (...args) => call("dismiss", ...args),
    snooze: (...args) => call("snooze", ...args),
    reportFeedback: (...args) => call("reportFeedback", ...args),
    reportAudio: (...args) => call("reportAudio", ...args),
    clearHistory: (...args) => call("clearHistory", ...args),
    reset: () => { void setDesktopNotifications(false); window.clearTimeout(toastTimer.current); toastPriority.current = null; setToast(null); audioEnabledRef.current = false; audioService.disable(); setAudioEnabled(false); setAudioStatus("Enable audio to hear alarms"); setAudioPlayedCount(0); return call("reset"); },
    clearToast: () => { toastPriority.current = null; setToast(null); },
    enableAudio, disableAudio, playDrowsinessAudio, playTimerAudio, playTestSound, setAudioVolume, stopDrowsinessAudio, setDesktopNotifications,
  }), [audioService, call, manager, disableAudio, enableAudio, playDrowsinessAudio, playTestSound, playTimerAudio, setAudioVolume, stopDrowsinessAudio, setDesktopNotifications, persistSettings]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const before = manager.snapshot();
      const next = manager.tick();
      sync(next, next.unreadCount > before.unreadCount || next.notifications[0]?.id !== before.notifications[0]?.id);
    }, 1000);
    return () => { window.clearInterval(timer); window.clearTimeout(toastTimer.current); };
  }, [manager, sync]);
  useEffect(() => () => { audioEnabledRef.current = false; previewVersion.current += 1; desktopOptIn.current = false; desktopEyeWarning.current?.close(); void audioService.close().catch(() => {}); }, [audioService]);

  useEffect(() => {
    if (!savedPreferences) return undefined;
    let active = true;
    queueMicrotask(() => {
      if (!active || Object.entries(savedPreferences).every(([key, value]) => manager.preferences[key] === value)) return;
      if ("audioVolume" in savedPreferences) audioService.setVolume(savedPreferences.audioVolume);
      call("updatePreferences", savedPreferences);
    });
    return () => { active = false; };
  }, [savedPreferences, call, audioService, manager]);

  const value = useMemo(() => ({ ...state, toast, audioEnabled, audioStatus, audioPlayedCount, desktopEnabled, desktopStatus, ...actions }), [state, toast, audioEnabled, audioStatus, audioPlayedCount, desktopEnabled, desktopStatus, actions]);
  return <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>;
}
