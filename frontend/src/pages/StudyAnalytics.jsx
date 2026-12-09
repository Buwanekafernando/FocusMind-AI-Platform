import MonitoringReport from "../components/MonitoringReport";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { useAccountStudy } from "../context/accountStudyState";
import { useTaskQuery } from "../hooks/useTaskQuery";
import { addCalendarDays, calendarRange, formatCalendarDate, moveCalendar } from "../utils/plannerCalendar";
import ReportChart, { ReportTable } from "../components/ReportChart";
import { duration } from "../utils/reportFormat";

const periods = ["day", "week", "month", "custom"];
const sections = [["overview", "Overview"], ["performance", "Study Performance"], ["tasks", "Tasks and Planning"],
  ["wellbeing", "Well-being Insights"], ["monitoring", "Focus Monitoring"]];
const supportedZones = [...new Set(["UTC", ...(Intl.supportedValuesOf?.("timeZone") ?? [])])].sort();
const zoneOnDevice = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
function validDay(value) {
  if (!datePattern.test(value ?? "")) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}
const durationColumn = (key, label) => ({ key, label, format: duration, axis: (value) => Math.round(value / 60) + "m" });
const valued = (rows) => rows.some((row) => row.seconds > 0);

function todayIn(zone) {
  try { return new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(new Date()); }
  catch { return new Intl.DateTimeFormat("sv-SE").format(new Date()); }
}

function windowFor(day, period) {
  if (period === "week") return calendarRange(day, "week");
  if (period === "month") {
    const first = `${day.slice(0, 7)}-01`;
    return { first, before: moveCalendar(first, "month", 1) };
  }
  return { first: day, before: addCalendarDays(day, 1) };
}

function labelDates(rows) {
  return rows.map((row) => ({ ...row, label: row.date }));
}

function percent(value) {
  return value == null ? "Unavailable" : `${(value * 100).toFixed(0)}%`;
}

function Metric({ title, value, note }) {
  return <article className="content-card metric-card"><h3>{title}</h3><strong>{value}</strong>{note && <p>{note}</p>}</article>;
}

function changeCopy(change, time = false) {
  if (!change || change.absolute == null) return "Comparison unavailable";
  const sign = change.absolute > 0 ? "+" : "";
  const difference = time ? duration(change.absolute) : String(change.absolute);
  return change.percent == null ? `${sign}${difference} vs previous period`
    : `${sign}${change.percent.toFixed(1)}% (${sign}${difference}) vs previous period`;
}

function GoalStatus({ study }) {
  const counts = (rows) => {
    const assessable = rows.filter((row) => row.achieved !== null);
    return assessable.length ? `${assessable.filter((row) => row.achieved).length} of ${assessable.length}` : "Unavailable";
  };
  return <>
    <Metric title="Daily goals achieved" value={counts(study.daily_goals)} note="Overall focus, recorded goals and assessable days" />
    <Metric title="Weekly goals achieved" value={counts(study.weekly_goals)} note="Overall focus, full Monday-based weeks with assessable goals" />
  </>;
}

function SubjectChart({ study }) {
  const series = study.by_subject.filter((row) => row.seconds > 0);
  const chart = series.length > 12 ? [...series.slice(0, 11), {
    label: "Other subjects", seconds: series.slice(11).reduce((sum, row) => sum + row.seconds, 0),
  }] : series;
  return <ReportChart title="Study time by subject" rows={chart} tableRows={study.by_subject}
    columns={[durationColumn("seconds", "Verified study")]} type="pie" note={series.length > 12 ? "The table includes all subjects and the chart groups smaller categories." : undefined} />;
}

function Overview({ data }) {
  const { study, comparison, tasks, planner } = data;
  return <>
    <div className="report-metric-grid">
      <Metric title="Verified study" value={duration(study.verified_seconds)} note={changeCopy(comparison.verified_seconds, true)} />
      <Metric title="Study sessions" value={study.session_count} note={changeCopy(comparison.session_count)} />
      <Metric title="Completed focus intervals" value={study.completed_intervals} note={changeCopy(comparison.completed_intervals)} />
      <Metric title="Recorded break time" value={duration(study.break_seconds)} note={changeCopy(comparison.break_seconds, true)} />
      <Metric title="Average verified session" value={duration(study.average_session_seconds)} note={changeCopy(comparison.average_session_seconds, true)} />
      <Metric title="Average focus interval" value={duration(study.average_interval_seconds)} note={`${study.interval_sample_count} ended intervals · recorded timer duration`} />
      <Metric title="Tasks completed in period" value={tasks.completed_in_period} note={changeCopy(comparison.completed_tasks)} />
      <Metric title="Completed study plans" value={planner.counts.completed} note={changeCopy(comparison.completed_plans)} />
      <GoalStatus study={study} />
    </div>
    {data.insights.length > 0 && <section className="content-card"><h2>Study observations</h2><ul>{data.insights.map((line) => <li key={line}>{line}</li>)}</ul></section>}
    <div className="report-chart-grid">
      <ReportChart title="Study activity trend" type="line" rows={labelDates(study.days)} columns={[durationColumn("verified_seconds", "Verified study")]}
        note="Calendar buckets exclude verified totals without a reliable date placement." />
      <SubjectChart study={study} />
    </div>
  </>;
}

