import { Link } from "react-router-dom";
import { ListTodo, Plus } from "lucide-react";
import { useState } from "react";
import { useAccountStudy } from "../context/accountStudyState";
import { taskError, useTaskDate, useTaskLabels, useTaskQuery } from "../hooks/useTaskQuery";
import TaskCard, { TaskFocusLink } from "../components/TaskCard";
import TaskEditor from "../components/TaskEditor";

const initial = { view: "all", q: "", priority: "", status: "", subject_id: "", category_id: "", due_date: "", overdue: false, sort: "recent", page: 1 };

function TaxonomyEditor({ type, label, result }) {
  const account = useAccountStudy();
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mutate = async (method, id, data) => {
    setBusy(true);
    setError("");
    try {
      await account.request({ url: `/api/${type}${id ? `/${id}` : ""}`, method, data });
      setEditing(null);
      account.reload();
      return true;
    } catch (error) {
      setError(taskError(error, "Could not update the label."));
      return false;
    } finally { setBusy(false); }
  };
  return <div>
    <form className="task-inline-form" key={editing?.id ?? "new"} onSubmit={async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const name = new FormData(form).get("name").trim();
      if (name && await mutate(editing ? "patch" : "post", editing?.id, { name })) form.reset();
    }}><label>{editing ? `Rename ${label}` : `New ${label}`} <input name="name" maxLength={80} required defaultValue={editing?.name ?? ""} /></label>
      <button className="secondary-button" disabled={busy}>{editing ? "Save name" : `Add ${label}`}</button>
      {editing && <button type="button" className="secondary-button" onClick={() => setEditing(null)}>Cancel rename</button>}
    </form>
    {error && <p role="alert">{error}</p>}
    {result.error && <p role="alert">Labels could not be loaded. <button className="secondary-button" onClick={account.reload}>Retry</button></p>}
    <ul className="task-subtasks">{result.data?.items.map((item) => <li key={item.id}><span>{item.name}</span>
      <div className="control-actions"><button className="secondary-button" disabled={busy} onClick={() => setEditing(item)}>Rename</button>
        <button className="secondary-button" disabled={busy} onClick={() => {
          if (window.confirm(`Archive "${item.name}"?`)) void mutate("delete", item.id);
        }}>Archive</button></div></li>)}</ul>
  </div>;
}

