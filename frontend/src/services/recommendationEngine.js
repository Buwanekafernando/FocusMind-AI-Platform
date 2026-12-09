import { DEFAULT_NOTIFICATION_PREFERENCES, NOTIFICATION_EXPIRY_MS, NOTIFICATION_LIMIT, NOTIFICATION_RULES, RECOMMENDATION_MESSAGES } from "../config/notificationConfig";

export const APPLICATION_EVENT_TYPES = Object.freeze([
  "PROLONGED_EYE_CLOSURE", "REPEATED_EYE_CLOSURE", "MONITORING_UNAVAILABLE", "MONITORING_QUALITY_LOW",
  "MONITORING_RECOVERED", "STUDY_DURATION_REACHED", "SESSION_STARTED", "SESSION_PAUSED", "SESSION_RESUMED",
  "SESSION_COMPLETED", "SESSION_CANCELLED", "WELLBEING_CHECKIN_SUBMITTED",
  "FOCUS_INTERVAL_STARTED", "FOCUS_INTERVAL_COMPLETED", "BREAK_STARTED", "BREAK_COMPLETED", "BREAK_SKIPPED", "STUDY_GOAL_REACHED",
  "STUDY_PLAN_UPCOMING", "TASK_DEADLINE_APPROACHING", "TASK_OVERDUE", "TASK_COMPLETED",
]);

const validTimestamp = (value) => Number.isFinite(value) && value >= 0;
const keyOf = (value) => String(value ?? "").trim();
const snoozableRules = new Set(["studyBreak", "hydration", "eyeRelaxation", "stretching"]);
const SEEN_ID_LIMIT = NOTIFICATION_LIMIT * 5;
const remember = (set, value) => {
  set.add(value);
  while (set.size > SEEN_ID_LIMIT) set.delete(set.values().next().value);
};
const allowedMetadataKeys = new Set(["repeated", "closureDurationMs", "status", "activeMs", "rules", "submitted", "taskId", "goalId", "deadlineAt", "durationMs", "reason"]);
const sensitiveMetadataKey = /(landmark|image|video|embedding|facial.?data|face.?data|frame.?data|pixel)/i;
const getMessage = (ruleId) => RECOMMENDATION_MESSAGES[ruleId];
const enabledFor = (ruleId, preferences) => {
  if (!preferences.enabled) return false;
  if (ruleId === "drowsiness" || ruleId === "repeatedDrowsiness") return preferences.drowsiness;
  if (ruleId === "planReminder") return preferences.planReminders;
  if (ruleId === "studyBreak") return preferences.breakReminders;
  if (ruleId === "hydration") return preferences.hydration;
  if (ruleId === "eyeRelaxation") return preferences.eyeRelaxation;
  if (ruleId === "stretching") return preferences.stretching;
  if (ruleId === "monitoringQuality") return preferences.monitoringQuality;
  if (ruleId === "wellbeing") return preferences.wellbeingPrompts;
  return true;
};

export function createApplicationEvent({ id, type, source, sessionId = null, timestamp = Date.now(), severity = "info", metadata = {} }) {
  if (!keyOf(id) || !APPLICATION_EVENT_TYPES.includes(type) || !keyOf(source) || !validTimestamp(timestamp)) return null;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const safeMetadata = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (!allowedMetadataKeys.has(key) || sensitiveMetadataKey.test(key)) continue;
    if (["string", "boolean"].includes(typeof value) || (typeof value === "number" && Number.isFinite(value))) safeMetadata[key] = typeof value === "string" ? value.slice(0, 160) : value;
    else if (key === "rules" && Array.isArray(value)) safeMetadata.rules = value.filter((item) => typeof item === "string" && item.length <= 64).slice(0, 10);
  }
  return { id: keyOf(id).slice(0, 160), type, source: keyOf(source).slice(0, 80), sessionId: sessionId ? keyOf(sessionId).slice(0, 160) : null, timestamp, severity, metadata: safeMetadata };
}

