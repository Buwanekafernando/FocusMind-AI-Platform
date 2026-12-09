import { DEFAULT_NOTIFICATION_PREFERENCES, NOTIFICATION_LIMIT } from "../config/notificationConfig";
import { RecommendationEngine } from "./recommendationEngine";

const allowedSnoozes = new Set([5, 10, 15]);
const integerInRange = (value, min, max) => Number.isInteger(Number(value)) && Number(value) >= min && Number(value) <= max;

export function validateNotificationPreferences(input = {}) {
  const next = { ...DEFAULT_NOTIFICATION_PREFERENCES };
  for (const key of ["enabled", "planReminders", "drowsiness", "breakReminders", "hydration", "eyeRelaxation", "stretching", "monitoringQuality", "wellbeingPrompts", "drowsinessAudioAllowed", "timerSoundsAllowed"]) {
    if (key in input && typeof input[key] === "boolean") next[key] = input[key];
  }
  const intervals = { breakIntervalMinutes: [5, 240], hydrationIntervalMinutes: [10, 240], eyeRelaxationIntervalMinutes: [5, 120], stretchingIntervalMinutes: [10, 240] };
  for (const [key, [min, max]] of Object.entries(intervals)) if (key in input && integerInRange(input[key], min, max)) next[key] = Number(input[key]);
  if ("audioVolume" in input && Number.isFinite(Number(input.audioVolume))) next.audioVolume = Math.min(0.3, Math.max(0, Number(input.audioVolume)));
  if ("snoozeMinutes" in input && allowedSnoozes.has(Number(input.snoozeMinutes))) next.snoozeMinutes = Number(input.snoozeMinutes);
  return next;
}

