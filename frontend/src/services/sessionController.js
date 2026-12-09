import { DROWSINESS_CONFIG } from "../config/drowsinessConfig";
import { DEFAULT_SESSION_CONFIG, validateSessionConfig } from "../config/timerPresets";

export const SESSION_PHASES = Object.freeze(["READY", "FOCUS_ACTIVE", "FOCUS_PAUSED", "BREAK_ACTIVE", "BREAK_PAUSED", "AWAITING_NEXT_INTERVAL", "COMPLETED", "CANCELLED"]);
export const SESSION_HISTORY_LIMIT = 100;
const FOREGROUND_GAP_MS = 5000;
// Background browsers can batch callbacks around once a minute.
const BACKGROUND_GAP_MS = 90_000;
const CLOCK_DRIFT_TOLERANCE_MS = 2000;
const running = (phase) => phase === "FOCUS_ACTIVE" || phase === "BREAK_ACTIVE";
const copyRecord = (record) => record ? structuredClone(record) : null;
export const localDateKey = (timestamp) => {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};
const makeId = (prefix, now) => `${prefix}-${globalThis.crypto?.randomUUID?.() ?? `${Math.floor(now)}-${Math.random().toString(36).slice(2)}`}`;

function appendTimerSpan(record, kind, start, end, durationMs) {
  const spans = record.timer_spans.spans;
  const from = Math.round(start);
  const to = Math.round(end);
  if (from < record.started_at || from < (spans.at(-1)?.end_ms ?? from) ||
      to <= from || durationMs <= 0 || durationMs > to - from + CLOCK_DRIFT_TOLERANCE_MS + 2) return;
  // Compact within UTC minutes. Modern reporting-zone hour boundaries are minute-aligned.
  for (let cursor = from; cursor < to;) {
    const boundary = (Math.floor(cursor / 60_000) + 1) * 60_000;
    const segmentEnd = Math.min(boundary, to);
    const seconds = durationMs * (segmentEnd - cursor) / (to - from) / 1000;
    const previous = spans.at(-1);
    if (previous?.kind === kind && previous.end_ms === cursor && previous.start_ms >= boundary - 60_000 &&
        (previous.seconds + seconds) * 1000 <= segmentEnd - previous.start_ms + CLOCK_DRIFT_TOLERANCE_MS + 2) {
      previous.end_ms = segmentEnd;
      previous.seconds += seconds;
    } else {
      if (spans.length >= 4000) return;
      spans.push({ kind, start_ms: cursor, end_ms: segmentEnd, seconds });
    }
    cursor = segmentEnd;
  }
}

function addDailyDuration(record, durationMs, wallStart, wallEnd) {
  if (durationMs <= 0) return;
  const wallDuration = wallEnd - wallStart;
  if (wallDuration > 0 && Math.abs(wallDuration - durationMs) <= 120_000) {
    let cursor = wallStart;
    while (cursor < wallEnd) {
      const date = new Date(cursor);
      const nextDay = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
      const segmentEnd = Math.min(wallEnd, nextDay);
      const apportionedMs = durationMs * ((segmentEnd - cursor) / wallDuration);
      const key = localDateKey(cursor);
      record.daily_active_seconds[key] = (record.daily_active_seconds[key] ?? 0) + apportionedMs / 1000;
      cursor = segmentEnd;
    }
  } else {
    const key = localDateKey(wallEnd);
    record.daily_active_seconds[key] = (record.daily_active_seconds[key] ?? 0) + durationMs / 1000;
  }
}

