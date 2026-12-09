import { ArrowRight, CalendarDays, ChartNoAxesColumnIncreasing, Clock3, Goal, ListTodo, Timer, Trophy } from "lucide-react";
import { createElement, useRef, useState } from "react";
import { Link } from "react-router-dom";
import CameraEmotion from "../components/CameraEmotion";
import ThemeControl from "../components/ThemeControl";
import { formatTimer } from "../utils/formatTimer";
import NotificationPreferences from "../components/NotificationPreferences";
import useStudySession from "../hooks/useStudySession";
import { calculateSessionStatistics } from "../services/sessionController";

const EmptyState = ({ title, children, icon = CalendarDays }) => (
    <section className="empty-state">
        <span className="metric-icon">{createElement(icon, { size: 21, "aria-hidden": true })}</span>
        <h2>{title}</h2>
        <p>{children}</p>
    </section>
);

export const Dashboard = () => {
    const study = useStudySession();
    const completed = study.history.filter((item) => item.status === "completed").length;
    const goal = study.dailyGoalMinutes;
    const progress = goal ? Math.min(100, Math.round(study.dailyGoalProgressSeconds / (goal * 60) * 100)) : 0;
    const minutes = Math.floor(study.dailyGoalProgressSeconds / 60);
    const cycles = study.history.reduce((sum, item) => sum + item.completed_focus_cycles, 0);
    return <div className="page-stack dashboard">
        <section className="welcome-panel">
            <div><p className="eyebrow">Study workspace</p><h1>Welcome to FocusMind</h1>
            <p>Make time for focused study, shorter breaks, and a routine you can keep.</p>
            <Link className="primary-link icon-label" to="/focus"><Timer size={18} /> Start Focus Session <ArrowRight size={16} /></Link></div>
            <div className="hero-timer" aria-hidden="true"><Timer size={104} strokeWidth={1} /></div>
        </section>
        <section className="dashboard-kpis" aria-label="Study overview">
            <article className="content-card metric-card"><span className="metric-icon"><Clock3 size={19} /></span><h2>Study time today</h2><strong>{Math.floor(minutes / 60)}h {minutes % 60}m</strong><p>Recorded in this browser session</p></article>
            <article className="content-card metric-card"><span className="metric-icon"><Trophy size={19} /></span><h2>Completed sessions</h2><strong>{completed}</strong><p>{cycles} completed focus {cycles === 1 ? "cycle" : "cycles"}</p></article>
            <article className="content-card metric-card"><span className="metric-icon"><Goal size={19} /></span><h2>Daily goal</h2><strong>{goal ? `${progress}%` : "Off"}</strong>
            {goal && <progress value={progress} max="100" aria-label="Daily goal progress" />}
            <label>Daily goal <select value={goal ?? ""} onChange={(event) => study.setDailyGoal(event.target.value || null)}><option value="">Off</option>{[30, 60, 120, 180].map((value) => <option key={value} value={value}>{value} min</option>)}</select></label></article>
        </section>
        <div className="dashboard-lower">
          <section className="content-card recent-activity"><div className="section-heading"><h2>Recent activity</h2><Link className="text-link" to="/sessions">View history <ArrowRight size={15} /></Link></div>
          {study.history.length ? <ul>{study.history.slice(0, 4).map((item) => <li key={item.session_id}><span><strong>{item.session_title}</strong><small>{new Date(item.started_at).toLocaleDateString()} ? {item.subject_label || "No subject"}</small></span><span>{formatTimer(calculateSessionStatistics(item).activeFocusSeconds * 1000)} ? {item.status}</span></li>)}</ul>
          : <div className="inline-empty"><CalendarDays size={25} aria-hidden="true" /><p>Finished focus sessions will appear here.</p></div>}</section>
          <aside className="content-card dashboard-planned"><h2>Plan your study</h2><p><ListTodo size={17} /> Task management is planned</p><p><ChartNoAxesColumnIncreasing size={17} /> Reporting is planned</p><Link className="text-link" to="/wellbeing">Well-being Center <ArrowRight size={15} /></Link></aside>
        </div>
    </div>;
};

export const FocusWorkspace = () => (
    <CameraEmotion />
);

export const TaskManager = () => (
    <div className="page-stack">
        <PageHeading title="Task Manager" description="A future home for academic tasks, subjects, priorities, due dates, and completion." />
        <EmptyState title="No task data yet" icon={ListTodo}>Task creation and editing have not been implemented. No sample tasks are shown.</EmptyState>
    </div>
);

export const StudyPlanner = () => (
    <div className="page-stack">
        <PageHeading title="Study Planner" description="Plan daily and weekly study schedules around your academic deadlines." />
        <EmptyState title="Your planner is not set up yet">Scheduling and deadline management are planned for a later phase.</EmptyState>
    </div>
);

