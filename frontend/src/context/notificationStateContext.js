import { createContext } from "react";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "../config/notificationConfig";

const noop = () => {};
const fallback = {
  notifications: [], preferences: DEFAULT_NOTIFICATION_PREFERENCES, unreadCount: 0, activeStudyMs: 0,
  sessionStatus: "idle", feedback: [], toast: null, ingest: noop, startSession: noop,
  syncStudyElapsed: noop, pauseSession: noop, resumeSession: noop, finishSession: noop, updateMonitoring: noop,
  updatePreferences: noop, markRead: noop, markAllRead: noop, dismiss: noop, snooze: noop,
  reportFeedback: noop, reportAudio: noop, clearHistory: noop, reset: noop, clearToast: noop,
  audioEnabled: false, audioStatus: "not-enabled", audioPlayedCount: 0,
  enableAudio: async () => false, disableAudio: noop, playDrowsinessAudio: async () => false,
  playTimerAudio: async () => false, playTestSound: async () => false,
  setAudioVolume: noop, stopDrowsinessAudio: noop,
};

export default createContext(fallback);