export function createStudySessionRecord(config, { id, createdAt, startedAt }) {
  const planned = config.mode === "stopwatch" ? null : config.focusSeconds * config.focusCycles;
  return {
    session_id: id, session_title: config.title, session_mode: config.mode,
    subject_id: config.subjectId, subject_label: config.subjectLabel || null, task_id: config.taskId, study_plan_occurrence_id: config.studyPlanOccurrenceId, study_plan_revision: config.studyPlanRevision,
    status: "in-progress", created_at: createdAt, started_at: startedAt, ended_at: null,
    planned_focus_seconds: planned, active_focus_seconds: 0, paused_seconds: 0,
    break_seconds: 0, interrupted_seconds: 0, unverified_focus_seconds: 0, unverified_elapsed_seconds: 0, elapsed_session_seconds: 0,
    planned_focus_cycles: config.mode === "stopwatch" ? null : config.focusCycles,
    completed_focus_cycles: 0, camera_enabled: false,
    monitoring_eligible_seconds: 0, valid_monitoring_seconds: 0, valid_eye_monitoring_seconds: 0, face_present_seconds: 0,
    drowsiness_event_count: 0, incorrect_alert_count: 0,
    timer_spans: { version: 1, spans: [] },
    expression_observation_summary: {}, focus_intervals: [], break_intervals: [], daily_active_seconds: {},
  };
}

export function calculateSessionStatistics(record) {
  if (!record) return null;
  const active = Math.max(0, Number(record.active_focus_seconds) || 0);
  const unverified = Math.min(active, Math.max(0, Number(record.unverified_focus_seconds) || 0));
  const eligible = Math.min(active - unverified, Math.max(0, Number(record.monitoring_eligible_seconds) || 0));
  const valid = Math.min(eligible, Math.max(0, Number(record.valid_monitoring_seconds) || 0));
  const face = Math.min(valid, Math.max(0, Number(record.face_present_seconds) || 0));
  const validEye = Math.min(face, Math.max(0, Number(record.valid_eye_monitoring_seconds) || 0));
  const coverage = (duration) => eligible > 0 ? duration / eligible * 100 : null;
  const planned = record.planned_focus_seconds;
  return {
    plannedFocusSeconds: planned,
    activeFocusSeconds: active,
    unverifiedFocusSeconds: unverified,
    breakSeconds: Math.max(0, Number(record.break_seconds) || 0),
    pausedSeconds: Math.max(0, Number(record.paused_seconds) || 0),
    elapsedSessionSeconds: Math.max(0, Number(record.elapsed_session_seconds) || 0),
    completedFocusCycles: Math.max(0, Number(record.completed_focus_cycles) || 0),
    monitoringCoveragePercent: coverage(valid),
    eyeMonitoringCoveragePercent: coverage(validEye),
    monitoringEligibleSeconds: eligible,
    monitoringInterruptedSeconds: Math.max(0, eligible - valid),
    cameraFreeFocusSeconds: Math.max(0, active - unverified - eligible),
    facePresentSeconds: face,
    validEyeMonitoringSeconds: validEye,
    expressionObservationCount: Object.values(record.expression_observation_summary ?? {}).reduce((total, count) => total + count, 0),
    facePresencePercent: valid > 0 ? Math.min(100, face / valid * 100) : null,
    plannedCompletionPercent: Number.isFinite(planned) && planned > 0 ? Math.min(100, active / planned * 100) : null,
    validMonitoringSeconds: valid,
    drowsinessEventCount: record.camera_enabled ? Math.max(0, record.drowsiness_event_count) : null,
  };
}

export class StudySessionController {
  constructor({ clock = {} } = {}) {
    this.clock = { monoNow: clock.monoNow ?? (() => globalThis.performance?.now?.() ?? Date.now()), wallNow: clock.wallNow ?? Date.now };
    this.reset();
  }

  reset() {
    this.config = { ...DEFAULT_SESSION_CONFIG };
    this.phase = "READY";
    this.record = null;
    this.remainingMs = null;
    this.elapsedIntervalMs = 0;
    this.currentInterval = null;
    this.currentBreak = null;
    this.pendingNext = null;
    this.lastMono = null;
    this.lastWall = null;
    this.startedMono = null;
    this.clockSuspensionMs = 0;
    this.background = false;
    this.suspended = false;
    this.pauseStartedMono = null;
    this.breakKind = null;
    this.eventSequence = 0;
    this.events = [];
    this.completedIds = new Set();
    this.clearMonitoringContinuity();
    this.cameraConsentEpoch = 0;
    this.monitoringExpected = false;
    return this.snapshot();
  }

  configure(values) {
    if (!["READY", "COMPLETED", "CANCELLED"].includes(this.phase)) return false;
    this.config = validateSessionConfig(values, this.config);
    return true;
  }

