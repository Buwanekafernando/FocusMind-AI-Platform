import { Link } from "react-router-dom";
import ReportChart from "./ReportChart";
import { usePrivateReport } from "../hooks/usePrivateReport";
import { duration } from "../utils/reportFormat";

const coverage = (value, total) => total > 0 ? `${(100 * value / total).toFixed(1)}%` : "Unavailable";
const time = (ms) => ms == null ? "Unavailable" : duration(ms / 1000);

export default function MonitoringReport({ filters }) {
  const result = usePrivateReport(filters ? "/api/monitoring/report" : null, filters);
  if (!filters) return null;
  if (result.loading) return <p role="status">Loading monitoring report...</p>;
  if (result.error) return <p role="alert">Could not load monitoring history. Refresh or choose a shorter date range.</p>;
  if (!result.data?.available) return <section className="empty-state"><h2>Monitoring history is unavailable for this period</h2>
    <p>Reports require retained, consented measurements. <Link to="/settings">Manage monitoring history in Settings</Link>.</p></section>;
  const { totals, days, expressions, sessions, versions } = result.data;
  const expressionRows = Object.entries(expressions).map(([label, count]) => ({ label, count }));
  const expressionTrend = days.map((row) => ({ label: row.date,
    ...Object.fromEntries(expressionRows.map(({ label }) => [label, Object.keys(row.expressions).length ? row.expressions[label] ?? 0 : null])),
  }));
  const rows = days.map((row) => ({ ...row, label: row.date }));
  const measurements = [
    ["Prolonged eye closures", totals.events ?? "Unavailable"],
    ["Average validated closure", time(totals.average_ms)],
    ["Longest validated closure", time(totals.max_ms)],
    ["Events per valid eye-monitored hour", totals.events_per_hour?.toFixed(2) ?? "Unavailable"],
    ["Camera observation coverage", coverage(totals.camera_ms, totals.eligible_ms)],
    ["Valid eye-monitoring coverage", coverage(totals.eyes_ms, totals.eligible_ms)],
    ["Expression sampling coverage", coverage(totals.expression_ms, totals.eligible_ms)],
    ["Monitoring interruptions", `${totals.interruptions} · ${time(totals.interrupted_ms)}`],
  ];
  return <section className="page-stack">
    <h2>Focus Monitoring</h2>
    <p>Rates use valid eye-monitoring time. Coverage uses monitoring-eligible verified focus time. Expression categories are model observations. Sampling can be unavailable, including while a browser tab is hidden.</p>
    <div className="report-metric-grid">{measurements.map(([label, value]) =>
      <section key={label} className="content-card"><h3>{label}</h3><strong>{value}</strong></section>)}</div>
    <div className="content-card">
      <h3>Measurement coverage</h3>
      <p>{time(totals.eligible_ms)} eligible · {time(totals.camera_ms)} camera observations · {time(totals.face_ms)} face present · {time(totals.eyes_ms)} validated eye monitoring</p>
      <p>{totals.camera_samples} camera samples · {totals.eye_samples} valid eye samples · {expressionRows.reduce((sum, row) => sum + row.count, 0)} accepted expression samples</p>
      <p>{versions.map(([version, eye, expression]) => `Measurement v${version} · ${eye} · ${expression}`).join("; ")}</p>
    </div>
    <div className="report-chart-grid">
      <ReportChart title="Prolonged eye-closure event count" type="line" rows={rows} columns={[{ key: "events", label: "Events" }]} note="Events are assigned to the local date on which the closure started." />
      <ReportChart title="Validated prolonged closure duration" rows={rows} columns={[{ key: "closure_ms", label: "Duration", format: time, axis: time }]} />
      <ReportChart title="Facial-expression model observations" type="pie" rows={expressionRows} columns={[{ key: "count", label: "Accepted samples" }]} />
      {!!expressionRows.length && <ReportChart title="Expression observations over time" type="line" rows={expressionTrend}
        columns={expressionRows.map(({ label }) => ({ key: label, label }))} />}
    </div>
    <div className="content-card"><h3>Monitored sessions</h3><ul>{sessions.map((session) => <li key={session}>
      <Link to={`/sessions/${session}?tz=${encodeURIComponent(filters.tz)}`}>View session timeline · {session.slice(-8)}</Link>
    </li>)}</ul></div>
  </section>;
}