export function createNotification({ ruleId, event, title, message, priority, category, now = Date.now(), deduplicationKey, relatedRuleIds = null }) {
  const rule = NOTIFICATION_RULES[ruleId];
  const copy = getMessage(ruleId);
  if (!rule || !event || !validTimestamp(now) || !(title || copy?.title) || !(message || copy?.message)) return null;
  const id = `notification-${event.id}-${ruleId}`;
  return {
    id, ruleId, sourceEventId: event.id, sessionId: event.sessionId ?? null,
    category: category ?? rule.category, priority: priority ?? rule.priority,
    title: title ?? copy.title, message: message ?? copy.message,
    createdAt: now, expiresAt: now + NOTIFICATION_EXPIRY_MS,
    read: false, dismissed: false, snoozedUntil: null,
    actions: ["read", "dismiss", ...(rule.category === "drowsiness" ? ["feedback"] : []), ...(snoozableRules.has(ruleId) ? ["snooze"] : [])],
    audioRequested: false, audioPlaybackStatus: "not-requested",
    deduplicationKey: deduplicationKey ?? `${ruleId}:${event.id}`,
    relatedRuleIds: relatedRuleIds ?? [ruleId],
  };
}

export class RecommendationEngine {
  constructor({ preferences, now = Date.now } = {}) {
    this.now = now;
    this.preferences = { ...DEFAULT_NOTIFICATION_PREFERENCES, ...preferences };
    this.seenEvents = new Set();
    this.seenKeys = new Set();
    this.lastByRule = new Map();
    this.notifications = [];
    this.monitoringUnavailableSince = null;
    this.monitoringEventId = null;
  }

  updatePreferences(preferences) { this.preferences = { ...this.preferences, ...preferences }; }

  evaluate(input) {
    const event = createApplicationEvent(input);
    if (!event || this.seenEvents.has(event.id)) return null;
    remember(this.seenEvents, event.id);
    const mapping = {
      PROLONGED_EYE_CLOSURE: [event.metadata.repeated === true ? "repeatedDrowsiness" : "drowsiness"],
      REPEATED_EYE_CLOSURE: ["repeatedDrowsiness"],
      MONITORING_UNAVAILABLE: ["monitoringQuality"], MONITORING_QUALITY_LOW: ["monitoringQuality"],
      STUDY_PLAN_UPCOMING: ["planReminder"],
      WELLBEING_CHECKIN_SUBMITTED: ["wellbeing"], SESSION_COMPLETED: ["sessionCompleted"],
      FOCUS_INTERVAL_COMPLETED: ["focusIntervalCompleted"], BREAK_COMPLETED: ["breakCompleted"], STUDY_GOAL_REACHED: ["studyGoalReached"],
    };
    const ruleIds = mapping[event.type] ?? [];
    const outputs = [];
    for (const ruleId of new Set(ruleIds)) {
      if (!enabledFor(ruleId, this.preferences)) continue;
      const rule = NOTIFICATION_RULES[ruleId];
      const previous = this.lastByRule.get(ruleId) ?? -Infinity;
      if (event.timestamp - previous < rule.cooldownMs) continue;
      const deduplicationKey = `${ruleId}:${event.id}`;
      if (this.seenKeys.has(deduplicationKey)) continue;
      const notification = createNotification({ ruleId, event, now: this.now(), deduplicationKey });
      if (!notification) continue;
      this.lastByRule.set(ruleId, event.timestamp);
      remember(this.seenKeys, deduplicationKey);
      outputs.push(notification);
    }
    this.notifications = [...outputs, ...this.notifications].slice(0, NOTIFICATION_LIMIT);
    return outputs[0] ?? null;
  }

