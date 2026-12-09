import { CalendarDays, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { LaunchPlan, ScheduleTime } from "../components/PlannerSchedule";
import TaskEditor from "../components/TaskEditor";
import useNotifications from "../hooks/useNotifications";
import useStudySession from "../hooks/useStudySession";
import { useAccountStudy } from "../context/accountStudyState";
import { taskError, useTaskDate, useTaskLabels, useTaskQuery } from "../hooks/useTaskQuery";
import { addCalendarDays, calendarRange, formatCalendarDate, moveCalendar, planStatus, studyMinutes } from "../utils/plannerCalendar";

const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const labels = [["duration","Target duration"],["tasks","Required tasks"],["both","Duration and required tasks"],["manual","Manual completion"]];
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const requestId = () => crypto.randomUUID().replaceAll("-", "").slice(0, 24);

function PlanEditor({ action, item, day, onClose }) {
  const account = useAccountStudy();
  const today = useTaskDate();
  const subjects = useTaskLabels("subjects");
  const [search, setSearch] = useState("");
  const tasks = useTaskQuery("/api/tasks", { today, q: search, limit: 30, sort: "title" });
  const series = useTaskQuery(action === "series" ? `/api/planner/plans/${item.plan_id}` : null);
  const [links, setLinks] = useState(() => item?.tasks ?? []);
  const [kind, setKind] = useState(item?.kind ?? "flexible");
  const [method, setMethod] = useState(item?.completion_method ?? "duration");
  const [recurrence, setRecurrence] = useState(item?.recurrence ?? "once");
  const [newTask, setNewTask] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const dialog = useRef(null);
  const id = useId();
  const creation = useRef(null);
  const moving = action === "reschedule" || action === "carry-forward";
  const titles = { new: "New study plan", edit: "Edit occurrence", series: "Edit future schedule",
    reschedule: "Reschedule plan", "carry-forward": "Carry forward remaining work" };
  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
  }, []);
  const addTask = (task) => setLinks((current) => current.some((entry) => entry.id === task.id) ? current : [...current, { ...task, required: false }]);
  const submit = async (event) => {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const value = (name) => form.get(name);
    let methodName = "patch";
    let url = `/api/planner/occurrences/${item?.id}`;
    const dateAndTimes = { date: value("date"), start_time: kind === "scheduled" ? value("start_time") : null,
      end_time: kind === "scheduled" ? value("end_time") : null };
    let data = dateAndTimes;
    if (moving) {
      methodName = "post";
      url += `/${action}`;
      data = { ...data, expected_revision: item.revision };
    } else {
      data = { ...data, kind, title: value("title"), description: value("description"), timezone: value("timezone"),
        subject_id: value("subject_id") || null, target_minutes: Number(value("target_minutes")), recurrence,
        weekdays: recurrence === "weekly" ? form.getAll("weekdays").map(Number) : [],
        task_ids: links.map((task) => task.id), required_task_ids: links.filter((task) => task.required).map((task) => task.id),
        completion_method: method };
      if (action === "new") {
        creation.current ??= requestId();
        methodName = "post";
        url = "/api/planner/plans";
      } else {
        if (action === "series") url = `/api/planner/plans/${item.plan_id}`;
        data.expected_revision = action === "series" ? series.data?.revision : item.revision;
      }
    }
    setBusy(true);
    setError("");
    try {
      await account.request({ method: methodName, url, data, ...(action === "new" && { headers: { "Idempotency-Key": creation.current } }) });
      account.reload();
      dialog.current?.close();
    } catch (error) {
      setError(taskError(error, "Could not save the study plan. Try again."));
    } finally { setBusy(false); }
  };
  const initialDay = action === "edit" ? item.date : moving || action === "series"
    ? [today, addCalendarDays(item.date, 1), action === "series" ? addCalendarDays(today, 1) : today].sort().at(-1)
    : [today, day].sort().at(-1);
  return <>
    <dialog className="workspace-dialog task-editor planner-dialog" ref={dialog} aria-labelledby={id} onClose={onClose}
      onCancel={(event) => { if (busy) event.preventDefault(); }}>
      <h2 id={id}>{titles[action]}</h2>
      <form onSubmit={submit}>
        {moving ? <p>{item.title}. Previously recorded time stays with the original occurrence.</p> :
          <><label>Plan title <input name="title" defaultValue={item?.title ?? ""} maxLength={120} required autoFocus /></label>
          <label>Description <textarea name="description" defaultValue={item?.description ?? ""} maxLength={4000} rows={2} /></label>
          <div className="task-field-grid">
            <label>Plan type <select value={kind} onChange={(event) => setKind(event.target.value)}>
              <option value="flexible">Flexible daily plan</option><option value="scheduled">Scheduled plan</option>
            </select></label>
            <label>Subject <select name="subject_id" defaultValue={item?.subject_id ?? ""}>
              <option value="">No subject</option>{item?.subject_id && !subjects.data?.items.some((entry) => entry.id === item.subject_id) && <option value={item.subject_id}>{item.subject_name}</option>}
              {subjects.data?.items.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </select></label>
            <label>Target study minutes <input name="target_minutes" type="number" min={1} max={1440} defaultValue={item?.replacement_of ? Math.max(1, Math.ceil(item.target_seconds / 60)) : item?.target_minutes ?? 30} required /></label>
            <label>Completion method <select value={method} onChange={(event) => setMethod(event.target.value)}>
              {labels.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select></label>
          </div></>}
        <div className="task-field-grid">
          <label>{action === "series" ? "Apply from date" : "Plan date"} <input name="date" type="date" defaultValue={initialDay}
            min={action === "edit" ? initialDay : today} readOnly={action === "edit"} required /></label>
          {!moving && <label>Time zone <input name="timezone" defaultValue={item?.timezone ?? browserZone()} readOnly={Boolean(item)} maxLength={80} required /></label>}
          {kind === "scheduled" && <>
            <label>Start time <input name="start_time" type="time" defaultValue={item?.start_time ?? "09:00"} required /></label>
            <label>End time <input name="end_time" type="time" defaultValue={item?.end_time ?? "10:00"} required /></label>
          </>}
        </div>
        {kind === "flexible" && <p>Due at the end of the selected local day.</p>}
        {!moving && <>
          {action !== "edit" && <label>Repeat <select value={recurrence} onChange={(event) => setRecurrence(event.target.value)}>
            <option value="once">Does not repeat</option><option value="daily">Daily</option><option value="weekly">Selected weekdays</option>
          </select></label>}
          {recurrence === "weekly" && <fieldset className="planner-weekdays"><legend>Repeat on</legend>
            {weekdays.map((label, index) => <label key={label}><input type="checkbox" name="weekdays" value={index}
              defaultChecked={item?.weekdays?.includes(index)} /> {label}</label>)}
          </fieldset>}
          <fieldset><legend>Linked tasks</legend>
            <label>Find an existing task <input value={search} onChange={(event) => setSearch(event.target.value)} maxLength={120} /></label>
            {tasks.error && <p role="alert">Tasks could not be loaded. <button type="button" className="secondary-button" onClick={account.reload}>Retry</button></p>}
            <div className="task-inline-form">
              <label>Add existing task <select value="" onChange={(event) => {
                const item = tasks.data?.items.find((entry) => entry.id === event.target.value);
                if (item) addTask(item);
              }}><option value="">Choose one</option>{tasks.data?.items.filter((task) => !links.some((entry) => entry.id === task.id)).map((task) =>
                <option key={task.id} value={task.id}>{task.title}</option>)}</select></label>
              <button type="button" className="secondary-button" onClick={() => setNewTask(true)}>Create linked task</button>
            </div>
            <ul className="task-subtasks">{links.map((task) => <li key={task.id}>
              <span>{task.title}{task.archived ? " (archived)" : ""}</span>
              <label><input type="checkbox" aria-label={`Require ${task.title}`} checked={task.required}
                onChange={(event) => setLinks((items) => items.map((item) => item.id === task.id ? { ...item, required: event.target.checked } : item))} /> Required</label>
              <button type="button" className="secondary-button" aria-label={`Unlink ${task.title}`} onClick={() => setLinks((items) => items.filter((item) => item.id !== task.id))}>Unlink</button>
            </li>)}</ul>
            {(method === "tasks" || method === "both") && <p>Select at least one required task.</p>}
          </fieldset>
        </>}
        {series.error && <p role="alert">Could not load the schedule. <button type="button" className="secondary-button" onClick={account.reload}>Retry</button></p>}
        {error && <p role="alert">{error}</p>}
        <div className="control-actions"><button type="button" className="secondary-button" disabled={busy} onClick={() => dialog.current.close()}>Close</button>
          <button className="primary-link" disabled={busy || (action === "series" && !series.data)}>{busy ? "Saving..." : "Save plan"}</button></div>
      </form>
    </dialog>
    {newTask && <TaskEditor task={null} onClose={() => setNewTask(false)} onSaved={addTask} />}
  </>;
}

function PlanCard({ item, onEdit }) {
  const study = useStudySession();
  const live = study.snapshot.phase === "FOCUS_ACTIVE" && study.snapshot.record?.study_plan_occurrence_id === item.id;
  const account = useAccountStudy();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const mutate = async (action, series = false) => {
    if (action === "cancel" && !window.confirm(series ? "Cancel future occurrences in this series?" : "Cancel this occurrence?")) return;
    setBusy(true);
    setError("");
    try {
      let expected = item.revision;
      const root = series ? `/api/planner/plans/${item.plan_id}` : `/api/planner/occurrences/${item.id}`;
      if (series) expected = (await account.request({ url: root })).data.revision;
      await account.request({ url: `${root}/${action}`, method: "post", data: { expected_revision: expected } });
      account.reload();
    } catch (error) { setError(taskError(error, "Could not update this occurrence.")); }
    finally { setBusy(false); }
  };
  const closed = ["missed", "partial", "completed", "cancelled"].includes(item.status);
  const editable = !closed && item.recorded_seconds === 0;
  const unfinished = !["completed", "cancelled"].includes(item.status);
  const required = item.tasks.filter((task) => task.required);
  return <article className="content-card planner-card">
    <div className="section-heading"><h3>{item.title}</h3><span className="session-state">{planStatus(live && item.status === "scheduled" ? "in-progress" : item.status)}</span></div>
    <p><ScheduleTime item={item} />{item.subject_name && <> · {item.subject_name}</>}</p>
    {item.overlap && <p className="planner-warning">Overlaps another scheduled plan.</p>}
    {item.dst_adjusted && <p className="planner-warning">Time was adjusted for a daylight-saving change.</p>}
    {item.replacement_of && <p>Replacement occurrence</p>}
    {item.replacement_id && <p>A replacement is saved. This occurrence keeps its recorded history.</p>}
    {item.description && <p className="task-description">{item.description}</p>}
    <div className="task-progress-grid">
      <div><strong>Study duration</strong><p>{studyMinutes(item.recorded_seconds)} of {studyMinutes(item.target_seconds)}</p>
        {item.target_seconds > 0 && <progress aria-label="Plan study duration" max={item.target_seconds} value={Math.min(item.target_seconds, item.recorded_seconds)} />}</div>
      <div><strong>Required tasks</strong><p>{required.length ? `${required.filter((task) => task.completed).length} of ${required.length} completed` : "No required tasks"}</p></div>
    </div>
    {item.tasks.length > 0 && <details><summary>Linked tasks ({item.tasks.length})</summary><ul>
      {item.tasks.map((task) => <li key={task.id}>{task.title} · {task.completed ? "Completed" : "Incomplete"}{task.required ? " · Required" : ""}{task.archived ? " · Archived" : ""}</li>)}
    </ul></details>}
    {error && <p role="alert">{error}</p>}
    <div className="control-actions">
      <LaunchPlan item={item} />
      {editable && <button className="secondary-button" onClick={() => onEdit("edit", item)}>Edit occurrence</button>}
      {unfinished && !item.replacement_id && <button className="secondary-button" onClick={() => onEdit(
        ["missed", "partial"].includes(item.status) ? "carry-forward" : "reschedule", item
      )}>{["missed", "partial"].includes(item.status) ? "Carry Forward" : "Reschedule"}</button>}
      {!closed && <button className="secondary-button" disabled={busy} onClick={() => void mutate("cancel")}>Cancel occurrence</button>}
      {item.recurrence !== "once" && <>
        <button className="secondary-button" onClick={() => onEdit("series", item)}>Edit future schedule</button>
        <button className="secondary-button" disabled={busy} onClick={() => void mutate("cancel", true)}>Cancel future schedule</button>
      </>}
      {item.completion_method === "manual" && item.status !== "cancelled" &&
        <button className="secondary-button" disabled={busy} onClick={() => void mutate(item.status === "completed" ? "reopen" : "complete")}>
          {item.status === "completed" ? "Reopen plan" : "Mark Plan Complete"}</button>}
    </div>
  </article>;
}

function Achievement({ data }) {
  const study = useStudySession();
  const today = useTaskDate();
  if (!data) return null;
  return <section className="content-card planner-achievement" aria-label="Daily achievement">
    <h2>Daily achievement</h2><dl className="monitoring-stats">
      <div><dt>Planned study</dt><dd>{studyMinutes(data.planned_seconds)}</dd></div>
      <div><dt>Verified time attributed to plans</dt><dd>{studyMinutes(data.recorded_seconds)}</dd></div>
      <div><dt>Remaining plan duration</dt><dd>{studyMinutes(data.remaining_seconds)}</dd></div>
      <div><dt>Completed plans</dt><dd>{data.completed} of {data.scheduled}</dd></div>
      <div><dt>Completed required tasks</dt><dd>{data.completed_tasks} of {data.required_tasks}</dd></div>
      <div><dt>Overall verified focus and daily goal</dt><dd>{studyMinutes(data.daily_focus_seconds)}{data.daily_goal_minutes ? ` of ${data.daily_goal_minutes} min` : " · No goal"}</dd></div>
      <div><dt>Missed plans</dt><dd>{data.missed}</dd></div>
      <div><dt>Partial plans</dt><dd>{data.partial}</dd></div>
    </dl>
    {data.day === today && <label>Daily focus goal <select value={study.dailyGoalMinutes ?? ""} onChange={(event) => study.setDailyGoal(event.target.value || null)}>
      <option value="">Off</option>{[...new Set([30, 60, 120, 180, study.dailyGoalMinutes].filter(Boolean))].sort((a, b) => a - b)
        .map((value) => <option key={value} value={value}>{value} min</option>)}
    </select></label>}
  </section>;
}

function PlannerReminderSettings() {
  const { preferences, updatePreferences, desktopEnabled, desktopStatus, setDesktopNotifications } = useNotifications();
  return <details className="content-card"><summary>Study plan reminders</summary>
    <p>Upcoming scheduled plans can send a reminder up to 15 minutes before they start. Reminders may be missed while FocusMind is closed or suspended.</p>
    <label><input type="checkbox" checked={preferences.planReminders}
      onChange={(event) => updatePreferences({ planReminders: event.target.checked })} /> Remind me about scheduled plans</label>
    <div className="control-actions"><button type="button" className="secondary-button" onClick={() => void setDesktopNotifications(!desktopEnabled)}>
      {desktopEnabled ? "Turn off desktop notifications" : "Enable desktop notifications"}</button><span role="status">{desktopStatus}</span></div>
  </details>;
}

export default function StudyPlanner() {
  const account = useAccountStudy();
  const today = useTaskDate();
  const [day, setDay] = useState(today);
  const [view, setView] = useState("week");
  const [editor, setEditor] = useState(null);
  const params = calendarRange(day, view);
  const calendar = useTaskQuery("/api/planner/occurrences", params, true);
  const summary = useTaskQuery("/api/planner/summary", { day });
  const days = [];
  for (let date = params.first; date < params.before; date = addCalendarDays(date, 1)) days.push(date);
  const plans = calendar.data?.items ?? [];
  const dayPlans = view === "day" ? plans : plans.filter((plan) => plan.date === day);
  const dayDeadlines = (calendar.data?.deadlines ?? []).filter((task) => task.date === day);
  const edit = (action, item = null) => setEditor({ action, item });
  return <div className="page-stack planner-page">
    <header className="page-heading page-heading-row"><div><p className="eyebrow">FOCUSMIND</p><h1>Study Planner</h1>
      <p>Schedule study time, link tasks, and track daily plans.</p></div>
      {account?.enabled && <button className="primary-link icon-label" onClick={() => edit("new")}><Plus size={17} aria-hidden="true" /> New Plan</button>}</header>
    {!account?.enabled ? <section className="empty-state"><CalendarDays aria-hidden="true" /><h2>Sign in to manage study plans</h2></section> : <>
      <section className="content-card planner-calendar" aria-label="Study calendar">
        <div className="section-heading planner-nav">
          <div className="control-actions">
            <button className="secondary-button" aria-label={`Previous ${view}`} onClick={() => setDay(moveCalendar(day, view, -1))}><ChevronLeft size={17} aria-hidden="true" /></button>
            <button className="secondary-button" onClick={() => setDay(today)}>Today</button>
            <label className="sr-only" htmlFor="planner-date">Go to date</label>
            <input id="planner-date" type="date" value={day} min="1970-01-01" max="9998-12-31" onChange={(event) => { if (event.target.value) setDay(event.target.value); }} />
            <button className="secondary-button" aria-label={`Next ${view}`} onClick={() => setDay(moveCalendar(day, view, 1))}><ChevronRight size={17} aria-hidden="true" /></button>
          </div>
          <h2>{view === "month" ? formatCalendarDate(day, { month: "long", year: "numeric" }) : formatCalendarDate(day)}</h2>
          <div className="control-actions" role="group" aria-label="Calendar view">
            {["day", "week", "month"].map((value) => <button key={value} className={view === value ? "primary-link" : "secondary-button"}
              aria-pressed={view === value} onClick={() => setView(value)}>{value[0].toUpperCase() + value.slice(1)}</button>)}
          </div>
        </div>
        {calendar.loading && <p role="status">Loading study plans...</p>}
        {(calendar.error || summary.error) && <p role="alert">Planner data could not be loaded. <button className="secondary-button" onClick={account.reload}>Retry</button></p>}
        {view !== "day" && <><div className="planner-day-grid planner-week-head" aria-hidden="true">{weekdays.map((name) => <span key={name}>{name}</span>)}</div>
          <div className="planner-day-grid">{days.map((value) => {
            const events = plans.filter((item) => item.date === value);
            const due = (calendar.data?.deadlines ?? []).filter((task) => task.date === value);
            return <button key={value} className="planner-day" aria-pressed={day === value}
              aria-label={`${formatCalendarDate(value)}, ${events.length} plans, ${due.length} deadlines`} onClick={() => setDay(value)}>
              <strong>{Number(value.slice(-2))}</strong>
              {(events.length > 0 || due.length > 0) && <span className="planner-day-count">{events.length ? `${events.length} plan${events.length === 1 ? "" : "s"}` : ""}{events.length && due.length ? " · " : ""}{due.length ? `${due.length} due` : ""}</span>}
              <span className="planner-cell-label">{events[0]?.title ?? due[0]?.title}</span>
            </button>;
          })}</div></>}
      </section>
      <Achievement data={summary.data} />
      <PlannerReminderSettings />
      <section className="page-stack" aria-label="Plans and task deadlines for the selected date">
        <h2>{formatCalendarDate(day)}</h2>
        {dayDeadlines.length > 0 && <article className="content-card"><h3>Task deadlines</h3><ul>
          {dayDeadlines.map((task) => <li key={task.id}><Link to="/tasks">{task.title}</Link>{task.status === "completed" ? " · Completed" : ""}</li>)}</ul></article>}
        {calendar.data && !dayPlans.length && <section className="empty-state"><h3>No study plans for this date</h3><p>Choose New Plan to schedule study or set a flexible daily target.</p></section>}
        {dayPlans.map((item) => <PlanCard key={item.id} item={item} onEdit={edit} />)}
      </section>
      {editor && <PlanEditor {...editor} day={day} onClose={() => setEditor(null)} />}
    </>}
  </div>;
}