const weekNames = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function Heatmaps({ study }) {
  const values = new Map(study.hourly.map(({ weekday, hour, seconds }) => [`${weekday}:${hour}`, seconds]));
  const reportHour = weekNames.flatMap((weekday, i) => Array.from({ length: 24 }, (_, hour) => ({
    label: `${weekday} ${String(hour).padStart(2, "0")}:00`, seconds: values.get(`${i}:${hour}`) ?? 0,
  })));
  const hourMax = Math.max(1, ...reportHour.map((item) => item.seconds));
  const calendar = labelDates(study.days);
  const dayMax = Math.max(1, ...calendar.map((item) => item.verified_seconds));
  const shades = (value, max) => ({ "--heat": value ? .18 + .82 * (value / max) : 0 });
  return <div className="report-chart-grid">
    <section className="content-card"><h3>Study by weekday and hour</h3>
      <p>Hours use verified activity with UTC spans. Repeated local hours are combined in their weekday and hour cell.</p>
      {study.timed_focus_seconds > 0 ? <div className="report-heat-scroll" tabIndex={0} aria-label="Hourly heatmap scroll region">
        <div className="report-hour-grid" aria-hidden="true">
          {weekNames.map((name, index) => <div className="report-hour-row" key={name}><span>{name}</span>
            {reportHour.slice(index * 24, index * 24 + 24).map((item) => <span className="report-heat-cell" key={item.label}
              title={`${item.label} · ${duration(item.seconds)}`} style={shades(item.seconds, hourMax)} />)}</div>)}
        </div>
      </div> : <p>Hourly activity is unavailable for this period.</p>}
      {study.timed_focus_seconds > 0 && <details><summary>View weekday and hour table</summary>
        <ReportTable title="Verified study by hour" rows={reportHour} columns={[durationColumn("seconds", "Verified study")]} /></details>}
    </section>
    <section className="content-card"><h3>Calendar study consistency</h3>
      <p>Daily cells include the original saved civil dates for legacy sessions.</p>
      <div className="report-calendar-grid" aria-hidden="true">
        {calendar.map((item, index) => <span key={item.date} className="report-heat-cell"
          title={`${item.date} · ${duration(item.verified_seconds)}`} style={{
            ...shades(item.verified_seconds, dayMax),
            ...(index === 0 && { gridColumnStart: ((new Date(`${item.date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1 }),
          }}>{Number(item.date.slice(-2))}</span>)}
      </div>
      <details><summary>View calendar activity table</summary>
        <ReportTable title="Calendar activity" rows={calendar} columns={[durationColumn("verified_seconds", "Verified study")]} /></details>
    </section>
  </div>;
}

function Performance({ study }) {
  const dailyGoals = labelDates(study.daily_goals).map((row) => ({
    ...row, goal_seconds: row.target_minutes == null ? null : row.target_minutes * 60,
    goal_result: row.achieved == null ? (row.goal_status === "off" ? "Off" : row.goal_status === "unknown" ? "Unknown historical goal" : "Insufficient date coverage")
      : row.achieved ? "Reached" : "Not reached",
  }));
  const weeklyGoals = labelDates(study.weekly_goals).map((row) => ({
    ...row, goal_seconds: row.target_minutes == null ? null : row.target_minutes * 60,
    goal_result: row.achieved == null ? (row.goal_status === "off" ? "Off" : row.goal_status === "unknown" ? "Unknown historical goal" : "Insufficient date coverage")
      : row.achieved ? "Reached" : "Not reached",
  }));
  return <>
    <div className="report-chart-grid">
      <ReportChart title="Daily study hours" rows={labelDates(study.days)} columns={[durationColumn("verified_seconds", "Verified study")]} />
      <ReportChart title="Weekly study trend" type="line" rows={labelDates(study.weekly_trend)} columns={[durationColumn("seconds", "Verified study")]} />
      <ReportChart title="Monthly study trend" type="line" rows={labelDates(study.monthly_trend)} columns={[durationColumn("seconds", "Verified study")]} />
      <SubjectChart study={study} />
      <ReportChart title="Focus and breaks by day" type="stack"
        rows={study.timed_focus_seconds || study.timed_break_seconds ? labelDates(study.days) : []}
        columns={[durationColumn("focus_seconds", "Verified focus"), durationColumn("break_seconds", "Breaks")]}
        note="Only activity placed by UTC spans is charted." />
      <ReportChart title="Average verified session duration" type="line" rows={labelDates(study.days)}
        columns={[durationColumn("average_session_seconds", "Average verified session")]} />
      <ReportChart title="Daily goal achievement" type="line" rows={dailyGoals} tableRows={dailyGoals}
        columns={[durationColumn("seconds", "Overall daily focus"), durationColumn("goal_seconds", "Recorded goal")]}
        note="Account-wide by design. Missing historical goals appear as gaps." />
      <ReportChart title="Weekly goal achievement" type="line" rows={weeklyGoals}
        columns={[durationColumn("seconds", "Overall weekly focus"), durationColumn("goal_seconds", "Recorded goal")]}
        note="Full Monday-based weeks. Missing historical goals appear as gaps." />
    </div>
    <Heatmaps study={study} />
    <details className="content-card"><summary>Goal evidence and achievement status</summary>
      <ReportTable title="Daily goal status" rows={dailyGoals} columns={[{ key: "goal_result", label: "Status" }]} />
      {!!weeklyGoals.length && <ReportTable title="Weekly goal status" rows={weeklyGoals} columns={[{ key: "goal_result", label: "Status" }]} />}
    </details>
  </>;
}

function TasksAndPlanning({ data }) {
  const { study, tasks, planner } = data;
  const taskStatus = [{ label: "Completed", count: tasks.completed }, { label: "Pending", count: tasks.pending }];
  const planStatus = Object.entries(planner.counts).map(([label, count]) => ({ label, count }));
  const estimates = tasks.estimates.map((item) => ({ ...item, estimate_seconds: item.estimate_minutes == null ? null : item.estimate_minutes * 60 }));
  return <>
    <div className="report-metric-grid">
      <Metric title="Completed tasks" value={tasks.completed} note="Status as of the reporting cutoff" />
      <Metric title="Pending tasks" value={tasks.pending} note="Includes in-progress tasks" />
      <Metric title="Overdue tasks" value={tasks.overdue} note="Incomplete tasks due by the reporting cutoff" />
      <Metric title="Due-task completion rate" value={percent(tasks.completion_rate)}
        note={`${tasks.cohort_completed} completed of ${tasks.cohort_size} tasks due within the selected dates`} />
      <Metric title="Plan-attributed study" value={duration(planner.recorded_seconds)} note="Verified time linked to occurrences in the selected date cohort" />
      <Metric title="Planned study" value={duration(planner.planned_seconds)} note="Targets of non-cancelled occurrences" />
      <Metric title="Required tasks completed" value={`${planner.completed_tasks} of ${planner.required_tasks}`} note="Shared tasks count once" />
      <Metric title="Replacement occurrences" value={planner.rescheduled + planner.carried}
        note={`${planner.rescheduled} rescheduled · ${planner.carried} carried forward, by replacement date`} />
    </div>
    <div className="report-chart-grid">
      <ReportChart title="Task status distribution" type="pie" rows={taskStatus.filter((item) => item.count > 0)} columns={[{ key: "count", label: "Tasks" }]} />
      <ReportChart title="Task completion trend" type="line" rows={labelDates(tasks.completion_trend)} columns={[{ key: "count", label: "Completion actions" }]}
        note="A task completed again after reopening contributes a new transition." />
      <ReportChart title="Estimated versus actual verified study" rows={estimates.slice(0, 12)} tableRows={estimates}
        columns={[durationColumn("estimate_seconds", "Estimate"), durationColumn("recorded_seconds", "Verified study")]}
        note="Tasks with verified study in the period or a due date within it. The chart shows up to 12 tasks." />
      <ReportChart title="Study time by task" type="pie" rows={study.by_task.slice(0, 12).filter((row) => row.seconds > 0)}
        tableRows={study.by_task} columns={[durationColumn("seconds", "Verified study")]} note="The chart shows up to 12 categories. The table includes all tasks." />
      <ReportChart title="Study time by category" type="pie" rows={study.by_category.slice(0, 12).filter((row) => row.seconds > 0)}
        tableRows={study.by_category} columns={[durationColumn("seconds", "Verified study")]} note="The table includes all saved categories." />
      <SubjectChart study={study} />
      <ReportChart title="Plan outcomes" type="pie" rows={planStatus.filter((item) => item.count > 0)} tableRows={planStatus} columns={[{ key: "count", label: "Occurrences" }]} />
      <ReportChart title="Planned versus actual study" rows={labelDates(planner.days)}
        columns={[durationColumn("planned_seconds", "Planned"), durationColumn("recorded_seconds", "Verified plan time")]} />
      <ReportChart title="Daily plan achievement" type="line" rows={labelDates(planner.days)}
        columns={[{ key: "scheduled", label: "Non-cancelled plans" }, { key: "completed", label: "Completed plans" }]} />
      <ReportChart title="Weekly plan achievement" type="line" rows={labelDates(planner.weeks)}
        columns={[{ key: "scheduled", label: "Non-cancelled plans" }, { key: "completed", label: "Completed plans" }]} />
    </div>
  </>;
}

function Wellbeing({ study }) {
  return <>
    <div className="report-metric-grid">
      <Metric title="Average uninterrupted focus interval" value={duration(study.average_uninterrupted_seconds)} note={`${study.uninterrupted_sample_count} contiguous verified spans within the range`} />
      <Metric title="Recorded breaks with reliable timing" value={study.timed_break_count} note="Frequency excludes breaks without UTC span data" />
      <Metric title="Long focus intervals" value={study.long_intervals} note="At least 60 continuous verified minutes" />
    </div>
    <ReportChart title="Study and break distribution" type="pie"
      rows={[{ label: "Verified study", seconds: study.verified_seconds }, { label: "Recorded breaks", seconds: study.break_seconds }].filter((row) => row.seconds > 0)}
      columns={[durationColumn("seconds", "Timer duration")]} note="Descriptive timer activity. Voluntary check-in reporting is unavailable." />
  </>;
}

export default function StudyAnalytics() {
  const account = useAccountStudy();
  const [search, setSearch] = useSearchParams();
  const zone = search.get("tz") || zoneOnDevice;
  const period = periods.includes(search.get("period")) ? search.get("period") : "week";
  const fallback = windowFor(todayIn(zone), period);
  const first = validDay(search.get("first")) ? search.get("first") : fallback.first;
  const before = validDay(search.get("before")) ? search.get("before") : fallback.before;
  const section = sections.some(([key]) => key === search.get("section")) ? search.get("section") : "overview";
  const dimensions = Object.fromEntries(["subject_id", "task_id", "plan_id"].map((key) => [key, search.get(key) ?? ""]));
  const filters = { first, before, tz: zone, period, ...Object.fromEntries(Object.entries(dimensions).filter(([, value]) => value)) };
  const dateValid = first < before;
  const query = useTaskQuery(dateValid && section !== "monitoring" ? "/api/analytics/report" : null, filters);
  const options = useTaskQuery("/api/analytics/options");
  const recent = useTaskQuery("/api/study/sessions", { limit: 5 });
  const set = (patch) => setSearch(Object.fromEntries(Object.entries({ ...filters, section, ...patch }).filter(([, value]) => value)));
  const changePeriod = (next) => set({ period: next, ...(next === "custom" ? {} : windowFor(first, next)) });
  const move = (direction) => {
    if (period === "custom") {
      const days = Math.round((Date.parse(before) - Date.parse(first)) / 86_400_000) * direction;
      set({ first: addCalendarDays(first, days), before: addCalendarDays(before, days) });
    } else set(windowFor(moveCalendar(first, period, direction), period));
  };
  return <div className="page-stack analytics-page">
    <header className="page-heading"><p className="eyebrow">FOCUSMIND</p><h1>Study Analytics</h1>
      <p>Review recorded study activity, tasks, and plans.</p></header>
    {!account?.enabled ? <section className="empty-state"><h2>Sign in to view your reports</h2></section> : <>
      <section className="content-card report-controls" aria-label="Report filters">
        <div className="control-actions">
          <button type="button" className="secondary-button" aria-label="Previous report period" disabled={!dateValid} onClick={() => move(-1)}><ChevronLeft size={18} /></button>
          <button type="button" className="secondary-button" onClick={() => set(windowFor(todayIn(zone), period))}>Current period</button>
          <button type="button" className="secondary-button" aria-label="Next report period" disabled={!dateValid} onClick={() => move(1)}><ChevronRight size={18} /></button>
          <span>{formatCalendarDate(first)} to {formatCalendarDate(addCalendarDays(before, -1))}</span>
        </div>
        <div className="task-field-grid">
          <label>Report period <select value={period} onChange={(event) => changePeriod(event.target.value)}>
            <option value="day">Daily</option><option value="week">Weekly</option><option value="month">Monthly</option><option value="custom">Custom</option>
          </select></label>
          <label>Start date <input type="date" value={first} onChange={(event) => { if (event.target.value) set({ first: event.target.value, period: "custom" }); }} /></label>
          <label>End date <input type="date" value={addCalendarDays(before, -1)} onChange={(event) => {
            if (event.target.value) set({ before: addCalendarDays(event.target.value, 1), period: "custom" });
          }} /></label>
          <label>Reporting time zone <select value={zone} onChange={(event) => set({ tz: event.target.value })}>
            {[...new Set([zone, ...supportedZones])].map((value) => <option key={value}>{value}</option>)}
          </select></label>
          {[["subject_id", "Subject", "subjects"], ["task_id", "Task", "tasks"], ["plan_id", "Study plan", "plans"]].map(([key, label, collection]) => {
            const items = options.data?.[collection] ?? [];
            const selected = dimensions[key];
            return <label key={key}>{label} <select value={selected} onChange={(event) => set({ [key]: event.target.value })}>
              <option value="">All</option>{selected && !items.some((item) => item.id === selected) && <option value={selected}>Selected {label.toLowerCase()}</option>}
              {items.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select></label>;
          })}
        </div>
        {options.error && <p role="status">Some filter choices could not be loaded. <button className="secondary-button" onClick={account.reload}>Retry</button></p>}
        {["subjects", "tasks", "plans"].some((key) => options.data?.[`${key}_truncated`]) && <p>Filter lists show the 500 most recently created records per type.</p>}
      </section>
      <nav className="control-actions" aria-label="Analytics sections">
        {sections.map(([key, name]) => <button key={key} type="button" aria-pressed={section === key}
          className={section === key ? "primary-link" : "secondary-button"} onClick={() => set({ section: key })}>{name}</button>)}
      </nav>
      <details className="content-card"><summary>Analyze a saved session</summary>
        {recent.loading && <p role="status">Loading saved sessions...</p>}
        {recent.error && <p>Recent sessions could not be loaded.</p>}
        {!!recent.data?.items?.length && <ul>{recent.data.items.map((session) => <li key={session.session_id}>
          <Link to={`/sessions/${session.session_id}?tz=${encodeURIComponent(zone)}`}>{session.session_title}</Link>
        </li>)}</ul>}
        <Link to="/sessions">Browse Session History</Link>
      </details>
      {!dateValid && <p role="alert">Choose an end date on or after the start date.</p>}
      {query.loading && section !== "monitoring" && <p role="status">Loading study report...</p>}
      {query.error && section !== "monitoring" && <p role="alert">Could not load this report. Check the date range or connection. <button className="secondary-button" onClick={account.reload}>Retry</button></p>}
      {section === "monitoring" && <MonitoringReport filters={dateValid ? filters : null} />}
      {query.data?.study && section !== "monitoring" && <>
        <section className="content-card report-availability" aria-label="Reporting coverage">
          <h2>Reporting coverage</h2><p>{query.data.study.timed_sessions} sessions with UTC spans · {query.data.study.legacy_sessions} legacy sessions · {duration(query.data.study.unverified_focus_seconds)} unverified focus and {duration(query.data.study.unverified_elapsed_seconds)} total unverified elapsed in the starting-session cohort.</p>
          <p>{duration(query.data.study.timed_focus_seconds)} placed in the selected time zone. Legacy study uses original browser dates. Break charts and hourly activity require UTC spans. See Focus Monitoring for consented monitoring history.</p>
          {(query.data.study.unplaced_focus_seconds > 0 || query.data.study.unplaced_break_seconds > 0) && <p>Some verified time or breaks lack a reliable clock placement. Date-specific results omit those spans.</p>}
          <p>Previous period {query.data.range.previous_first} to {addCalendarDays(query.data.range.previous_before, -1)}. Calendar goal results use account-wide focus.</p>
        </section>
        {!(query.data.study.session_count || query.data.study.sessions_touching_period || valued(query.data.study.by_subject) ||
          query.data.tasks.completed || query.data.tasks.pending || Object.values(query.data.planner.counts).some(Boolean)) &&
          <section className="empty-state"><h2>No saved study activity for these filters</h2><p>Change the dates or save a study session to see your activity here.</p></section>}
        {section === "overview" && <Overview data={query.data} />}
        {section === "performance" && <Performance study={query.data.study} />}
        {section === "tasks" && <TasksAndPlanning data={query.data} />}
        {section === "wellbeing" && <Wellbeing study={query.data.study} />}
      </>}
    </>}
  </div>;
}