  evaluateStudyReminders({ sessionId, activeMs, timestamp = this.now() }) {
    if (!sessionId || !validTimestamp(activeMs) || !this.preferences.enabled) return [];
    const thresholds = [];
    const add = (ruleId, minutes, label) => {
      const interval = Number(minutes) * 60_000;
      if (!enabledFor(ruleId, this.preferences) || !Number.isFinite(interval) || interval < 60_000) return;
      const occurrence = Math.floor(activeMs / interval);
      const lastKey = `${sessionId}:${ruleId}`;
      const prior = this.lastByRule.get(lastKey) ?? 0;
      if (occurrence > prior && occurrence >= 1) thresholds.push({ ruleId, lastKey, occurrence, label });
    };
    add("studyBreak", this.preferences.breakIntervalMinutes, "break");
    add("hydration", this.preferences.hydrationIntervalMinutes, "hydration");
    add("eyeRelaxation", this.preferences.eyeRelaxationIntervalMinutes, "eyes");
    add("stretching", this.preferences.stretchingIntervalMinutes, "stretching");
    if (!thresholds.length) return [];
    const unique = [...new Map(thresholds.map((item) => [item.ruleId, item])).values()];
    unique.forEach(({ lastKey, occurrence }) => this.lastByRule.set(lastKey, occurrence));
    const breakDue = unique.some((item) => item.ruleId === "studyBreak");
    const stretchDue = unique.some((item) => item.ruleId === "stretching");
    const grouped = unique.map((item) => item.ruleId);
    let ruleId = "studyBreak";
    let title = RECOMMENDATION_MESSAGES.shortBreak.title;
    let message = RECOMMENDATION_MESSAGES.shortBreak.message;
    let category = "study-break";
    if (breakDue && activeMs >= Number(this.preferences.breakIntervalMinutes) * 60_000 * 2) {
      title = RECOMMENDATION_MESSAGES.longBreak.title;
      message = RECOMMENDATION_MESSAGES.longBreak.message;
    }
    if (!breakDue && unique.length === 1) {
      ({ ruleId } = unique[0]);
      const copy = RECOMMENDATION_MESSAGES[ruleId];
      title = copy.title; message = copy.message; category = NOTIFICATION_RULES[ruleId].category;
    }
    if (!breakDue && unique.length > 1) {
      ruleId = unique[0].ruleId;
      title = "Study reminders";
      message = unique.map((item) => RECOMMENDATION_MESSAGES[item.ruleId].message).join(" ");
      category = NOTIFICATION_RULES[ruleId].category;
    } else if (!breakDue && stretchDue) {
      title = "Time for a movement break";
      message = "You have been studying for a while. Consider taking a break, looking away from the screen, and stretching if comfortable.";
      category = "study-break";
    } else if (breakDue && stretchDue) {
      message += " You could also stretch if comfortable.";
    }
    if (breakDue) {
      const extras = unique.filter((item) => !["studyBreak", "stretching"].includes(item.ruleId));
      if (extras.length) message += ` ${extras.map((item) => RECOMMENDATION_MESSAGES[item.ruleId].message).join(" ")}`;
    }
    const eventId = `study-${sessionId}-${grouped.join("-")}-${Math.floor(activeMs / 60_000)}`;
    const event = createApplicationEvent({ id: eventId, type: "STUDY_DURATION_REACHED", source: "study-session-clock", sessionId, timestamp, metadata: { activeMs, rules: grouped } });
    const rule = NOTIFICATION_RULES[ruleId];
    const previous = this.lastByRule.get(`cooldown:${ruleId}`) ?? -Infinity;
    if (timestamp - previous < rule.cooldownMs) return [];
    const notification = createNotification({ ruleId, event, title, message, category, now: this.now(), deduplicationKey: `${sessionId}:${grouped.join("+")}:${eventId}`, relatedRuleIds: grouped });
    if (!notification || this.seenKeys.has(notification.deduplicationKey)) return [];
    notification.actions = ["read", "dismiss", "snooze"];
    remember(this.seenKeys, notification.deduplicationKey);
    this.lastByRule.set(`cooldown:${ruleId}`, timestamp);
    this.notifications = [notification, ...this.notifications].slice(0, NOTIFICATION_LIMIT);
    return [notification];
  }

  updateMonitoring({ sessionId, active, optedIn, status, timestamp = this.now(), sustainedMs = 10_000 }) {
    const unavailable = active && optedIn && ["no-face", "multiple-faces", "uncertain", "error", "unavailable", "limited"].includes(status);
    if (!unavailable) {
      this.monitoringUnavailableSince = null;
      if (this.monitoringEventId) {
        this.notifications = this.notifications.map((item) => item.sourceEventId === this.monitoringEventId && !item.dismissed ? { ...item, dismissed: true, resolvedAt: timestamp } : item);
        this.monitoringEventId = null;
      }
      return [];
    }
    this.monitoringUnavailableSince ??= timestamp;
    if (timestamp - this.monitoringUnavailableSince < sustainedMs || this.monitoringEventId) return [];
    const event = createApplicationEvent({ id: `monitoring-${sessionId}-${this.monitoringUnavailableSince}`, type: "MONITORING_UNAVAILABLE", source: "browser-monitoring", sessionId, timestamp, severity: "warning", metadata: { status } });
    const notification = this.evaluate(event);
    this.monitoringEventId = event?.id ?? null;
    return notification ? [notification] : [];
  }

  getNotifications() { return this.notifications; }
}