export class NotificationManager {
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.preferences = { ...DEFAULT_NOTIFICATION_PREFERENCES };
    this.engine = new RecommendationEngine({ preferences: this.preferences, now });
    this.notifications = [];
    this.feedback = [];
    this.clock = { sessionId: null, active: false, activeSince: null, activeMs: 0, status: "idle" };
    this.monitoring = { status: "inactive", optedIn: false, timestamp: null };
  }

  updatePreferences(values) {
    this.preferences = validateNotificationPreferences({ ...this.preferences, ...values });
    this.engine.updatePreferences(this.preferences);
    return this.snapshot();
  }

  ingest(event) {
    const item = this.engine.evaluate(event);
    if (item) this.#append(item);
    return item;
  }

  startSession(sessionId, timestamp = this.now(), { reconciled = false } = {}) {
    if (!sessionId || !Number.isFinite(timestamp)) return this.snapshot();
    this.monitoring = { status: "inactive", optedIn: false, timestamp };
    this.clock = { sessionId, active: true, activeSince: timestamp, activeMs: 0, status: "active", reconciled };
    this.ingest({ id: `session-start-${sessionId}`, type: "SESSION_STARTED", source: "study-session", sessionId, timestamp });
    return this.snapshot();
  }

  syncStudyElapsed(sessionId, elapsedMs) {
    if (this.clock.reconciled && this.clock.sessionId === sessionId && Number.isFinite(elapsedMs)) {
      this.clock.activeMs = Math.max(0, elapsedMs);
    }
  }

  pauseSession(timestamp = this.now()) {
    if (this.clock.status !== "active") return this.snapshot();
    this.#advance(timestamp);
    this.clock = { ...this.clock, active: false, activeSince: null, status: "paused" };
    this.ingest({ id: `session-pause-${this.clock.sessionId}-${timestamp}`, type: "SESSION_PAUSED", source: "study-session", sessionId: this.clock.sessionId, timestamp });
    return this.snapshot();
  }

  resumeSession(timestamp = this.now()) {
    if (this.clock.status !== "paused") return this.snapshot();
    this.clock = { ...this.clock, active: true, activeSince: timestamp, status: "active" };
    this.ingest({ id: `session-resume-${this.clock.sessionId}-${timestamp}`, type: "SESSION_RESUMED", source: "study-session", sessionId: this.clock.sessionId, timestamp });
    return this.snapshot();
  }

  finishSession(status = "completed", timestamp = this.now()) {
    if (!["active", "paused"].includes(this.clock.status)) return this.snapshot();
    if (this.clock.status === "active") this.#advance(timestamp);
    const sessionId = this.clock.sessionId;
    this.clock = { ...this.clock, active: false, activeSince: null, status };
    if (status === "completed") this.ingest({ id: `session-completed-${sessionId}`, type: "SESSION_COMPLETED", source: "study-session", sessionId, timestamp });
    else this.ingest({ id: `session-cancelled-${sessionId}`, type: "SESSION_CANCELLED", source: "study-session", sessionId, timestamp });
    this.#clearSessionReminders(sessionId);
    for (const key of this.engine.lastByRule.keys()) if (String(key).startsWith(`${sessionId}:`)) this.engine.lastByRule.delete(key);
    return this.snapshot();
  }

  updateMonitoring({ status, optedIn, timestamp = this.now() }) {
    this.monitoring = { status, optedIn, timestamp };
    const previousMonitoringEventId = this.engine.monitoringEventId;
    const created = this.engine.updateMonitoring({ sessionId: this.clock.sessionId, active: this.clock.active, optedIn, status, timestamp });
    created.forEach((item) => this.#append(item));
    if (previousMonitoringEventId && !this.engine.monitoringEventId) {
      this.notifications = this.notifications.map((item) => item.sourceEventId === previousMonitoringEventId && !item.dismissed ? { ...item, dismissed: true, resolvedAt: timestamp } : item);
    }
    return this.snapshot();
  }

  tick(timestamp = this.now()) {
    this.#expire(timestamp);
    const monitoringItems = this.engine.updateMonitoring({ sessionId: this.clock.sessionId, active: this.clock.active, optedIn: this.monitoring.optedIn, status: this.monitoring.status, timestamp });
    monitoringItems.forEach((item) => this.#append(item));
    if (this.clock.active) {
      this.#advance(timestamp);
      const items = this.engine.evaluateStudyReminders({ sessionId: this.clock.sessionId, activeMs: this.clock.activeMs, timestamp });
      items.forEach((item) => this.#append(item));
    }
    this.#releaseSnoozes(timestamp);
    return this.snapshot();
  }

  markRead(id) { this.notifications = this.notifications.map((item) => item.id === id ? { ...item, read: true } : item); return this.snapshot(); }
  markAllRead() { this.notifications = this.notifications.map((item) => ({ ...item, read: true })); return this.snapshot(); }
  dismiss(id, timestamp = this.now()) { this.notifications = this.notifications.map((item) => item.id === id ? { ...item, dismissed: true, dismissedAt: timestamp, snoozedUntil: null } : item); return this.snapshot(); }

  snooze(id, minutes = this.preferences.snoozeMinutes, timestamp = this.now()) {
    if (!allowedSnoozes.has(Number(minutes))) return this.snapshot();
    this.notifications = this.notifications.map((item) => item.id === id && item.actions.includes("snooze") && !item.dismissed
      ? { ...item, read: true, snoozedUntil: timestamp + Number(minutes) * 60_000 }
      : item);
    return this.snapshot();
  }

  reportFeedback(id, reason, timestamp = this.now()) {
    const allowed = new Set(["not-sleepy", "looking-down", "intentional-closure", "camera-lighting", "other"]);
    const item = this.notifications.find((notification) => notification.id === id);
    if (!item || item.category !== "drowsiness" || !allowed.has(reason)) return this.snapshot();
    const record = { notificationId: id, sourceEventId: item.sourceEventId, reason, timestamp };
    this.feedback = [...this.feedback, record].slice(-NOTIFICATION_LIMIT);
    this.notifications = this.notifications.map((notification) => notification.id === id ? { ...notification, feedback: record, read: true } : notification);
    return this.snapshot();
  }

  reportAudio(id, played) {
    const status = played ? "played" : (this.preferences.drowsinessAudioAllowed ? "not-played" : "muted-by-preference");
    this.notifications = this.notifications.map((item) => item.sourceEventId === id || item.id.endsWith(`-${id}-drowsiness`) || item.id.endsWith(`-${id}-repeatedDrowsiness`)
      ? { ...item, audioRequested: true, audioPlaybackStatus: status }
      : item);
    return this.snapshot();
  }

  clearHistory() { this.notifications = []; this.feedback = []; return this.snapshot(); }

  reset() {
    this.preferences = { ...DEFAULT_NOTIFICATION_PREFERENCES };
    this.engine = new RecommendationEngine({ preferences: this.preferences, now: this.now });
    this.notifications = [];
    this.feedback = [];
    this.clock = { sessionId: null, active: false, activeSince: null, activeMs: 0, status: "idle" };
    this.monitoring = { status: "inactive", optedIn: false, timestamp: null };
    return this.snapshot();
  }

  snapshot() { return { notifications: [...this.notifications], preferences: { ...this.preferences }, activeStudyMs: this.clock.activeMs, sessionStatus: this.clock.status, unreadCount: this.notifications.filter((item) => !item.read && !item.dismissed).length, feedback: [...this.feedback] }; }

  #advance(timestamp) {
    if (this.clock.reconciled || !Number.isFinite(timestamp) || this.clock.activeSince === null) return;
    const delta = Math.max(0, timestamp - this.clock.activeSince);
    this.clock.activeMs += delta;
    this.clock.activeSince = timestamp;
  }

  #append(item) {
    this.notifications = [item, ...this.notifications.filter((old) => old.id !== item.id)].slice(0, NOTIFICATION_LIMIT);
  }

  #expire(timestamp) {
    this.notifications = this.notifications.filter((item) => item.expiresAt > timestamp);
  }

  #releaseSnoozes(timestamp) {
    const activeSession = this.clock.active ? this.clock.sessionId : null;
    this.notifications = this.notifications.map((item) => {
      if (!item.snoozedUntil || item.snoozedUntil > timestamp) return item;
      if (item.sessionId === this.clock.sessionId && this.clock.status === "paused") return item;
      const preferenceKeys = { studyBreak: "breakReminders", hydration: "hydration", eyeRelaxation: "eyeRelaxation", stretching: "stretching" };
      const rulesStillEnabled = item.relatedRuleIds?.every((ruleId) => this.preferences[preferenceKeys[ruleId]] === true) ?? false;
      const stillRelevant = item.sessionId === activeSession && this.clock.status === "active" && this.preferences.enabled && rulesStillEnabled;
      return stillRelevant ? { ...item, snoozedUntil: null, read: false, createdAt: timestamp, expiresAt: timestamp + 24 * 60 * 60 * 1000 } : { ...item, snoozedUntil: null, dismissed: true };
    });
  }

  #clearSessionReminders(sessionId) {
    this.notifications = this.notifications.map((item) => item.sessionId === sessionId && ["study-break", "hydration", "eye-relaxation", "stretching"].includes(item.category) && !item.dismissed ? { ...item, dismissed: true, snoozedUntil: null } : item);
  }
}
