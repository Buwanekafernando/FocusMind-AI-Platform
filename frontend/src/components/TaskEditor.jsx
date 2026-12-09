import { useEffect, useId, useRef, useState } from "react";
import { useAccountStudy } from "../context/accountStudyState";
import { taskError, useTaskLabels } from "../hooks/useTaskQuery";

export default function TaskEditor({ task, onClose, onSaved }) {
  const account = useAccountStudy();
  const subjects = useTaskLabels("subjects").data?.items ?? [];
  const categories = useTaskLabels("categories").data?.items ?? [];
  const dialog = useRef(null);
  const heading = useId();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const element = dialog.current;
    if (!element.open) element.showModal();
  }, []);
  const submit = async (event) => {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const value = (name) => form.get(name)?.trim();
    const data = {
      title: value("title"), description: value("description") ?? "",
      priority: value("priority"), due_date: value("due_date") || null,
      estimated_minutes: value("estimated_minutes") ? Number(value("estimated_minutes")) : null,
      subject_id: value("subject_id") || null, category_id: value("category_id") || null,
    };
    if (task && Number.isInteger(task.version)) data.expected_version = task.version;
    if (task && task.status !== "completed") data.status = value("status");
    if (!task) data.subtasks = (value("subtasks") ?? "").split("\n").map((title) => title.trim()).filter(Boolean).map((title) => ({ title }));
    setBusy(true);
    setError("");
    try {
      const response = await account.request({ method: task ? "patch" : "post", url: task ? `/api/tasks/${task.id}` : "/api/tasks", data });
      onSaved?.(response.data);
      account.reload();
      dialog.current?.close();
    } catch (error) {
      setError(taskError(error, "Could not save the task. Try again."));
    } finally {
      setBusy(false);
    }
  };
  return <dialog className="workspace-dialog task-editor" ref={dialog} aria-labelledby={heading} onClose={onClose}
    onCancel={(event) => { if (busy) event.preventDefault(); }}>
    <h2 id={heading}>{task ? "Edit task" : "New task"}</h2>
    <form onSubmit={submit}>
      <label>Task title <input autoFocus name="title" defaultValue={task?.title ?? ""} maxLength={120} required /></label>
      <details open={Boolean(task) || undefined}><summary>Task details</summary>
        <label>Description <textarea name="description" defaultValue={task?.description ?? ""} maxLength={4000} rows={3} /></label>
        <div className="task-field-grid">
          <label>Subject <select name="subject_id" defaultValue={task?.subject_id ?? ""}>
            <option value="">None</option>{task?.subject_id && !subjects.some((item) => item.id === task.subject_id) && <option value={task.subject_id}>{task.subject}</option>}{subjects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          <label>Category <select name="category_id" defaultValue={task?.category_id ?? ""}>
            <option value="">None</option>{task?.category_id && !categories.some((item) => item.id === task.category_id) && <option value={task.category_id}>{task.category}</option>}{categories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          <label>Priority <select name="priority" defaultValue={task?.priority ?? "medium"}>
            <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option>
          </select></label>
          <label>Due date <input name="due_date" type="date" defaultValue={task?.due_date ?? ""} /></label>
          <label>Estimated study minutes <input name="estimated_minutes" type="number" min={1} max={60000} defaultValue={task?.estimated_minutes ?? ""} /></label>
          {task && task.status !== "completed" && <label>Status <select name="status" defaultValue={task.status}>
            <option value="pending">Pending</option><option value="in-progress">In progress</option>
          </select></label>}
        </div>
        {!task && <label>Subtasks (one per line) <textarea name="subtasks" rows={3} maxLength={6050} /></label>}
      </details>
      {error && <p role="alert">{error}</p>}
      <div className="control-actions"><button type="button" className="secondary-button" disabled={busy} onClick={() => dialog.current.close()}>Cancel</button>
        <button type="submit" className="primary-link" disabled={busy}>{busy ? "Saving…" : task ? "Save task" : "Create task"}</button></div>
    </form>
  </dialog>;
}
