import { Link, useParams, useSearchParams } from "react-router-dom";
import { usePrivateReport } from "../hooks/usePrivateReport";
import { duration } from "../utils/reportFormat";

const coverage = (value, total) => total > 0 ? `${(100 * value / total).toFixed(1)}%` : "Unavailable";
const reasonName = { reopened: "Eyes reopened", invalid: "Invalid observations", gap: "Observation gap", suspended: "Monitoring suspended", "session-ended": "Session ended" };

export default function SessionAnalysis() {
  const { sessionId } = useParams();
  const [params] = useSearchParams();
  const result = usePrivateReport(`/api/monitoring/sessions/${encodeURIComponent(sessionId)}`);
  let formatter;
  try { formatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium", timeZone: params.get("tz") ?? undefined }); }
  catch { formatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" }); }
  const stamp = (ms) => formatter.format(ms);
  const { session, timer_spans: timer, monitoring } = result.data ?? {};
  const timeline = [
    ...(timer?.spans ?? []).map((span) => ({ ...span, title: span.kind === "focus" ? "Verified focus" : "Break" })),
    ...(monitoring?.events ?? []).flatMap((event) => [
      { ...event, title: event.kind === "closure" ? "Validated prolonged eye closure" : "Monitoring interruption", note: reasonName[event.reason] },
      ...(event.alarm_at_ms != null ? [{ start_ms: event.alarm_at_ms, title: "Eye-closure warning", note: "Warning threshold reached" }] : []),
    ]),
  ].sort((a, b) => a.start_ms - b.start_ms);
  const totals = (monitoring?.buckets ?? []).reduce((result, row) => {
    for (const key of ["eligible_ms", "camera_ms", "eyes_ms", "face_ms", "expression_ms", "camera_samples", "eye_samples"]) result[key] = (result[key] ?? 0) + row[key];
    for (const [label, count] of Object.entries(row.expressions)) result.expressions[label] = (result.expressions[label] ?? 0) + count;
    return result;
  }, { expressions: {} });
  return <div className="page-stack">
    <header className="page-heading"><h1>Session analysis</h1><p><Link to="/sessions">Session History</Link> · <Link to="/analytics?section=monitoring">Focus Monitoring</Link></p></header>
    {result.loading && <p role="status">Loading saved session...</p>}
    {result.error && <p role="alert">The saved session could not be loaded.</p>}
    {session && <>
      <section className="content-card"><h2>{session.session_title}</h2>
        <p>{stamp(session.started_at)} to {stamp(session.ended_at)}</p>
        <dl><dt>Subject</dt><dd>{session.subject_label || "None"}</dd><dt>Task</dt><dd>{session.task_title || "None"}</dd><dt>Study plan</dt><dd>{session.plan_title || "None"}</dd>
          <dt>Verified focus</dt><dd>{duration(session.active_focus_seconds - session.unverified_focus_seconds)}</dd>
          <dt>Unverified elapsed</dt><dd>{duration(session.unverified_elapsed_seconds)}</dd><dt>Recorded breaks</dt><dd>{duration(session.break_seconds)}</dd></dl>
      </section>
      <section className="content-card"><h2>Monitoring coverage</h2>
        {monitoring ? <>
          <p>{coverage(totals.camera_ms, totals.eligible_ms)} camera · {coverage(totals.eyes_ms, totals.eligible_ms)} validated eyes · {coverage(totals.expression_ms, totals.eligible_ms)} expression sampling</p>
          <p>{duration(totals.eligible_ms / 1000)} eligible · {duration(totals.face_ms / 1000)} face present · {totals.camera_samples} camera samples · {totals.eye_samples} valid eye samples</p>
          <p>{totals.eyes_ms > 0 ? `${monitoring.events.filter((event) => event.kind === "closure").length} prolonged closures` : "Eye-closure count unavailable"} · {monitoring.events.filter((event) => event.kind === "interruption").length} interruptions</p>
          <p>Measurement v{monitoring.version} · {monitoring.eye_model} · {monitoring.expression_model}</p>
          <h3>Facial-expression model observations</h3>
          {Object.keys(totals.expressions).length ? <ul>{Object.entries(totals.expressions).map(([label, count]) => <li key={label}>{label} · {count}</li>)}</ul> : <p>No accepted expression samples.</p>}
        </> : <p>Monitoring history is unavailable for this session.</p>}
      </section>
      <section className="content-card"><h2>Session timeline</h2>
        {!timer && <p>UTC timer phases are unavailable for this legacy session.</p>}
        {!!(timer?.unplaced_focus_seconds || timer?.unplaced_break_seconds) && <p>Some recorded activity lacks a reliable time placement.</p>}
        {timeline.length > 0 ? <ol className="session-timeline">{timeline.map((event, index) =>
          <li key={`${event.title}-${event.start_ms}-${index}`}><strong>{event.title}</strong>
            <div>{stamp(event.start_ms)}{event.end_ms != null && ` – ${stamp(event.end_ms)}`}</div>
            {event.note && <div>{event.note}</div>}</li>)}</ol> : <p>No timed activity available.</p>}
      </section>
    </>}
  </div>;
}