  start(values = null) {
    if (!["READY", "COMPLETED", "CANCELLED"].includes(this.phase)) return false;
    if (values) this.config = validateSessionConfig(values, this.config);
    const mono = this.clock.monoNow(); const wall = this.clock.wallNow();
    const id = makeId("study", wall);
    this.record = createStudySessionRecord(this.config, { id, createdAt: wall, startedAt: wall });
    this.phase = "FOCUS_ACTIVE";
    this.clockSuspensionMs = 0;
    this.suspended = false;
    this.startedMono = mono; this.lastMono = mono; this.lastWall = wall;
    this.remainingMs = this.config.mode === "stopwatch" ? null : this.config.focusSeconds * 1000;
    this.elapsedIntervalMs = 0; this.currentInterval = null; this.currentBreak = null;
    this.pendingNext = null; this.pauseStartedMono = null; this.breakKind = null;
    this.clearMonitoringContinuity(); this.monitoringExpected = false; this.completedIds.clear();
    this.emit("SESSION_STARTED", wall, { mode: this.config.mode });
    this.#startFocus(mono, wall);
    return true;
  }

  setBackground(background) {
    const snapshot = this.tick();
    this.background = background;
    return snapshot;
  }

  suspend() {
    this.tick();
    this.suspended = true;
  }

  tick() {
    this.#reconcile();
    return this.snapshot();
  }

  #reconcile() {
    if (!this.record || !["FOCUS_ACTIVE", "FOCUS_PAUSED", "BREAK_ACTIVE", "BREAK_PAUSED"].includes(this.phase)) return;
    const mono = this.clock.monoNow();
    const wall = this.clock.wallNow();
    const monoDelta = Math.max(0, mono - this.lastMono);
    const wallDelta = wall - this.lastWall;
    const clockChanged = Math.abs(wallDelta - monoDelta) > CLOCK_DRIFT_TOLERANCE_MS;
    // A forward wall gap can include sleep on platforms where the monotonic clock stops.
    // Treat that elapsed time as unverified. A backward adjustment never reverses a timer.
    const delta = clockChanged && (this.background || this.suspended) ? Math.max(monoDelta, wallDelta) : monoDelta;
    const uncertain = this.suspended || clockChanged || delta > (this.background ? BACKGROUND_GAP_MS : FOREGROUND_GAP_MS);
    this.suspended = false;
    this.clockSuspensionMs += delta - monoDelta;