export default function TaskManager() {
  const account = useAccountStudy();
  const today = useTaskDate();
  const [filter, setFilter] = useState(initial);
  const [editing, setEditing] = useState(undefined);
  const params = { ...Object.fromEntries(Object.entries(filter).filter(([, value]) => value !== "")), today };
  const list = useTaskQuery("/api/tasks", params);
  const summary = useTaskQuery("/api/tasks/summary", { today });
  const subjects = useTaskLabels("subjects");
  const categories = useTaskLabels("categories");
  const change = (key, value) => setFilter((current) => ({ ...current, [key]: value, page: key === "page" ? value : 1 }));
  return <div className="page-stack">
    <header className="page-heading page-heading-row"><div><p className="eyebrow">FOCUSMIND</p><h1>Task Manager</h1>
      <p>Organize your work and record study time against it.</p></div>
      {account?.enabled && <button type="button" className="primary-link icon-label" onClick={() => setEditing(null)}><Plus size={17} aria-hidden="true" /> New Task</button>}</header>
    {!account?.enabled ? <section className="empty-state"><ListTodo aria-hidden="true" /><h2>Sign in to manage tasks</h2><p>Sign out and back in if you signed in before saved study data was enabled.</p></section> : <>
      <section className="summary-grid task-summary" aria-label="Task totals">
        {[["total", "Total"], ["pending", "Pending"], ["completed", "Completed"], ["overdue", "Overdue"]].map(([key, label]) =>
          <article className="content-card metric-card" key={key}><h2>{label}</h2><strong>{summary.data?.[key] ?? "—"}</strong></article>)}
        {summary.error && <p role="alert">Task totals could not be loaded. <button className="secondary-button" onClick={account.reload}>Retry</button></p>}
      </section>
      <section className="content-card task-toolbar" aria-label="Task filters">
        <div className="control-actions" role="group" aria-label="Task views">
          {["all", "today", "upcoming", "completed"].map((view) => <button className={filter.view === view ? "primary-link" : "secondary-button"}
            type="button" key={view} aria-pressed={filter.view === view} onClick={() => change("view", view)}>{view[0].toUpperCase() + view.slice(1)}</button>)}
        </div>
        <div className="task-field-grid">
          <label>Search tasks <input value={filter.q} maxLength={120} onChange={(event) => change("q", event.target.value)} /></label>
          <label>Priority <select value={filter.priority} onChange={(event) => change("priority", event.target.value)}>
            <option value="">Any</option><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option>
          </select></label>
          <label>Status <select value={filter.status} onChange={(event) => change("status", event.target.value)}>
            <option value="">Any</option><option value="pending">Pending</option><option value="in-progress">In progress</option><option value="completed">Completed</option>
          </select></label>
          {[["subject_id", "Subject", subjects], ["category_id", "Category", categories]].map(([key, label, options]) =>
            <label key={key}>{label} <select value={filter[key]} onChange={(event) => change(key, event.target.value)}>
              <option value="">Any</option>{options.data?.items.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select></label>)}
          <label>Due date <input type="date" value={filter.due_date} onChange={(event) => change("due_date", event.target.value)} /></label>
          <label className="task-check-filter"><input type="checkbox" checked={filter.overdue} onChange={(event) => change("overdue", event.target.checked)} /> Overdue only</label>
          <label>Sort tasks <select value={filter.sort} onChange={(event) => change("sort", event.target.value)}>
            <option value="recent">Recently updated</option><option value="due">Due date</option><option value="title">Title</option><option value="priority">Priority</option>
          </select></label>
        </div>
      </section>
      {list.loading && <p role="status">Loading tasks…</p>}
      {list.error && <p role="alert">Could not load tasks. <button className="secondary-button" onClick={account.reload}>Retry</button></p>}
      {list.data && !list.data.items.length && <section className="empty-state"><h2>{summary.data?.total ? "No tasks match these filters" : "No tasks yet"}</h2>
        <p>{summary.data?.total ? "Try another view or clear your filters." : "Create a task using just a title."}</p></section>}
      {list.data?.items.map((task) => <TaskCard task={task} key={task.id} onEdit={() => setEditing(task)}
        onDeleted={() => { if (filter.page > 1 && list.data.items.length === 1) change("page", filter.page - 1); }} />)}
      {list.data && (filter.page > 1 || list.data.has_more) && <div className="control-actions" aria-label="Task pagination">
        <button className="secondary-button" disabled={filter.page === 1} onClick={() => change("page", filter.page - 1)}>Previous</button>
        <span>Page {filter.page}</span><button className="secondary-button" disabled={!list.data.has_more} onClick={() => change("page", filter.page + 1)}>Next</button>
      </div>}
      <details className="content-card"><summary>Manage subjects and categories</summary>
        <TaxonomyEditor type="subjects" label="subject" result={subjects} />
        <TaxonomyEditor type="categories" label="category" result={categories} />
      </details>
      {editing !== undefined && <TaskEditor task={editing} onClose={() => setEditing(undefined)} />}
    </>}
  </div>;
}

export function DashboardTasks() {
  const account = useAccountStudy();
  const today = useTaskDate();
  const { data, loading, error } = useTaskQuery("/api/tasks/summary", { today });
  const [creating, setCreating] = useState(false);
  return <aside className="content-card dashboard-planned">
    <div className="section-heading"><h2>Task progress</h2>{account?.enabled && <button className="secondary-button icon-label" onClick={() => setCreating(true)}>
      <Plus size={16} aria-hidden="true" /> New Task</button>}</div>
    {loading && <p role="status">Loading task progress…</p>}
    {error && <p role="alert">Task progress is unavailable. <button className="secondary-button" onClick={account.reload}>Retry</button></p>}
    {!account?.enabled && <p>Sign in again to see saved task progress.</p>}
    {data && <><div className="task-meta"><span>{data.due_today} due today</span><span>{data.pending} pending</span><span>{data.in_progress} in progress</span><span>{data.completed} completed</span></div>
      {data.total > 0 && <progress aria-label="Task completion progress" max={data.total} value={data.completed} />}
      <h3>Upcoming deadlines</h3>
      {data.upcoming.length ? <ul className="task-session-list">{data.upcoming.map((task) => <li key={task.id}>
        <span><strong>{task.title}</strong><br /><time dateTime={task.due_date}>{task.due_date}</time></span><TaskFocusLink task={task} />
      </li>)}</ul> : <><p>No upcoming deadlines.</p>
        {data.quick_start && <div className="task-inline-form"><strong>{data.quick_start.title}</strong><TaskFocusLink task={data.quick_start} /></div>}</>}
    </>}
    {account?.enabled && <Link className="text-link" to="/tasks">View all tasks</Link>}
    {creating && <TaskEditor task={null} onClose={() => setCreating(false)} />}
  </aside>;
}
