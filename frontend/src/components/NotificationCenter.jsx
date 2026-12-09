import { Bell } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import useNotifications from "../hooks/useNotifications";

const formatTimestamp = (value) => new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const feedbackOptions = [["not-sleepy", "I was not sleepy"], ["looking-down", "I was looking down"], ["intentional-closure", "I intentionally closed my eyes"], ["camera-lighting", "Camera or lighting issue"], ["other", "Other"]];

function NotificationActions({ item }) {
  const { markRead, dismiss, snooze, reportFeedback, preferences } = useNotifications();
  const [reason, setReason] = useState("not-sleepy");
  return <div className="notification-actions">
    {!item.read && <button className="notification-action" onClick={() => markRead(item.id)}>Mark read</button>}
    {item.actions.includes("snooze") && <button className="notification-action" onClick={() => snooze(item.id, preferences.snoozeMinutes)}>Snooze {preferences.snoozeMinutes} min</button>}
    {item.category === "drowsiness" && !item.feedback && <div className="notification-feedback"><label>Incorrect alert feedback <select value={reason} onChange={(event) => setReason(event.target.value)}>{feedbackOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><button className="notification-action" onClick={() => reportFeedback(item.id, reason)}>Submit feedback</button></div>}
    {!item.dismissed && <button className="notification-action" onClick={() => dismiss(item.id)}>Dismiss</button>}
  </div>;
}

function NotificationItem({ item }) {
  return <article className={`notification-item priority-${item.priority}${item.read ? " is-read" : ""}`}>
    <div className="notification-item-heading"><span className="notification-category">{item.category.replaceAll("-", " ")}</span><span>{item.priority} priority · {formatTimestamp(item.createdAt)}</span></div>
    <h3>{item.title}</h3><p>{item.message}</p>
    {item.snoozedUntil && <p className="notification-snooze-state">Snoozed until {formatTimestamp(item.snoozedUntil)}</p>}
    {item.dismissed && <p className="notification-snooze-state">Dismissed{item.resolvedAt ? " · condition cleared" : ""}</p>}
    {item.feedback && <p className="notification-snooze-state">Feedback recorded: {feedbackOptions.find(([value]) => value === item.feedback.reason)?.[1] ?? "Other"}</p>}
    <NotificationActions item={item} />
  </article>;
}

export default function NotificationCenter() {
  const { notifications, unreadCount, markAllRead, clearHistory } = useNotifications();
  const [open, setOpen] = useState(false);
  const root = useRef(null);
  const trigger = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const handle = (event) => {
      if (event.key === "Escape") { setOpen(false); trigger.current?.focus(); }
      else if (event.type === "pointerdown" && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("keydown", handle);
    document.addEventListener("pointerdown", handle);
    return () => { document.removeEventListener("keydown", handle); document.removeEventListener("pointerdown", handle); };
  }, [open]);
  const [category, setCategory] = useState("all");
  const categories = useMemo(() => [...new Set(notifications.map((item) => item.category))], [notifications]);
  const visible = notifications.filter((item) => category === "all" || item.category === category);
  return <div className="notification-center" ref={root}>
    <button ref={trigger} className="notification-bell" aria-expanded={open} aria-controls="notification-center-panel" onClick={() => setOpen((value) => !value)}>
      <Bell size={18} aria-hidden="true" /><span className="sr-only">Notifications</span> <span className="notification-count" aria-label={`${unreadCount} unread`}>{unreadCount}</span>
    </button>
    {open && <section className="notification-popover" id="notification-center-panel" aria-label="Notification center">
      <header><div><h2>Notifications</h2><p>{unreadCount} unread · temporary in-memory history</p></div><button className="notification-action" onClick={markAllRead} disabled={!unreadCount}>Mark all read</button></header>
      <div className="notification-filter"><label>Filter <select value={category} onChange={(event) => setCategory(event.target.value)}><option value="all">All categories</option>{categories.map((value) => <option key={value} value={value}>{value.replaceAll("-", " ")}</option>)}</select></label></div>
      {visible.length ? <div className="notification-list">{visible.map((item) => <NotificationItem key={item.id} item={item} />)}</div> : <div className="notification-empty"><h3>You're all caught up</h3><p>There are no notifications in this view.</p></div>}
      {!!notifications.length && <button className="notification-clear" onClick={clearHistory}>Clear notification history</button>}
    </section>}
  </div>;
}

export function NotificationToast() {
  const { toast, notifications, preferences, clearToast, markRead, dismiss, snooze } = useNotifications();
  const current = notifications.find((item) => item.id === toast?.id);
  if (!current || current.dismissed || current.category === "drowsiness") return null;
  return <aside className={`notification-toast priority-${toast.priority}`} role={toast.priority === "high" ? "alert" : "status"} aria-live={toast.priority === "high" ? "assertive" : "polite"}>
    <div><span className="notification-category">{current.category.replaceAll("-", " ")}</span><h2>{current.title}</h2><p>{current.message}</p></div>
    <div className="notification-toast-actions">{current.actions.includes("snooze") && <button className="notification-action" onClick={() => { snooze(current.id, preferences.snoozeMinutes); clearToast(); }}>Snooze {preferences.snoozeMinutes} min</button>}<button className="notification-action" onClick={() => { markRead(current.id); clearToast(); }}>Read</button><button className="notification-action" onClick={() => { dismiss(current.id); clearToast(); }}>Dismiss</button></div>
  </aside>;
}
