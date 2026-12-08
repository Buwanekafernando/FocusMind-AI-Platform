import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NotificationProvider } from "./NotificationContext";
import { StudySessionProvider } from "./StudySessionContext";
import useNotifications from "../hooks/useNotifications";
import { AudioAlertService } from "../services/audioAlertService";
import useStudySession from "../hooks/useStudySession";

function Probe() {
  const study = useStudySession();
  const notifications = useNotifications();
  const { record, phase } = study.snapshot;
  return <>
    <p>Phase: {phase}</p><p>Active seconds: {record?.active_focus_seconds ?? 0}</p>
    <p>Goal seconds: {study.dailyGoalProgressSeconds}</p><p>History entries: {study.history.length}</p>
    <p>Notification count: {notifications.notifications.filter((item) => item.sourceEventId.includes("FOCUS_INTERVAL_COMPLETED")).length}</p>
    <button onClick={() => study.start({ mode: "stopwatch" })}>Start stopwatch</button>
    <button onClick={() => study.start({ mode: "custom", focusSeconds: 300, focusCycles: 1, completionSound: true })}>Start countdown</button>
    <button onClick={study.pause}>Pause</button>
    <button onClick={async () => { notifications.updatePreferences({ timerSoundsAllowed: true }); await notifications.enableAudio(); }}>Enable audio</button>
  </>;
}

const tree = (child) => <NotificationProvider><StudySessionProvider>{child}</StudySessionProvider></NotificationProvider>;

describe("app-level study session state", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  });

  const visibility = (value) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value });
    act(() => document.dispatchEvent(new Event("visibilitychange")));
  };

  it("keeps elapsed session state while the page component is removed and restored", () => {
    vi.useFakeTimers();
    const view = render(tree(<Probe />));
    fireEvent.click(screen.getByRole("button", { name: "Start stopwatch" }));
    view.rerender(tree(null));
    act(() => vi.advanceTimersByTime(2000));
    view.rerender(tree(<Probe />));
    expect(screen.getByText("Phase: FOCUS_ACTIVE")).toBeInTheDocument();
    expect(Number(screen.getByText(/Active seconds:/).textContent.replace("Active seconds: ", ""))).toBeGreaterThan(0);
  });

  it("keeps stopwatch and ordinary goal accrual running across blur, hidden tab, and foreground", () => {
    vi.useFakeTimers();
    render(tree(<Probe />));
    fireEvent.click(screen.getByRole("button", { name: "Start stopwatch" }));
    act(() => window.dispatchEvent(new Event("blur")));
    visibility("hidden");
    act(() => vi.advanceTimersByTime(12_000));
    visibility("visible");
    act(() => window.dispatchEvent(new Event("focus")));
    expect(screen.getByText("Phase: FOCUS_ACTIVE")).toBeInTheDocument();
    expect(screen.getByText("Active seconds: 12")).toBeInTheDocument();
    expect(screen.getByText("Goal seconds: 12")).toBeInTheDocument();
  });

  it("keeps a manual pause across visibility transitions", () => {
    vi.useFakeTimers();
    render(tree(<Probe />));
    fireEvent.click(screen.getByRole("button", { name: "Start stopwatch" }));
    act(() => vi.advanceTimersByTime(1000));
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    visibility("hidden");
    act(() => vi.advanceTimersByTime(30_000));
    visibility("visible");
    expect(screen.getByText("Phase: FOCUS_PAUSED")).toBeInTheDocument();
    expect(screen.getByText("Active seconds: 1")).toBeInTheDocument();
  });

  it("dispatches one completion notification, sound and history entry when a frozen countdown is reconciled", async () => {
    vi.useFakeTimers();
    vi.spyOn(AudioAlertService.prototype, "enable").mockResolvedValue(true);
    const sound = vi.spyOn(AudioAlertService.prototype, "play").mockResolvedValue(true);
    render(tree(<Probe />));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Enable audio" })); });
    fireEvent.click(screen.getByRole("button", { name: "Start countdown" }));
    visibility("hidden");
    act(() => document.dispatchEvent(new Event("freeze")));
    vi.setSystemTime(Date.now() + 310_000);
    visibility("visible");
    act(() => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("pageshow"));
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByText("Phase: COMPLETED")).toBeInTheDocument();
    expect(screen.getByText("History entries: 1")).toBeInTheDocument();
    expect(screen.getByText("Notification count: 1")).toBeInTheDocument();
    expect(screen.getByText("Goal seconds: 0")).toBeInTheDocument();
    expect(sound).toHaveBeenCalledOnce();
  });
});
