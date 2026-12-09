import { ArrowRight, CalendarDays, ChartNoAxesColumnIncreasing, Clock3, Goal, ListTodo, Timer, Trophy } from "lucide-react";
import { createElement, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import CameraEmotion from "../components/CameraEmotion";
import ThemeControl from "../components/ThemeControl";
import { formatTimer } from "../utils/formatTimer";
import NotificationPreferences from "../components/NotificationPreferences";
import { useAccountStudy } from "../context/accountStudyState";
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
    const account = useAccountStudy();
    const persistent = account?.enabled;
    const history = persistent ? study.overview?.recent ?? [] : study.history;
    const completed = persistent ? study.overview?.completed : history.filter((item) => item.status === "completed").length;
    const goal = study.dailyGoalMinutes;
    const progress = goal ? Math.min(100, Math.round(study.dailyGoalProgressSeconds / (goal * 60) * 100)) : 0;
    const minutes = Math.floor(study.dailyGoalProgressSeconds / 60);
    const cycles = persistent ? study.overview?.cycles : history.reduce((sum, item) => sum + item.completed_focus_cycles, 0);
    const weekly = study.weeklyGoalMinutes;
    return <div className="page-stack dashboard">
        <section className="welcome-panel">
            <div><p className="eyebrow">Study workspace</p><h1>Welcome to FocusMind</h1>
            <p>Make time for focused study, shorter breaks, and a routine you can keep.</p>
            <Link className="primary-link icon-label" to="/focus"><Timer size={18} /> Start Focus Session <ArrowRight size={16} /></Link></div>
            <div className="hero-timer" aria-hidden="true"><Timer size={104} strokeWidth={1} /></div>
        </section>
        <section className="dashboard-kpis" aria-label="Study overview">
            <article className="content-card metric-card"><span className="metric-icon"><Clock3 size={19} /></span><h2>Study time today</h2><strong>{persistent && !study.overview ? "?" : `${Math.floor(minutes / 60)}h ${minutes % 60}m`}</strong><p>Verified timer activity</p></article>
            <article className="content-card metric-card"><span className="metric-icon"><Trophy size={19} /></span><h2>Completed sessions</h2><strong>{completed ?? "?"}</strong><p>{cycles == null ? "Saved totals unavailable" : `${cycles} completed focus ${cycles === 1 ? "cycle" : "cycles"}`}</p></article>
            <article className="content-card metric-card"><span className="metric-icon"><Goal size={19} /></span><h2>Daily goal</h2><strong>{goal ? `${progress}%` : "Off"}</strong>
            {goal && <progress value={progress} max="100" aria-label="Daily goal progress" />}
            <label>Daily goal <select value={goal ?? ""} onChange={(event) => study.setDailyGoal(event.target.value || null)}><option value="">Off</option>{[30, 60, 120, 180].map((value) => <option key={value} value={value}>{value} min</option>)}</select></label></article>
        </section>
        {persistent && <section className="content-card">
          <label>Weekly goal <select value={weekly ?? ""} onChange={(event) => study.setWeeklyGoal(event.target.value || null)}>
            <option value="">Off</option>{[120, 240, 360, 600, 900].map((value) => <option key={value} value={value}>{value} min</option>)}
          </select></label>
          {weekly && study.overview && <p>{Math.floor(study.weeklyProgressSeconds / 60)} of {weekly} minutes this week</p>}
          {study.overviewError && <p role="status">Saved study totals are unavailable. <button className="secondary-button" onClick={account.reload}>Retry</button></p>}
        </section>}
        <div className="dashboard-lower">
          <section className="content-card recent-activity"><div className="section-heading"><h2>Recent activity</h2><Link className="text-link" to="/sessions">View history <ArrowRight size={15} /></Link></div>
          {history.length ? <ul>{history.slice(0, 4).map((item) => <li key={item.session_id}><span><strong>{item.session_title}</strong><small>{new Date(item.started_at).toLocaleDateString()} ? {item.subject_label || "No subject"}</small></span><span>{formatTimer(calculateSessionStatistics(item).activeFocusSeconds * 1000)} ? {item.status}</span></li>)}</ul>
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
        <EmptyState title="Session analytics are not available yet" icon={ChartNoAxesColumnIncreasing}>Reporting is planned for Phase 10.</EmptyState>
    </div>
);

export const SessionHistory = () => {
    const study = useStudySession();
    const account = useAccountStudy();
    const { enabled, request, revision, reload } = account ?? {};
    const clearDialog = useRef(null);
    const [selection, setSelection] = useState(null);
    const [filters, setFilters] = useState({ subject: "", status: "", date: "", page: 1 });
    const [result, setResult] = useState(null);
    const [deleteError, setDeleteError] = useState("");
    const [deleting, setDeleting] = useState(false);
    const changeFilter = (name, value) => setFilters((current) => ({ ...current, [name]: value, page: name === "page" ? value : 1 }));
    const queryKey = JSON.stringify([filters, revision]);
    const { subject, status, date, page } = filters;
    useEffect(() => {
      if (!enabled) return undefined;
      const controller = new AbortController();
      const start = date ? new Date(`${date}T00:00:00`) : null;
      const end = start ? new Date(start) : null;
      end?.setDate(end.getDate() + 1);
      const params = { subject: subject || undefined, status: status || undefined, page,
        from_ms: start?.getTime(), before_ms: end?.getTime() };
      request({ url: "/api/study/sessions", params, signal: controller.signal }).then(({ data }) => {
        if (!controller.signal.aborted) setResult({ ...data, key: queryKey });
      }).catch(() => { if (!controller.signal.aborted) setResult({ key: queryKey, error: true }); });
      return () => controller.abort();
    }, [enabled, request, queryKey, subject, status, date, page]);

    const confirmDelete = async () => {
      if (!selection || deleting) return;
      setDeleting(true);
      setDeleteError("");
      try {
        await request({ url: `/api/study/sessions/${selection.session_id}`, method: "delete" });
        if (page > 1 && result?.items?.length === 1) changeFilter("page", page - 1);
        reload();
        clearDialog.current?.close();
      } catch {
        setDeleteError("Could not delete this session. Try again.");
      } finally {
        setDeleting(false);
      }
    };
    const format = (seconds) => formatTimer(seconds * 1000);
    const ready = !enabled || result?.key === queryKey;
    const items = enabled ? ready ? result?.items ?? [] : [] : study.history.filter((item) =>
      (!status || item.status === status) && (!subject || (item.subject_label ?? "").toLowerCase().includes(subject.toLowerCase()))
      && (!date || new Date(item.started_at).toLocaleDateString("sv-SE") === date));
    return <div className="page-stack">
        <PageHeading title="Session History" description="Review and manage your finished study sessions." />
        <section className="content-card">
          <div className="history-filters"><label>Subject <input value={subject} maxLength={80} onChange={(event) => changeFilter("subject", event.target.value)} placeholder="Filter by subject" /></label>
            <label>Status <select value={status} onChange={(event) => changeFilter("status", event.target.value)}><option value="">All</option>{["completed", "ended-early", "cancelled"].map((value) => <option key={value}>{value}</option>)}</select></label>
            <label>Date <input type="date" value={date} onChange={(event) => changeFilter("date", event.target.value)} /></label></div>
          {!ready && <p role="status">Loading sessions?</p>}
          {ready && result?.error && <p role="status">Could not load sessions. <button className="secondary-button" onClick={reload}>Retry</button></p>}
          {ready && !result?.error && <div className="history-table-scroll"><table className="history-table"><thead><tr><th>Session</th><th>Date</th><th>Duration</th><th>Status</th><th>Subject</th>{enabled && <th>Actions</th>}</tr></thead><tbody>
          {items.map((record) => { const stats = calculateSessionStatistics(record);
            const live = study.history.find((item) => item.session_id === record.session_id);
            const monitoring = live?.camera_enabled ? calculateSessionStatistics(live) : null;
            return <tr key={record.session_id}><td><details><summary>{record.session_title}</summary><div className="history-detail"><p>Break {format(stats.breakSeconds)} ? Paused {format(stats.pausedSeconds)}</p><p>Unverified focus {format(stats.unverifiedFocusSeconds)} ? Cycles {stats.completedFocusCycles}</p>{monitoring && <>
              <p>Camera observation coverage {monitoring.monitoringCoveragePercent == null ? "?" : `${monitoring.monitoringCoveragePercent.toFixed(1)}%`} ? Valid eye-monitoring coverage {monitoring.eyeMonitoringCoveragePercent == null ? "?" : `${monitoring.eyeMonitoringCoveragePercent.toFixed(1)}%`}</p>
              <p>Eligible focus {format(monitoring.monitoringEligibleSeconds)} ? Camera observations {format(monitoring.validMonitoringSeconds)} ? Valid eye monitoring {format(monitoring.validEyeMonitoringSeconds)}</p>
              <p>Face present {format(monitoring.facePresentSeconds)} ? Monitoring interruptions {format(monitoring.monitoringInterruptedSeconds)} ? Eye-closure events {monitoring.drowsinessEventCount}</p>
            </>}</div></details></td><td>{new Date(record.started_at).toLocaleDateString()}</td><td>{format(stats.activeFocusSeconds)}</td><td><span className="session-state">{record.status}</span></td><td>{record.subject_label || "?"}</td>
            {enabled && <td><button className="secondary-button" aria-label={`Delete ${record.session_title}`} onClick={() => { setSelection(record); setDeleteError(""); clearDialog.current.showModal(); }}>Delete</button></td>}</tr>; })}
          {!items.length && <tr><td colSpan={enabled ? 6 : 5}>No sessions match these filters.</td></tr>}
          </tbody></table></div>}
          {enabled && ready && !result?.error && <div className="control-actions" aria-label="Session history pagination">
            <button className="secondary-button" disabled={page === 1} onClick={() => changeFilter("page", page - 1)}>Previous</button>
            <span>Page {page}</span><button className="secondary-button" disabled={!result?.has_more} onClick={() => changeFilter("page", page + 1)}>Next</button>
          </div>}
        </section>
        <dialog className="workspace-dialog" ref={clearDialog} aria-labelledby="delete-session-title"><h2 id="delete-session-title">Delete session?</h2>
          <p>{selection?.session_title} will be removed from your saved history and study totals.</p>
          {deleteError && <p role="alert">{deleteError}</p>}
          <div className="control-actions"><button className="secondary-button" disabled={deleting} onClick={() => clearDialog.current.close()}>Keep session</button>
          <button className="primary-link" disabled={deleting} onClick={() => void confirmDelete()}>{deleting ? "Deleting?" : "Delete session"}</button></div>
        </dialog>
    </div>;
};

function HistoryPrivacy() {
    const account = useAccountStudy();
    const [busy, setBusy] = useState(false);
    const change = async (category, granted) => {
      setBusy(true);
      try { await account.changeHistory(category, granted); }
      finally { setBusy(false); }
    };
    return <section className="content-card"><h2>Privacy</h2>
      <p>Camera processing stays in your browser. FocusMind saves timer activity and account preferences. Monitoring summaries and voluntary check-ins stay in memory in this release.</p>
      {account?.enabled && account.consents && <>
        <p>Choose separate permissions for future history collection. You can revoke either permission or delete its history here.</p>
        {[["monitoring", "Derived monitoring history"], ["wellbeing", "Voluntary well-being history"]].map(([key, label]) =>
          <div key={key}><label><input type="checkbox" disabled={busy} checked={account.consents[key]} onChange={(event) => void change(key, event.target.checked)} /> Allow {label.toLowerCase()}</label>
          <button className="secondary-button" disabled={busy} onClick={() => { if (window.confirm(`Delete ${label.toLowerCase()} and revoke permission?`)) void change(key); }}>Delete {label.toLowerCase()}</button></div>)}
      </>}
    </section>;
}

export const Settings = () => (
    <div className="page-stack">
        <PageHeading title="Settings" description="Manage your workspace, reminders, and audio." />
        <div className="summary-grid"><section className="content-card"><h2>Appearance</h2><ThemeControl /></section>
        <section className="content-card"><h2>Account</h2><p>Use the account menu to sign out. Profile editing is planned.</p></section>
        <section className="content-card"><h2>Focus and camera</h2><p>Choose presets, set up calibration, and grant camera permission for a study session.</p><Link className="text-link" to="/focus">Open Focus Workspace</Link></section>
        <HistoryPrivacy /></div>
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