    let remainingDelta = delta;
    let spanStart = this.lastWall;
    while (running(this.phase) && this.remainingMs !== null && remainingDelta >= this.remainingMs) {
      const consumed = this.remainingMs;
      remainingDelta -= consumed;
      const intervalStart = this.currentInterval?.started_at ?? this.currentBreak?.started_at;
      const deadline = Math.max(intervalStart, Math.min(wall, this.lastWall + consumed));
      this.#advance(consumed, deadline, uncertain, spanStart);
      spanStart = deadline;
      const deadlineMono = mono - Math.min(monoDelta, remainingDelta);
      if (this.phase === "FOCUS_ACTIVE") this.#completeFocus(deadlineMono, deadline, !uncertain);
      else this.#completeBreak(deadlineMono, deadline, !uncertain);
      if (!running(this.phase)) {
        this.record.interrupted_seconds += remainingDelta / 1000;
        if (this.phase === "COMPLETED") {
          this.record.elapsed_session_seconds = Math.max(0, this.record.elapsed_session_seconds - remainingDelta / 1000);
        }
        remainingDelta = 0;
        break;
      }
    }
    this.#advance(remainingDelta, wall, uncertain, spanStart);
    this.lastMono = mono; this.lastWall = wall;
    if (this.phase !== "COMPLETED") this.#updateElapsed(mono);
  }

  pause() {
    if (!["FOCUS_ACTIVE", "BREAK_ACTIVE"].includes(this.phase)) return false;
    this.tick();
    if (!["FOCUS_ACTIVE", "BREAK_ACTIVE"].includes(this.phase)) return true;
    const mono = this.clock.monoNow(); const wall = this.clock.wallNow();
    this.phase = this.phase === "FOCUS_ACTIVE" ? "FOCUS_PAUSED" : "BREAK_PAUSED";
    this.cameraConsentEpoch += 1;
    this.clearMonitoringContinuity();
    this.pauseStartedMono = mono; this.lastMono = mono; this.lastWall = wall;
    this.emit("SESSION_PAUSED", wall, { reason: "user" });
    return true;
  }

  resume() {
    if (!["FOCUS_PAUSED", "BREAK_PAUSED"].includes(this.phase)) return false;
    this.tick();
    const mono = this.clock.monoNow(); const wall = this.clock.wallNow();
    this.pauseStartedMono = null; this.lastMono = mono; this.lastWall = wall;
    this.phase = this.phase === "FOCUS_PAUSED" ? "FOCUS_ACTIVE" : "BREAK_ACTIVE";
    this.emit("SESSION_RESUMED", wall, { phase: this.phase });
    return true;
  }

  takeBreak() {
    if (this.phase === "AWAITING_NEXT_INTERVAL" && this.pendingNext?.kind === "scheduled-break") return this.#startBreak(this.pendingNext.breakKind, false);
    if (this.phase !== "FOCUS_ACTIVE") return false;
    this.tick();
    if (this.phase !== "FOCUS_ACTIVE") return false;
    const wall = this.clock.wallNow();
    if (this.currentInterval) this.#closeFocusInterval(wall, "interrupted");
    this.currentInterval = null;
    this.pendingNext = { kind: "resume-current", remainingMs: this.remainingMs };
    this.cameraConsentEpoch += 1;
    return this.#startBreak("manual", true);
  }

  skipBreak() {
    if (!this.currentBreak || !["BREAK_ACTIVE", "BREAK_PAUSED"].includes(this.phase)) return false;
    const wall = this.clock.wallNow();
    this.tick();
    if (!this.currentBreak || !["BREAK_ACTIVE", "BREAK_PAUSED"].includes(this.phase)) return false;
    this.#closeBreak(wall, "skipped");
    this.emit("BREAK_SKIPPED", wall, { kind: this.breakKind });
    this.phase = "AWAITING_NEXT_INTERVAL";
    this.currentBreak = null; this.remainingMs = null; this.breakKind = null; this.pendingNext = this.pendingNext ?? { kind: "next-focus" };
    if (this.config.autoNextFocus) this.continueNext();
    return true;
  }

  continueNext(mono = this.clock.monoNow(), wall = this.clock.wallNow()) {
    if (this.phase !== "AWAITING_NEXT_INTERVAL" || !this.pendingNext) return false;
    const pending = this.pendingNext; this.pendingNext = null;
    if (pending.kind === "resume-current") {
      this.remainingMs = pending.remainingMs ?? this.remainingMs;
      this.#startFocus(mono, wall, true);
    } else this.#startFocus(mono, wall);
    return true;
  }

  endEarly() {
    if (!["FOCUS_ACTIVE", "FOCUS_PAUSED", "BREAK_ACTIVE", "BREAK_PAUSED", "AWAITING_NEXT_INTERVAL"].includes(this.phase)) return false;
    this.tick();
    if (["COMPLETED", "CANCELLED"].includes(this.phase)) return true;
    return this.#finish(this.config.mode === "stopwatch" ? "completed" : "ended-early");
  }

  cancel() {
    if (!["FOCUS_ACTIVE", "FOCUS_PAUSED", "BREAK_ACTIVE", "BREAK_PAUSED", "AWAITING_NEXT_INTERVAL"].includes(this.phase)) return false;
    this.tick();
    if (["COMPLETED", "CANCELLED"].includes(this.phase)) return true;
    return this.#finish("cancelled");
  }

  setMonitoringExpected(expected) {
    if (this.monitoringExpected === expected) return;
    this.#reconcile();
    this.monitoringExpected = expected;
    this.clearMonitoringContinuity();
    if (expected && this.phase === "FOCUS_ACTIVE" && this.record) this.record.camera_enabled = true;
  }

  recordMonitoringObservation(result, { frameAt, frameAgeMs, eyeUsable = false, epoch } = {}) {
    if (!this.monitoringExpected || this.phase !== "FOCUS_ACTIVE" || epoch !== this.cameraConsentEpoch) return false;
    const interval = this.currentInterval;
    this.#reconcile();
    if (interval !== this.currentInterval || this.phase !== "FOCUS_ACTIVE") return false;
    const maxGap = DROWSINESS_CONFIG.maximumObservationGapMs;
    const face = result?.status === "face-detected" && result.quality === "usable";
    const scene = face || ["no-face", "multiple-faces"].includes(result?.status);
    const now = this.clock.monoNow();
    if (!Number.isFinite(frameAt) || !Number.isFinite(frameAgeMs) || frameAgeMs < 0
      || frameAt < this.monitoringFloor || frameAt > now || now - frameAt >= maxGap || frameAgeMs >= maxGap) {
      this.lastObservation = null;
      return false;
    }
    if (frameAt <= this.lastSeenFrameAt) return false;
    this.lastSeenFrameAt = frameAt;
    if (!scene) {
      this.lastObservation = null;
      return false;
    }
    const previous = this.lastObservation;
    const eligible = this.record.monitoring_eligible_seconds;
    this.lastObservation = { at: frameAt, eligible, face, eye: face && eyeUsable };
    if (!previous || frameAt - previous.at >= maxGap) return true;
    const seconds = Math.min((frameAt - previous.at) / 1000, Math.max(0, eligible - previous.eligible));
    this.record.valid_monitoring_seconds += seconds;
    if (face && previous.face) this.record.face_present_seconds += seconds;
    if (face && eyeUsable && previous.eye) this.record.valid_eye_monitoring_seconds += seconds;
    return true;
  }

  recordExpressionObservation(expression, epoch = this.cameraConsentEpoch) {
    this.#reconcile();
    if (!this.monitoringExpected || epoch !== this.cameraConsentEpoch || this.phase !== "FOCUS_ACTIVE" || !this.record || !expression) return false;
    const label = String(typeof expression === "string" ? expression : expression.expression ?? "");
    if (!label || label.length > 32) return false;
    this.record.expression_observation_summary[label] = (this.record.expression_observation_summary[label] ?? 0) + 1;
    return true;
  }

  recordDrowsinessEvent(epoch = this.cameraConsentEpoch) { this.#reconcile(); if (!this.monitoringExpected || !this.record || this.phase !== "FOCUS_ACTIVE" || epoch !== this.cameraConsentEpoch) return false; this.record.camera_enabled = true; this.record.drowsiness_event_count += 1; return true; }
  clearMonitoringContinuity() {
    this.lastObservation = null;
    this.monitoringFloor = this.clock.monoNow();
    this.lastSeenFrameAt = -Infinity;
  }

  recordIncorrectAlert() { if (!this.record || this.phase !== "FOCUS_ACTIVE") return false; this.record.incorrect_alert_count += 1; return true; }

  drainEvents() { const result = this.events; this.events = []; return result; }

  snapshot() {
    const now = this.clock.monoNow();
    let elapsed = this.elapsedIntervalMs;
    if (["FOCUS_ACTIVE", "BREAK_ACTIVE"].includes(this.phase) && Number.isFinite(this.lastMono)) elapsed += Math.max(0, now - this.lastMono);
    const isStopwatch = this.config.mode === "stopwatch";
    const currentIntervalElapsed = this.currentInterval ? this.currentInterval.active_ms + (this.phase === "FOCUS_ACTIVE" ? Math.max(0, now - this.lastMono) : 0) : 0;
    const timerValueMs = (this.record?.active_focus_seconds ?? 0) * 1000
      + (this.phase === "FOCUS_ACTIVE" && Number.isFinite(this.lastMono) ? Math.max(0, now - this.lastMono) : 0);
    return { phase: this.phase, config: { ...this.config }, record: copyRecord(this.record), focusIntervalId: this.currentInterval?.interval_id ?? null, cameraConsentEpoch: this.cameraConsentEpoch, remainingMs: isStopwatch && this.phase === "FOCUS_ACTIVE" ? null : Math.max(0, this.remainingMs ?? 0), stopwatchElapsedMs: isStopwatch ? timerValueMs : null, currentIntervalElapsedMs: currentIntervalElapsed, intervalElapsedMs: elapsed, breakKind: this.breakKind, pendingNext: this.pendingNext ? { ...this.pendingNext } : null, summary: calculateSessionStatistics(this.record) };
  }

  #advance(delta, wall, uncertain, spanStart) {
    if (delta <= 0 || !this.record) return;
    if (uncertain && running(this.phase)) this.record.unverified_elapsed_seconds += delta / 1000;
    if (this.phase === "FOCUS_ACTIVE") {
      const counted = this.remainingMs === null ? delta : Math.min(delta, Math.max(0, this.remainingMs));
      this.record.active_focus_seconds += counted / 1000;
      if (!uncertain) appendTimerSpan(this.record, "focus", spanStart, wall, counted);
      this.elapsedIntervalMs += counted;
      if (this.currentInterval) this.currentInterval.active_ms += counted;
      if (uncertain) {
        this.record.unverified_focus_seconds += counted / 1000;
        this.clearMonitoringContinuity();
      } else {
        addDailyDuration(this.record, counted, this.lastWall ?? wall - counted, wall);
        if (this.monitoringExpected) this.record.monitoring_eligible_seconds += counted / 1000;
      }
      if (this.remainingMs !== null) this.remainingMs = Math.max(0, this.remainingMs - delta);
      if (counted < delta) this.record.interrupted_seconds += (delta - counted) / 1000;
    } else if (this.phase === "BREAK_ACTIVE") {
      const counted = this.remainingMs === null ? delta : Math.min(delta, Math.max(0, this.remainingMs));
      this.record.break_seconds += counted / 1000;
      if (!uncertain) appendTimerSpan(this.record, "break", spanStart, wall, counted);
      if (this.currentBreak) this.currentBreak.actual_ms += counted;
      this.elapsedIntervalMs += counted;
      if (this.remainingMs !== null) this.remainingMs = Math.max(0, this.remainingMs - delta);
      if (counted < delta) this.record.interrupted_seconds += (delta - counted) / 1000;
    } else if (["FOCUS_PAUSED", "BREAK_PAUSED"].includes(this.phase)) {
      this.record.paused_seconds += delta / 1000;
      this.elapsedIntervalMs += delta;
    }
    this.#updateElapsed(this.clock.monoNow());
  }

  #updateElapsed(mono) { if (this.record && this.startedMono !== null) this.record.elapsed_session_seconds = Math.max(0, (mono - this.startedMono + this.clockSuspensionMs) / 1000); }
  #startFocus(mono, wall, continuing = false) {
    this.phase = "FOCUS_ACTIVE";
    this.lastMono = mono; this.lastWall = wall; this.elapsedIntervalMs = 0;
    this.clearMonitoringContinuity();
    if (!continuing) {
      if (this.config.mode !== "stopwatch") this.remainingMs = this.config.focusSeconds * 1000;
      const id = makeId("focus", wall);
      this.currentInterval = { interval_id: id, cycle: this.record.completed_focus_cycles + 1, started_at: wall, ended_at: null, planned_seconds: this.config.mode === "stopwatch" ? null : this.config.focusSeconds, active_seconds: 0, active_ms: 0, status: "active" };
      this.record.focus_intervals.push(this.currentInterval);
    } else {
      const id = makeId("focus", wall);
      this.currentInterval = { interval_id: id, cycle: this.record.completed_focus_cycles + 1, started_at: wall, ended_at: null, planned_seconds: this.remainingMs === null ? null : this.remainingMs / 1000, active_seconds: 0, active_ms: 0, status: "active" };
      this.record.focus_intervals.push(this.currentInterval);
    }
    this.emit("FOCUS_INTERVAL_STARTED", wall, { cycle: this.currentInterval?.cycle ?? 1 });
  }

  #completeFocus(mono, wall, autoAdvance) {
    const id = this.currentInterval?.interval_id;
    if (!id || this.completedIds.has(id)) return;
    this.completedIds.add(id);
    this.#closeFocusInterval(wall, "completed");
    this.record.completed_focus_cycles += 1;
    this.currentInterval = null;
    this.emit("FOCUS_INTERVAL_COMPLETED", wall, { cycle: this.record.completed_focus_cycles });
    if (this.record.completed_focus_cycles >= this.config.focusCycles) { this.#finish("completed", wall); return; }
    const kind = this.record.completed_focus_cycles % this.config.longBreakEvery === 0 ? "long" : "short";
    this.pendingNext = { kind: "scheduled-break", breakKind: kind };
    this.phase = "AWAITING_NEXT_INTERVAL"; this.remainingMs = null; this.clearMonitoringContinuity();
    this.cameraConsentEpoch += 1;
    if (autoAdvance && this.config.autoBreakStart) this.#startBreak(kind, false, mono, wall);
  }

  #startBreak(kind, manual, mono = this.clock.monoNow(), wall = this.clock.wallNow()) {
    const duration = kind === "long" ? this.config.longBreakSeconds : this.config.shortBreakSeconds;
    this.breakKind = kind;
    this.phase = "BREAK_ACTIVE"; this.remainingMs = duration * 1000;
    this.elapsedIntervalMs = 0; this.lastMono = mono; this.lastWall = wall;
    this.currentBreak = { interval_id: makeId("break", wall), kind, started_at: wall, ended_at: null, planned_seconds: duration, actual_seconds: 0, actual_ms: 0, status: "active", manual };
    this.record.break_intervals.push(this.currentBreak);
    this.clearMonitoringContinuity();
    this.emit("BREAK_STARTED", wall, { kind, manual });
    return true;
  }

  #completeBreak(mono, wall, autoAdvance) {
    if (!this.currentBreak || this.currentBreak.status !== "active") return;
    const kind = this.breakKind;
    this.#closeBreak(wall, "completed");
    this.emit("BREAK_COMPLETED", wall, { kind });
    this.phase = "AWAITING_NEXT_INTERVAL"; this.remainingMs = null;
    if (this.currentBreak?.manual) this.pendingNext = { kind: "resume-current", remainingMs: this.pendingNext?.remainingMs ?? this.config.focusSeconds * 1000 };
    else this.pendingNext = { kind: "next-focus" };
    this.currentBreak = null; this.breakKind = null;
    if (autoAdvance && this.config.autoNextFocus) this.continueNext(mono, wall);
  }

  #closeFocusInterval(wall, status) {
    if (!this.currentInterval) return;
    this.currentInterval.ended_at = wall; this.currentInterval.status = status;
    this.currentInterval.active_seconds = this.currentInterval.active_ms / 1000;
  }
  #closeBreak(wall, status) {
    if (!this.currentBreak) return;
    this.currentBreak.ended_at = wall; this.currentBreak.status = status;
    this.currentBreak.actual_seconds = this.currentBreak.actual_ms / 1000;
  }

  #finish(status, wall = this.clock.wallNow()) {
    const focusStatus = status === "cancelled" ? "cancelled" : status === "completed" && this.config.mode === "stopwatch" ? "stopped" : "ended-early";
    if (this.currentInterval) this.#closeFocusInterval(wall, focusStatus);
    if (this.currentBreak) this.#closeBreak(wall, status === "cancelled" ? "cancelled" : "ended-early");
    this.record.status = status; this.record.ended_at = wall;
    this.#updateElapsed(this.clock.monoNow());
    this.phase = status === "cancelled" ? "CANCELLED" : "COMPLETED";
    this.remainingMs = null; this.currentInterval = null; this.currentBreak = null; this.pendingNext = null;
    this.clearMonitoringContinuity();
    this.emit(status === "cancelled" ? "SESSION_CANCELLED" : "SESSION_COMPLETED", wall, { status });
    return true;
  }

  emit(type, timestamp, metadata = {}) {
    if (!this.record) return;
    const id = `${this.record.session_id}:${type}:${++this.eventSequence}`;
    this.events.push({ id, type, source: "study-session-controller", sessionId: this.record.session_id, timestamp, severity: "info", metadata });
  }
}
