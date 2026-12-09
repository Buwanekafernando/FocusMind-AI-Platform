const sessionFields = [
  "session_title", "session_mode", "status", "created_at", "started_at", "ended_at",
  "active_focus_seconds", "break_seconds", "paused_seconds", "unverified_focus_seconds",
  "unverified_elapsed_seconds", "elapsed_session_seconds", "planned_focus_seconds",
  "completed_focus_cycles", "task_id", "subject_id", "subject_label", "study_plan_occurrence_id", "study_plan_revision",
];
const intervalFields = ["interval_id", "started_at", "ended_at", "active_seconds", "status"];
const pick = (record, fields) => Object.fromEntries(fields.filter((field) => field in record).map((field) => [field, record[field]]));

export function studySessionPayload(record) {
  const data = pick(record, sessionFields);
  data.created_at = Math.round(data.created_at);
  data.started_at = Math.max(data.created_at, Math.round(data.started_at));
  data.ended_at = Math.max(data.started_at, Math.round(data.ended_at));
  data.focus_intervals = record.focus_intervals.map((item) => ({
    ...pick(item, intervalFields), started_at: Math.round(item.started_at), ended_at: Math.round(Math.max(item.started_at, item.ended_at)),
  }));
  data.daily_active_seconds = Object.fromEntries(Object.entries(record.daily_active_seconds)
    .filter(([day, seconds]) => /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(seconds) && seconds >= 0));
  if (record.timer_spans?.version === 1) {
    const spans = record.timer_spans.spans.filter((span) => span.start_ms >= data.started_at && span.end_ms <= data.ended_at)
      .map((span) => pick(span, ["kind", "start_ms", "end_ms", "seconds"]));
    const placed = spans.reduce((total, span) => ({ ...total, [span.kind]: total[span.kind] + span.seconds }), { focus: 0, break: 0 });
    data.timer_spans = {
      version: 1, spans,
      unplaced_focus_seconds: Math.max(0, data.active_focus_seconds - data.unverified_focus_seconds - placed.focus),
      unplaced_break_seconds: Math.max(0, data.break_seconds - placed.break),
    };
  }
  return data;
}

export function studyFocusPreferences(config) {
  return pick(config, ["mode", "focusSeconds", "shortBreakSeconds", "longBreakSeconds",
    "focusCycles", "longBreakEvery", "completionSound", "autoBreakStart", "autoNextFocus"]);
}
