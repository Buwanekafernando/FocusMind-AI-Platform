import { StrictMode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import api from "../services/api";

const owner = "0123456789abcdef01234567";
const taskId = "abcdef0123456789abcdef01";
const subjectId = "ffffff0123456789abcdef01";
const task = {
  id: taskId, title: "Mechanics", status: "pending", priority: "medium", description: "", subject_id: subjectId,
  subject: "Physics", category_id: null, category: null, due_date: "2026-12-09", estimated_minutes: 20,
  recorded_focus_seconds: 600, linked_session_count: 1, overdue: false,
  subtasks: [{ id: "222222222222222222222222", title: "Review forces", completed: true }],
};
const token = () => `header.${btoa(JSON.stringify({ sub: owner, email: "learner@example.com", exp: Date.now() / 1000 + 600 })).replace(/=+$/, "")}.signature`;

function open(path) {
  localStorage.setItem("token", token());
  window.history.replaceState({}, "", path);
  return render(<StrictMode><App /></StrictMode>);
}

function mockRequests(overrides = {}) {
  return vi.spyOn(api, "request").mockImplementation(async (config) => {
    const key = `${config.method ?? "get"} ${config.url}`;
    if (overrides[key]) return { data: await overrides[key](config) };
    if (config.url === "/api/tasks") return { data: { items: [task], page: 1, has_more: false } };
    if (config.url === "/api/tasks/summary") return { data: { total: 1, pending: 1, in_progress: 0, completed: 0, overdue: 0, due_today: 1, upcoming: [task] } };
    if (config.url === `/api/tasks/${taskId}`) return { data: task };
    if (config.url === "/api/subjects") return { data: { items: [{ id: subjectId, name: "Physics" }] } };
    if (config.url === "/api/categories" || config.url === "/api/study/sessions") return { data: { items: [] } };
    return { data: {} };
  });
}

describe("Phase 8 task integration", () => {
  const dialog = HTMLDialogElement.prototype;
  let originalShow, originalClose;
  beforeEach(() => {
    originalShow = dialog.showModal;
    originalClose = dialog.close;
    dialog.showModal = function () { this.setAttribute("open", ""); };
    dialog.close = function () { this.removeAttribute("open"); this.dispatchEvent(new Event("close")); };
  });
  afterEach(() => {
    cleanup();
    dialog.showModal = originalShow;
    dialog.close = originalClose;
    localStorage.clear();
    vi.restoreAllMocks();
    window.history.replaceState({}, "", "/");
  });

  it("creates a title-only task from the shared accessible dialog", async () => {
    const create = vi.fn(async ({ data }) => data);
    mockRequests({ "post /api/tasks": create });
    open("/tasks");
    fireEvent.click(screen.getByRole("button", { name: /new task/i }));
    const editor = screen.getByRole("dialog", { name: "New task" });
    fireEvent.change(within(editor).getByLabelText("Task title"), { target: { value: "Read chapter 1" } });
    fireEvent.click(within(editor).getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(create.mock.calls[0][0].data).toEqual({
      title: "Read chapter 1", description: "", priority: "medium", due_date: null,
      estimated_minutes: null, subject_id: null, category_id: null, subtasks: [],
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("shows separate progress bars and keeps the parent incomplete", async () => {
    mockRequests();
    open("/tasks");
    const time = await screen.findByRole("progressbar", { name: "Study time progress" });
    const subtasks = screen.getByRole("progressbar", { name: "Subtask completion progress" });
    expect(time.value).toBe(600);
    expect(time.max).toBe(1200);
    expect(subtasks.value).toBe(1);
    expect(subtasks.max).toBe(1);
    expect(screen.getByRole("checkbox", { name: "Complete Mechanics" })).not.toBeChecked();
    expect(screen.getByRole("group", { name: "Task views" })).toBeVisible();
  });

  it("opens a linked timer from Dashboard, saves the task and subject, and completes only on explicit action", async () => {
    const saved = vi.fn(async ({ data }) => data);
    const completed = vi.fn(async () => ({ ...task, status: "completed" }));
    const request = mockRequests({ [`post /api/tasks/${taskId}/complete`]: completed });
    const original = request.getMockImplementation();
    request.mockImplementation((config) => config.method === "put" && config.url.startsWith("/api/study/sessions/")
      ? saved(config).then((data) => ({ data })) : original(config));
    open("/dashboard");
    expect(await screen.findByText("1 due today")).toBeVisible();
    fireEvent.click(screen.getByRole("link", { name: "Continue Studying" }));
    expect((await screen.findByText("Subject: Physics")).closest("p")).toHaveTextContent("Mechanics");
    fireEvent.click(screen.getByRole("button", { name: /^Stopwatch/ }));
    fireEvent.click(screen.getByRole("button", { name: "Start Session" }));
    fireEvent.click(screen.getByRole("button", { name: "End Session" }));
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(saved.mock.calls[0][0].data).toMatchObject({ task_id: taskId, subject_id: subjectId, subject_label: "Physics" });
    expect(completed).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Mark Task Complete" }));
    await waitFor(() => expect(completed).toHaveBeenCalledOnce());
  });
});
