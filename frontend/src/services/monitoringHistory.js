import { DROWSINESS_CONFIG } from "../config/drowsinessConfig";
import { EXPRESSION_LABELS } from "../config/monitoringConfig";

const minute = 60_000;
const maxGap = DROWSINESS_CONFIG.maximumObservationGapMs;
const blank = (minute_ms) => ({ minute_ms, eligible_ms: 0, camera_ms: 0, face_ms: 0, eyes_ms: 0,
  camera_samples: 0, eye_samples: 0, expression_ms: 0, expressions: {} });

function append(spans, start, end) {
  if (end <= start) return;
  if (spans.at(-1)?.end === start) spans.at(-1).end = end;
  else spans.push({ start, end });
}

function overlaps(left, right, callback) {
  let index = 0;
  for (const span of left) {
    while (right[index]?.end <= span.start) index++;
    for (let cursor = index; right[cursor]?.start < span.end; cursor++) {
      const start = Math.max(span.start, right[cursor].start);
      const end = Math.min(span.end, right[cursor].end);
      if (end > start) callback(start, end);
    }
  }
}

export class MonitoringHistoryCollector {
  constructor(sessionId, generation, effective, now = Date.now()) {
    this.sessionId = sessionId;
    this.generation = generation;
    this.start = Math.max(effective, now);
    this.spans = Object.fromEntries(["eligible_ms", "camera_ms", "face_ms", "eyes_ms", "expression_ms"].map((key) => [key, []]));
    this.samples = new Map();
    this.events = [];
  }

  enable(at) { this.enabledAt ??= Math.max(this.start, at); }

  endEvent(reason) {
    if (this.closure) {
      this.events.push({ ...this.closure, reason });
      this.closure = null;
    }
  }

  clear(reason, at) {
    this.endEvent(reason);
    if (this.previous && (at == null || at - this.previous.at > maxGap)) this.gapStart ??= this.previous.at;
    this.previous = null;
    this.previousExpression = null;
    if (at != null) this.endGap(at, reason);
  }

  endGap(at, reason = "gap") {
    if (this.gapStart != null && at > this.gapStart) {
      this.events.push({ kind: "interruption", start_ms: this.gapStart, end_ms: at, reason });
    }
    this.gapStart = null;
  }

  suspend(at, reason = "suspended") {
    if (this.enabledAt != null) append(this.spans.eligible_ms, this.enabledAt, at);
    this.enabledAt = null;
    this.clear(reason, at);
  }

  sample(at) {
    const key = Math.floor(at / minute) * minute;
    if (!this.samples.has(key)) this.samples.set(key, blank(key));
    return this.samples.get(key);
  }

  observe(result, metadata, outcome) {
    if (this.enabledAt == null) return;
    const at = Math.floor(result?.timestamp);
    const camera = ["face-detected", "no-face", "multiple-faces"].includes(result?.status)
      && metadata?.frameAgeMs >= 0 && metadata.frameAgeMs < maxGap;
    if (!Number.isFinite(at) || at < this.enabledAt) return;
    if (!camera || (this.previous && at <= this.previous.at)) { this.clear("invalid"); return; }
    const eye = outcome?.monitoringAvailability === "available";
    const face = result.status === "face-detected";
    const prev = this.previous;
    if (prev && at - prev.at > maxGap) this.clear("gap");
    if (!eye && prev?.eye && this.previous) {
      this.endEvent("invalid");
      this.gapStart ??= prev.at;
    }
    if (eye) this.endGap(at);
    const continuous = this.previous;
    if (continuous) {
      append(this.spans.camera_ms, continuous.at, at);
      if (continuous.face && face) append(this.spans.face_ms, continuous.at, at);
      if (continuous.eye && eye) append(this.spans.eyes_ms, continuous.at, at);
    }
    const row = this.sample(at);
    row.camera_samples++;
    if (eye) row.eye_samples++;
    if (this.closure) {
      if (!eye || outcome.eyeState !== "closed") this.endEvent(eye && outcome.eyeState === "open" ? "reopened" : "invalid");
      else if (Math.abs(at - Math.floor(outcome.closureDurationMs) - this.closure.start_ms) <= 1) this.closure.end_ms = at;
      else this.endEvent("gap");
    }
    if (outcome?.event && eye) {
      const start = at - Math.floor(outcome.event.closureDurationMs);
      if (start >= this.enabledAt && at - start >= 5000) {
        this.closure = { kind: "closure", start_ms: start, end_ms: at, alarm_at_ms: at };
      }
    }
    this.previous = { at, eye, face };
  }

  expression(label, timestamp) {
    const at = Math.floor(timestamp);
    if (this.enabledAt == null || !Number.isFinite(at) || at < this.enabledAt || !EXPRESSION_LABELS.includes(label)) return;
    if (this.previousExpression != null) {
      const gap = at - this.previousExpression;
      if (gap <= 0) return;
      if (gap <= 2000) append(this.spans.expression_ms, this.previousExpression, at);
    }
    const row = this.sample(at);
    row.expressions[label] = (row.expressions[label] ?? 0) + 1;
    this.previousExpression = at;
  }

  finish(record) {
    this.suspend(record.ended_at, "session-ended");
    const spans = record.timer_spans?.spans.filter((span) => span.kind === "focus").map(({ start_ms, end_ms }) => ({
      start: Math.max(this.start, start_ms), end: Math.min(record.ended_at, end_ms),
    })).filter(({ start, end }) => end > start) ?? [];
    const eligible = [];
    overlaps(this.spans.eligible_ms, spans, (start, end) => append(eligible, start, end));
    const buckets = new Map();
    const addCoverage = (key, start, end) => {
      for (let at = start; at < end;) {
        const from = Math.floor(at / minute) * minute;
        const stop = Math.min(end, from + minute);
        if (!buckets.has(from)) buckets.set(from, { ...blank(from), ...this.samples.get(from) });
        buckets.get(from)[key] += stop - at;
        at = stop;
      }
    };
    for (const range of eligible) addCoverage("eligible_ms", range.start, range.end);
    for (const key of ["camera_ms", "face_ms", "eyes_ms", "expression_ms"]) {
      overlaps(this.spans[key], eligible, (start, end) => addCoverage(key, start, end));
    }
    const serialized = [...buckets.values()].sort((a, b) => a.minute_ms - b.minute_ms).slice(0, 1441);
    for (const row of serialized) row.expression_ms = Math.min(row.expression_ms, row.face_ms);
    if (!serialized.length) return null;
    const events = this.events.sort((a, b) => a.start_ms - b.start_ms)
      .filter((event) => eligible.some((range) => range.start <= event.start_ms && range.end >= event.end_ms)
        && event.end_ms <= serialized.at(-1).minute_ms + minute)
      .reduce((result, event) => {
        if (result.length < 500 && (result.at(-1)?.end_ms ?? 0) <= event.start_ms) result.push(event);
        return result;
      }, []);
    return { generation: this.generation, version: 1, eye_model: "mediapipe-face-landmarker-v1",
      expression_model: "face-api-expression-worker-v1", buckets: serialized, events };
  }
}
