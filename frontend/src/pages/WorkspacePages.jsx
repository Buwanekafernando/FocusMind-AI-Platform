import { useContext } from "react";
import { Link } from "react-router-dom";
import CameraEmotion from "../components/CameraEmotion";
import AuthContext from "../context/AuthContext";
import NotificationPreferences from "../components/NotificationPreferences";
import useStudySession from "../hooks/useStudySession";
import { calculateSessionStatistics } from "../services/sessionController";

const EmptyState = ({ title, children }) => (
    <section className="empty-state">
        <h2>{title}</h2>
        <p>{children}</p>
    </section>
);

const SummaryCard = ({ title, description }) => (
    <article className="summary-placeholder">
        <h2>{title}</h2>
        <p>{description}</p>
        <span className="availability-label">Not available yet</span>
    </article>
);

export const Dashboard = () => {
    const { user } = useContext(AuthContext);
    const study = useStudySession();
    const today = new Date().toLocaleDateString();
    const todayKey = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}-${String(new Date().getDate()).padStart(2, "0")}`;
    const completed = study.history.filter((item) => item.status === "completed").length;
    const format = (seconds) => `${Math.floor((seconds || 0) / 3600)}h ${Math.floor(((seconds || 0) % 3600) / 60)}m`;
    return <div className="page-stack">
        <section className="welcome-panel">
            <p className="eyebrow">STUDY PRODUCTIVITY</p>
            <h1>Welcome{user ? `, ${user}` : " to FocusMind"}</h1>
            <p>Build a study routine that leaves room for focus, breaks, and rest.</p>
            <Link className="primary-link" to="/focus">Open Focus Workspace</Link>
        </section>
        <section className="summary-grid" aria-label="Study overview">
            <article className="summary-placeholder"><h2>Study time today</h2><p>{format(study.dailyGoalProgressSeconds)} recorded in this browser session ({today}).</p><span className="availability-label">Temporary · not persisted</span></article>
            <SummaryCard title="Task progress" description="Task completion summaries are not available yet." />
            <article className="summary-placeholder"><h2>Study sessions</h2><p>{study.history.length} recorded · {completed} completed · {study.history.reduce((sum, item) => sum + item.completed_focus_cycles, 0)} completed focus cycles.</p><Link to="/sessions">View session history</Link></article>
            <SummaryCard title="Drowsiness monitoring" description="Optional experimental eye-closure indicators are available during a consented Focus Workspace session." />
        </section>
        <section className="content-card" aria-label="Daily study goal"><h2>Daily study-time goal</h2><p>{study.dailyGoalMinutes ? `${Math.min(100, study.dailyGoalProgressSeconds / (study.dailyGoalMinutes * 60) * 100).toFixed(0)}% · ${format(study.dailyGoalProgressSeconds)} of ${study.dailyGoalMinutes} minutes` : "No temporary goal set."}</p><label>Goal minutes <select value={study.dailyGoalMinutes ?? ""} onChange={(event) => study.setDailyGoal(event.target.value || null)}><option value="">Off</option>{[30, 60, 120, 180].map((minutes) => <option key={minutes} value={minutes}>{minutes}</option>)}</select></label><span className="sr-only">Local date key {todayKey}</span></section>
        <section className="reminder-panel">
            <h2>A healthy study reminder</h2>
            <p>Taking breaks is a normal part of studying. Consider stepping away from your screen for a moment.</p>
            <Link to="/wellbeing">Visit the Well-being Center</Link>
        </section>
    </div>;
};

export const FocusWorkspace = () => (
    <CameraEmotion />
);

export const TaskManager = () => (
    <div className="page-stack">
        <PageHeading title="Task Manager" description="A future home for academic tasks, subjects, priorities, due dates, and completion." />
        <EmptyState title="No task data yet">Task creation and editing have not been implemented. No sample tasks are shown.</EmptyState>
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
        <EmptyState title="Session analytics are not available yet">No chat-based charts or fabricated statistics are shown. Session-based reporting has not been implemented.</EmptyState>
    </div>
);

export const SessionHistory = () => {
    const study = useStudySession();
    const format = (seconds) => `${Math.floor((seconds || 0) / 60)}m ${Math.floor((seconds || 0) % 60)}s`;
    return <div className="page-stack">
        <PageHeading title="Session History" description="Temporary records from this browser session. Records clear on reload or logout." />
        {study.history.length === 0 ? <EmptyState title="No finished study sessions">Finished sessions will appear here until this page reloads or you sign out.</EmptyState> : <><div className="control-actions"><button className="secondary-button" onClick={study.clearHistory}>Clear history</button></div>{study.history.map((record) => { const stats = calculateSessionStatistics(record); return <details className="content-card" key={record.session_id}><summary>{record.session_title} · {record.status} · {new Date(record.started_at).toLocaleString()}</summary><dl className="monitoring-stats"><div><dt>Subject</dt><dd>{record.subject_label || "Not set"}</dd></div><div><dt>Focus timer time</dt><dd>{format(stats.activeFocusSeconds)}</dd></div>{stats.unverifiedFocusSeconds > 0 && <div><dt>Unverified focus time</dt><dd>{format(stats.unverifiedFocusSeconds)}</dd></div>}<div><dt>Break time</dt><dd>{format(stats.breakSeconds)}</dd></div><div><dt>Paused time</dt><dd>{format(stats.pausedSeconds)}</dd></div><div><dt>Completed focus cycles</dt><dd>{stats.completedFocusCycles}</dd></div><div><dt>Monitoring coverage</dt><dd>{stats.monitoringCoveragePercent === null ? "Not monitored" : `${stats.monitoringCoveragePercent.toFixed(1)}%`}</dd></div><div><dt>Drowsiness events</dt><dd>{stats.drowsinessEventCount === null ? "Not monitored" : stats.drowsinessEventCount}</dd></div><div><dt>End time</dt><dd>{record.ended_at ? new Date(record.ended_at).toLocaleString() : "In progress"}</dd></div></dl></details>; })}</>}
        <p className="privacy-note">Session history and daily goals are held in memory only. They are not saved to MongoDB or browser storage.</p>
    </div>;
};

export const Settings = () => (
    <div className="page-stack">
        <PageHeading title="Settings" description="Manage temporary reminder, monitoring-quality and audio preferences for this application session." />
        <section className="content-card">
            <h2>Account</h2>
            <p>Signed in as the account shown in the top bar.</p>
        </section>
        <NotificationPreferences />
        <p className="privacy-note">Notification preferences are temporary and reset when the application reloads. Persistent preferences are planned for Phase 8.</p>
    </div>
);

const PageHeading = ({ title, description }) => (
    <header className="page-heading">
        <p className="eyebrow">FOCUSMIND</p>
        <h1>{title}</h1>
        <p>{description}</p>
    </header>
);
