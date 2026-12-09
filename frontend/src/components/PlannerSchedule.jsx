import { Play } from "lucide-react";
import { Link } from "react-router-dom";
import { useAccountStudy } from "../context/accountStudyState";
import { useTaskDate, useTaskQuery } from "../hooks/useTaskQuery";
import { formatCalendarDate, planStatus, studyMinutes } from "../utils/plannerCalendar";

export function ScheduleTime({ item }) {
  if (item.dst_adjusted && item.kind === "scheduled") {
    const clock = new Intl.DateTimeFormat(undefined, { timeZone: item.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    return <span>{clock.format(item.start_ms)} - {clock.format(item.end_ms)} {item.timezone} (DST adjusted)</span>;
  }
  return item.kind === "flexible" ? <span>Flexible · due end of day · {item.timezone}</span>
    : <span>{item.start_time}–{item.end_time}{item.end_time < item.start_time ? " next day" : ""} · {item.timezone}</span>;
}

export function LaunchPlan({ item }) {
  return ["scheduled", "in-progress"].includes(item.status) &&
    <Link className="secondary-button icon-label" to={`/focus?plan=${item.id}`}>
      <Play size={15} aria-hidden="true" />{item.can_start ? "Start Focus Session" : "Prepare Focus Session"}
    </Link>;
}

export default function DashboardPlanner() {
  const today = useTaskDate();
  const account = useAccountStudy();
  const { data, error, loading } = useTaskQuery("/api/planner/summary", { day: today });
  if (!account?.enabled) return null;
  return <section className="content-card dashboard-schedule">
    <div className="section-heading"><h2>Today's study schedule</h2><Link className="text-link" to="/planner">Open Planner</Link></div>
    {loading && <p role="status">Loading schedule...</p>}
    {error && <p role="alert">Schedule unavailable. <button className="secondary-button" onClick={account.reload}>Retry</button></p>}
    {data?.day && <>
      <p>{studyMinutes(data.recorded_seconds)} verified for today's plans · {studyMinutes(data.planned_seconds)} planned · {data.completed} of {data.scheduled} plans completed</p>
      {data.today.length ? <ul className="task-session-list">{data.today.slice(0, 5).map((item) =>
        <li key={item.id}><span><strong>{item.title}</strong><br /><ScheduleTime item={item} /> · {planStatus(item.status)}</span><LaunchPlan item={item} /></li>)}</ul>
        : <p>No study plans today.</p>}
      <h3>Upcoming plans and deadlines</h3>
      {data.upcoming.length || data.deadlines.length ? <ul className="task-session-list">
        {data.upcoming.slice(0, 4).map((item) => <li key={item.id}><span>{item.title} · {formatCalendarDate(item.date)}</span><LaunchPlan item={item} /></li>)}
        {data.deadlines.slice(0, 4).map((task) => <li key={task.id}><Link to="/tasks">{task.title}</Link><span>Task due {formatCalendarDate(task.date)}</span></li>)}
      </ul> : <p>No upcoming plans or deadlines.</p>}
    </>}
  </section>;
}
