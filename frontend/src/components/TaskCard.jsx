import { Play, Pencil, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { Link } from "react-router-dom";
import { useAccountStudy } from "../context/accountStudyState";
import { taskError, useTaskQuery } from "../hooks/useTaskQuery";
import { formatTimer } from "../utils/formatTimer";

export function TaskFocusLink({ task }) {
  return task.status !== "completed" && <Link className="secondary-button icon-label" to={`/focus?task=${task.id}`}>
    <Play size={15} aria-hidden="true" />{task.linked_session_count > 0 ? "Continue Studying" : "Start Focus Session"}
  </Link>;
}

function LinkedSessions({ taskId }) {
  const [page, setPage] = useState(1);
  const result = useTaskQuery("/api/study/sessions", { task_id: taskId, page, limit: 5 });
  const { reload } = useAccountStudy();
  if (result.loading) return <p role="status">Loading linked sessions…</p>;
  if (result.error) return <p role="alert">Linked sessions could not be loaded. <button className="secondary-button" onClick={reload}>Retry</button></p>;
  if (!result.data?.items.length) return <p>No saved sessions on this page.</p>;
  return <><ul className="task-session-list">{result.data.items.map((session) => <li key={session.session_id}>
    <span>{new Date(session.started_at).toLocaleDateString()} · {session.status}</span>
    <span>{formatTimer(Math.max(0, session.active_focus_seconds - session.unverified_focus_seconds) * 1000)} verified</span>
  </li>)}</ul><div className="control-actions">
    <button className="secondary-button" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous sessions</button>
    <button className="secondary-button" disabled={!result.data.has_more} onClick={() => setPage(page + 1)}>More sessions</button>
  </div></>;
}

export default function TaskCard({ task, onEdit, onDeleted }) {
  const account = useAccountStudy();
  const completionId = useId();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [subtaskDraft, setSubtaskDraft] = useState(null);
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const subtasks = task.subtasks;
  const done = subtasks.filter((item) => item.completed).length;
  const estimate = task.estimated_minutes ? task.estimated_minutes * 60 : null;
  const change = async (method, suffix = "", data) => {
    setBusy(true);
    setError("");
    try {
      await account.request({ url: `/api/tasks/${task.id}${suffix}`, method, data });
      account.reload();
      if (!suffix && method === "delete") onDeleted?.();
      return true;
    } catch (error) {
      setError(taskError(error, "Could not update the task. Try again."));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const title = new FormData(form).get("title").trim();
    if (!title) return;
    const saved = subtaskDraft
      ? await change("patch", `/subtasks/${subtaskDraft.id}`, { title })
      : await change("post", "/subtasks", { title });
    if (saved) { setSubtaskDraft(null); form.reset(); }
  };
  return <article className="content-card task-card">
    <div className="task-card-header"><div className="task-check">
      <input id={completionId} type="checkbox" checked={task.status === "completed"} disabled={busy} aria-label={`${task.status === "completed" ? "Reopen" : "Complete"} ${task.title}`}
        onChange={() => void change("post", task.status === "completed" ? "/reopen" : "/complete")} />
      <h2><label htmlFor={completionId}>{task.title}</label></h2>
    </div><span className={`task-priority priority-${task.priority}`}>{task.priority} priority</span></div>
    <div className="task-meta">
      <span>{task.status === "in-progress" ? "In progress" : task.status === "completed" ? "Completed" : "Pending"}</span>
      {task.subject && <span>{task.subject}</span>}{task.category && <span>{task.category}</span>}
      {task.due_date && <span className={task.overdue ? "task-overdue" : ""}>{task.overdue ? "Overdue" : "Due"} <time dateTime={task.due_date}>{task.due_date}</time></span>}
    </div>
    {task.description && <p className="task-description">{task.description}</p>}
    <div className="task-progress-grid">
      <div><strong>Study time</strong><p>{formatTimer(task.recorded_focus_seconds * 1000)} recorded{estimate ? ` of ${task.estimated_minutes} min` : " · No estimate"}</p>
        {estimate && <progress aria-label="Study time progress" value={Math.min(task.recorded_focus_seconds, estimate)} max={estimate} />}</div>
      <div><strong>Subtasks</strong><p>{subtasks.length ? `${done} of ${subtasks.length} complete` : "No subtasks"}</p>
        {subtasks.length > 0 && <progress aria-label="Subtask completion progress" value={done} max={subtasks.length} />}</div>
    </div>
    <details><summary>Manage subtasks</summary>
      <ul className="task-subtasks">{subtasks.map((item) => <li key={item.id}>
        <label><input type="checkbox" disabled={busy} checked={item.completed}
          onChange={(event) => void change("patch", `/subtasks/${item.id}`, { completed: event.target.checked })} /> {item.title}</label>
        <div className="control-actions"><button className="icon-button" title="Edit subtask" aria-label={`Edit subtask ${item.title}`} disabled={busy}
          onClick={() => setSubtaskDraft(item)}><Pencil size={15} aria-hidden="true" /></button>
        <button className="icon-button" title="Delete subtask" aria-label={`Delete subtask ${item.title}`} disabled={busy}
          onClick={() => void change("delete", `/subtasks/${item.id}`)}><Trash2 size={15} aria-hidden="true" /></button></div>
      </li>)}</ul>
      <form className="task-inline-form" key={subtaskDraft?.id ?? "new"} onSubmit={add}>
        <label>{subtaskDraft ? "Edit subtask title" : "New subtask"} <input name="title" maxLength={120} required defaultValue={subtaskDraft?.title ?? ""} /></label>
        <button className="secondary-button" disabled={busy || (!subtaskDraft && subtasks.length >= 50)}>{subtaskDraft ? "Save subtask" : "Add subtask"}</button>
        {subtaskDraft && <button type="button" className="secondary-button" onClick={() => setSubtaskDraft(null)}>Cancel edit</button>}
      </form>
    </details>
    {task.linked_session_count > 0 && <details onToggle={(event) => setSessionsOpen(event.currentTarget.open)}>
      <summary>Linked study sessions ({task.linked_session_count})</summary>{sessionsOpen && <LinkedSessions taskId={task.id} />}
    </details>}
    {error && <p role="alert">{error}</p>}
    <div className="control-actions"><TaskFocusLink task={task} />
      <button className="secondary-button icon-label" disabled={busy} aria-label={`Edit ${task.title}`} onClick={onEdit}><Pencil size={15} aria-hidden="true" /> Edit</button>
      <button className="secondary-button icon-label" disabled={busy} aria-label={`Delete ${task.title}`} onClick={() => {
        if (window.confirm(`Delete "${task.title}"? Linked study sessions will stay in your history.`)) void change("delete");
      }}><Trash2 size={15} aria-hidden="true" /> Delete</button>
    </div>
  </article>;
}