export const StudyAnalytics = () => (
    <div className="page-stack">
        <PageHeading title="Study Analytics" description="Future reports will summarize study sessions, expression observations, drowsiness trends, and task progress." />
        <EmptyState title="Session analytics are not available yet" icon={ChartNoAxesColumnIncreasing}>Session reports will be available once study activity can be saved and retrieved.</EmptyState>
    </div>
);

export const SessionHistory = () => {
    const study = useStudySession();
    const clearDialog = useRef(null);
    const [filter, setFilter] = useState("");
    const [status, setStatus] = useState("");
    const [date, setDate] = useState("");
    const format = (seconds) => formatTimer(seconds * 1000);
    const items = study.history.filter((item) => (!status || item.status === status)
      && (!filter || (item.subject_label ?? "").toLowerCase().includes(filter.toLowerCase()))
      && (!date || new Date(item.started_at).toLocaleDateString("sv-SE") === date));
    return <div className="page-stack">
        <PageHeading title="Session History" description="Review finished study sessions from this browser session." />
        {study.history.length === 0 ? <EmptyState title="No finished study sessions">Your sessions will appear here when you end a session. <Link className="text-link" to="/focus">Start a focus session</Link></EmptyState> :
        <section className="content-card">
          <div className="history-filters"><label>Subject <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Filter by subject" /></label><label>Status <select value={status} onChange={(event) => setStatus(event.target.value)}><option value="">All</option>{[...new Set(study.history.map((item) => item.status))].map((item) => <option key={item}>{item}</option>)}</select></label><label>Date <input type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label><button className="secondary-button" onClick={() => clearDialog.current.showModal()}>Clear history</button></div>
          <div className="history-table-scroll"><table className="history-table"><thead><tr><th>Session</th><th>Date</th><th>Duration</th><th>Status</th><th>Subject</th></tr></thead><tbody>
          {items.map((record) => { const stats = calculateSessionStatistics(record); return <tr key={record.session_id}><td><details><summary>{record.session_title}</summary><div className="history-detail"><p>Break {format(stats.breakSeconds)} ? Paused {format(stats.pausedSeconds)}</p><p>Unverified focus {format(stats.unverifiedFocusSeconds)} ? Cycles {stats.completedFocusCycles}</p>{record.camera_enabled && <>
            <p>Camera observation coverage {stats.monitoringCoveragePercent == null ? "Unavailable" : `${stats.monitoringCoveragePercent.toFixed(1)}%`} ? Valid eye-monitoring coverage {stats.eyeMonitoringCoveragePercent == null ? "Unavailable" : `${stats.eyeMonitoringCoveragePercent.toFixed(1)}%`}</p>
            <p>Eligible focus {format(stats.monitoringEligibleSeconds)} ? Camera observations {format(stats.validMonitoringSeconds)} ? Valid eye monitoring {format(stats.validEyeMonitoringSeconds)}</p>
            <p>Face present {format(stats.facePresentSeconds)} ? Monitoring interruptions {format(stats.monitoringInterruptedSeconds)} ? Eye-closure events {stats.drowsinessEventCount}</p>
          </>}</div></details></td><td>{new Date(record.started_at).toLocaleDateString()}</td><td>{format(stats.activeFocusSeconds)}</td><td><span className="session-state">{record.status}</span></td><td>{record.subject_label || "?"}</td></tr>; })}
          {!items.length && <tr><td colSpan="5">No sessions match these filters.</td></tr>}
          </tbody></table></div>
        </section>}
        <dialog className="workspace-dialog" ref={clearDialog} aria-labelledby="clear-history-title"><h2 id="clear-history-title">Clear session history?</h2><p>Remove finished sessions from this browser session.</p><div className="control-actions"><button className="secondary-button" onClick={() => clearDialog.current.close()}>Keep history</button><button className="primary-link" onClick={() => { clearDialog.current.close(); study.clearHistory(); }}>Clear history</button></div></dialog>
        <p className="privacy-note">Session history clears on reload or sign-out.</p>
    </div>;
};

export const Settings = () => (
    <div className="page-stack">
        <PageHeading title="Settings" description="Manage your workspace, reminders, and audio." />
        <div className="summary-grid"><section className="content-card"><h2>Appearance</h2><ThemeControl /></section>
        <section className="content-card"><h2>Account</h2><p>Use the account menu to sign out. Profile editing is planned.</p></section>
        <section className="content-card"><h2>Focus and camera</h2><p>Choose presets, set up calibration, and grant camera permission for a study session.</p><Link className="text-link" to="/focus">Open Focus Workspace</Link></section>
        <section className="content-card"><h2>Privacy</h2><p>Facial processing stays in this browser. Session history and reminder preferences are temporary.</p></section></div>
        <NotificationPreferences />
    </div>
);

const PageHeading = ({ title, description }) => (
    <header className="page-heading">
        <p className="eyebrow">FOCUSMIND</p>
        <h1>{title}</h1>
        <p>{description}</p>
    </header>
);
