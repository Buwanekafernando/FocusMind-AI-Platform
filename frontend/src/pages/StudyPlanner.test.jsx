import { StrictMode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import api from "../services/api";
import { localDateKey } from "../services/sessionController";
import { addCalendarDays, calendarRange } from "../utils/plannerCalendar";
import { RecommendationEngine } from "../services/recommendationEngine";

const owner = "0123456789abcdef01234567";
const planId = "abcdef0123456789abcdef01";
const taskId = "222222222222222222222222";
const subjectId = "333333333333333333333333";
const token = () => `header.${btoa(JSON.stringify({ sub: owner, email: "planner@example.com", exp: Date.now() / 1000 + 600 })).replace(/=+$/, "")}.signature`;

const task = { id: taskId, title: "Review the notes", status: "pending", subject_id: subjectId, subject: "Physics", subtasks: [] };
const plan = () => ({
  id: planId, plan_id: owner, title: "Physics practice", status: "scheduled", kind: "scheduled",
  timezone: "UTC", date: localDateKey(Date.now()), start_time: "08:30", end_time: "09:00", recurrence: "once",
  completion_method: "both", target_seconds: 1800, target_minutes: 30, remaining_seconds: 90, recorded_seconds: 1710,
  overlap: true, can_start: true, revision: 2, link_revision: 1, subject_id: subjectId, subject_name: "Physics",
  tasks: [{ id: taskId, title: task.title, required: true, completed: false, archived: false }],
});
const summary = (day) => ({
  day, planned_seconds: 1800, recorded_seconds: 1710, remaining_seconds: 90, completed: 0, scheduled: 1,
  required_tasks: 1, completed_tasks: 0, daily_focus_seconds: 2200, daily_goal_minutes: 60, missed: 0, partial: 0,
  today: [plan()], upcoming: [], deadlines: [],
});

function open(path) {
  localStorage.setItem("token", token());
  window.history.replaceState({}, "", path);
  return render(<StrictMode><App /></StrictMode>);
}

function mockRequests() {
  const create = vi.fn(async (config) => config.data);
  const save = vi.fn(async (config) => config.data);
  vi.spyOn(api, "request").mockImplementation(async (config) => {
    const { url, method, params } = config;
    if (method === "post" && url === "/api/planner/plans") return { data: await create(config) };
    if (method === "put" && url.startsWith("/api/study/sessions/")) return { data: await save(config) };
    if (url === "/api/tasks/summary") return { data: { total: 0, due_today: 0, pending: 0, in_progress: 0, completed: 0, upcoming: [] } };
    if (url === "/api/planner/summary") return { data: summary(params.day) };
    if (url === "/api/planner/occurrences") return { data: {
      items: [plan()], deadlines: [{ id: taskId, title: "Assignment deadline", date: plan().date, status: "pending" }],
    } };
    if (url === `/api/planner/occurrences/${planId}`) return { data: plan() };
    if (url === `/api/tasks/${taskId}`) return { data: task };
    if (["/api/tasks", "/api/study/sessions", "/api/subjects", "/api/categories"].includes(url)) return { data: { items: [] } };
    return { data: {} };
  });
  return { create, save };
}

describe("study planner", () => {
  beforeAll(async () => { await import("./StudyPlanner"); });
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

  it("renders calendar views, deadlines, overlaps and achievement, and saves a flexible plan without times", async () => {
    const { create } = mockRequests();
    open("/planner");
    await screen.findByRole("heading", { name: "Daily achievement" }, { timeout: 4000 });
    expect(await screen.findByText("Overlaps another scheduled plan.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Assignment deadline" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Month" }));
    expect(screen.getByRole("button", { name: "Month" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Day" }));
    expect(screen.getByRole("button", { name: "Day" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "New Plan" }));
    const editor = screen.getByRole("dialog", { name: "New study plan" });
    fireEvent.change(within(editor).getByLabelText("Plan title"), { target: { value: "Read notes" } });
    fireEvent.click(within(editor).getByRole("button", { name: "Save plan" }));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(create.mock.calls[0][0].data).toMatchObject({ title: "Read notes", kind: "flexible", start_time: null, end_time: null });
  });

  it("prepares a linked focus session from Dashboard and allows overriding the recommended time", async () => {
    const { save } = mockRequests();
    open("/dashboard");
    const schedule = (await screen.findByRole("heading", { name: "Today's study schedule" })).closest("section");
    fireEvent.click(await within(schedule).findByRole("link", { name: "Start Focus Session" }));
    await screen.findByText(/Recommended timer 01:30/);
    expect(screen.getByLabelText("Focus seconds")).toHaveValue(90);
    fireEvent.change(screen.getByLabelText("Focus seconds"), { target: { value: "120" } });
    fireEvent.change(screen.getByLabelText("Study plan task"), { target: { value: taskId } });
    await screen.findByText("Subject: Physics");
    await waitFor(() => expect(screen.getByRole("button", { name: "Start Session" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Start Session" }));
    expect(screen.getByRole("timer")).toHaveTextContent("02:00");
    fireEvent.click(screen.getByRole("button", { name: "End Session" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][0].data).toMatchObject({
      task_id: taskId, subject_id: subjectId, study_plan_occurrence_id: planId, study_plan_revision: 1,
    });
  });
});

it("keeps calendar dates stable across DST boundaries", () => {
  expect(addCalendarDays("2026-03-07", 2)).toBe("2026-03-09");
  expect(calendarRange("2026-11-01", "week")).toEqual({ first: "2026-10-26", before: "2026-11-02" });
});

it("deduplicates opted-in planner reminders with the existing engine", () => {
  const engine = new RecommendationEngine();
  const event = { id: "plan-row", source: "study-planner", type: "STUDY_PLAN_UPCOMING", timestamp: Date.now() };
  expect(engine.evaluate(event)).toBeNull();
  engine.updatePreferences({ planReminders: true });
  const next = { ...event, id: "another-plan" };
  expect(engine.evaluate(next)?.category).toBe("study-plan");
  expect(engine.evaluate(next)).toBeNull();
});
