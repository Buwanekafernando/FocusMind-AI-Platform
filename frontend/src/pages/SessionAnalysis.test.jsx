import { render, screen, within } from "@testing-library/react";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { AccountStudyContext } from "../context/accountStudyState";
import MonitoringReport from "../components/MonitoringReport";
import SessionAnalysis from "./SessionAnalysis";

const wrapper = (children, request) => <BrowserRouter><AccountStudyContext.Provider value={{ enabled: true, request, revision: 0 }}>
  {children}</AccountStudyContext.Provider></BrowserRouter>;

it("keeps available zero counts and unavailable daily data distinct in the chart table", async () => {
  const request = vi.fn().mockResolvedValue({ data: { available: true, sessions: [], versions: [[1, "MediaPipe", "face-api"]],
    totals: { eligible_ms: 10000, camera_ms: 8000, face_ms: 7000, eyes_ms: 6000, expression_ms: 0, events: 0, events_per_hour: 0, interruptions: 0, interrupted_ms: 0 },
    days: [{ date: "2026-10-29", events: 0, closure_ms: 0, expressions: {} },
      { date: "2026-10-30", events: null, closure_ms: null, expressions: {} }],
    expressions: {},
  } });
  render(wrapper(<MonitoringReport filters={{ first: "2026-10-29", before: "2026-10-31", tz: "UTC" }} />, request));
  const chart = await screen.findByRole("figure", { name: "Prolonged eye-closure event count" });
  const table = within(chart).getByRole("table", { hidden: true });
  expect(table).toHaveTextContent("2026-10-290");
  expect(table).toHaveTextContent("2026-10-30Unavailable");
  expect(screen.getByText("0.00")).toBeInTheDocument();
});

it("shows ordinary session phases even when optional measurements are unavailable", async () => {
  window.history.replaceState({}, "", "/sessions/example?tz=UTC");
  const request = vi.fn().mockResolvedValue({ data: {
    session: { session_title: "Saved study", started_at: 0, ended_at: 10000, active_focus_seconds: 8, unverified_focus_seconds: 0,
      unverified_elapsed_seconds: 0, break_seconds: 2 },
    timer_spans: { spans: [{ kind: "focus", start_ms: 0, end_ms: 8000 }, { kind: "break", start_ms: 8000, end_ms: 10000 }] },
    monitoring: null,
  } });
  render(wrapper(<Routes><Route path="/sessions/:sessionId" element={<SessionAnalysis />} /></Routes>, request));
  await screen.findByText("Saved study");
  expect(screen.getByText("Monitoring history is unavailable for this session.")).toBeInTheDocument();
  expect(screen.getByRole("list")).toHaveTextContent("Verified focus");
  expect(screen.getByRole("list")).toHaveTextContent("Break");
});
