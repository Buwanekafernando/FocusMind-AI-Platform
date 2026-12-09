import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserRouter } from "react-router-dom";
import { AccountStudyContext } from "../context/accountStudyState";
import StudyAnalytics from "./StudyAnalytics";
import ReportChart from "../components/ReportChart";
import { duration } from "../utils/reportFormat";
import { StudySessionController } from "../services/sessionController";
import { studySessionPayload } from "../services/studyPersistence";

const subject = "222222222222222222222222";
const row = { date: "2026-12-07", seconds: 120, verified_seconds: 120, focus_seconds: 120, break_seconds: 0, average_session_seconds: 120 };

const report = {
  range: { first: "2026-12-07", before: "2026-12-08", previous_first: "2026-12-06", previous_before: "2026-12-07" },
  study: { verified_seconds: 120, timed_sessions: 1, legacy_sessions: 0, timed_focus_seconds: 120,
    unverified_focus_seconds: 0, sessions_touching_period: 1, session_count: 1, completed_intervals: 0,
    break_seconds: 0, average_session_seconds: 120, average_interval_seconds: 120, interval_sample_count: 1,
    days: [row], daily_goals: [], weekly_goals: [], hourly: [], weekly_trend: [row], monthly_trend: [row],
    by_subject: [{ id: subject, label: "Physics", seconds: 120 }], by_task: [], by_category: [] },
  comparison: { verified_seconds: { absolute: 120, percent: null }, session_count: { absolute: 1, percent: null },
    completed_intervals: { absolute: 0, percent: null }, break_seconds: { absolute: null, percent: null },
    average_session_seconds: { absolute: 120, percent: 100 }, average_interval_seconds: { absolute: 120, percent: 100 },
    completed_tasks: { absolute: 0, percent: null }, completed_plans: { absolute: 0, percent: null } },
  tasks: { completed_in_period: 0, completed: 0, pending: 0, overdue: 0, cohort_size: 0, cohort_completed: 0,
    completion_rate: null, completion_trend: [], estimates: [] },
  planner: { counts: { completed: 0 }, days: [], weeks: [] },
  insights: [],
};

describe("Phase 10.1 report presentation", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.restoreAllMocks();
    window.history.replaceState({}, "", "/");
  });

  it("loads saved analytics and keeps report filters in the URL", async () => {
    const request = vi.fn(async ({ url }) => {
      if (url === "/api/analytics/report") return { data: report };
      if (url === "/api/analytics/options") return { data: { subjects: [{ id: subject, label: "Physics" }], tasks: [], plans: [] } };
      return { data: url.endsWith("/sessions") ? { items: [] } : {} };
    });
    window.history.replaceState({}, "", "/analytics?period=day&first=2026-12-07&before=2026-12-08&tz=UTC");
    render(<BrowserRouter><AccountStudyContext.Provider value={{ enabled: true, request, revision: 0 }}>
      <StudyAnalytics />
    </AccountStudyContext.Provider></BrowserRouter>);
    await screen.findByRole("heading", { name: "Reporting coverage" });
    expect(screen.getByText("+2m vs previous period")).toBeVisible();
    expect(screen.getByText("Comparison unavailable")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: subject } });
    await waitFor(() => expect(request).toHaveBeenCalledWith(expect.objectContaining({
      url: "/api/analytics/report", params: expect.objectContaining({ subject_id: subject, tz: "UTC", first: "2026-12-07" }),
    })));
    fireEvent.click(screen.getByRole("button", { name: "Focus Monitoring" }));
    expect(await screen.findByRole("heading", { name: "Monitoring history is unavailable for this period" })).toBeVisible();
    expect(new URLSearchParams(window.location.search).get("subject_id")).toBe(subject);
    expect(new URLSearchParams(window.location.search).get("section")).toBe("monitoring");
  });

  it("renders a plotted bar and a data row from the same reported duration", async () => {
    const { container } = render(<ReportChart title="Daily study hours" rows={[{ label: "Dec 7", seconds: 120 }]}
      columns={[{ key: "seconds", label: "Verified study", format: duration }]} />);
    const table = container.querySelector("table");
    expect(within(table).getByText("Dec 7")).toHaveTextContent("Dec 7");
    expect(within(table).getByText("2m")).toHaveTextContent("2m");
    await waitFor(() => expect(container.querySelectorAll(".recharts-bar-rectangle")).toHaveLength(1));
  });
});

it("records compact ordinary timer spans and leaves uncertain elapsed focus out of verified slices", () => {
  const wall = Date.UTC(2026, 11, 7, 23, 59, 59);
  let mono = 0;
  const clock = { monoNow: () => mono, wallNow: () => wall + mono };
  const controller = new StudySessionController({ clock });
  controller.start({ mode: "stopwatch" });
  mono += 2000;
  controller.tick();
  controller.suspend();
  mono += 10000;
  controller.tick();
  controller.takeBreak();
  mono += 2000;
  controller.tick();
  controller.endEarly();
  const saved = studySessionPayload(controller.snapshot().record);
  expect(saved.timer_spans.spans.map((item) => [item.kind, item.seconds])).toEqual([["focus", 1], ["focus", 1], ["break", 2]]);
  expect(saved.unverified_focus_seconds).toBe(10);
  expect(saved.timer_spans.unplaced_focus_seconds).toBe(0);
  expect(saved).not.toHaveProperty("monitoring_eligible_seconds");
});
