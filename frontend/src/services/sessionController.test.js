import { describe, expect, it } from "vitest";
import { DEFAULT_SESSION_CONFIG, TIMER_PRESETS, configForMode, validateSessionConfig } from "../config/timerPresets";
import { calculateSessionStatistics, createStudySessionRecord, StudySessionController } from "./sessionController";

function fixture() {
  let mono = 0; let wall = new Date(2026, 0, 1, 12).getTime();
  const controller = new StudySessionController({ clock: { monoNow: () => mono, wallNow: () => wall } });
  return { controller, advance(ms, wallDelta = ms) { mono += ms; wall += wallDelta; return controller.tick(); }, time() { return { mono, wall }; } };
}

function tickInSteps(f, milliseconds, step = 1000) {
  for (let elapsed = 0; elapsed < milliseconds; elapsed += step) f.advance(Math.min(step, milliseconds - elapsed));
}

describe("Phase 6 session configuration and controller", () => {
  it("exposes the requested presets and validates custom bounds", () => {
    expect(TIMER_PRESETS.quick.focusSeconds).toBe(15 * 60);
    expect(TIMER_PRESETS.pomodoro.shortBreakSeconds).toBe(5 * 60);
    expect(TIMER_PRESETS.extended.focusSeconds).toBe(50 * 60);
    expect(TIMER_PRESETS.deep.focusSeconds).toBe(90 * 60);
    expect(validateSessionConfig({ focusSeconds: 1, focusCycles: 99, shortBreakSeconds: 60 }, DEFAULT_SESSION_CONFIG)).toMatchObject({ focusSeconds: DEFAULT_SESSION_CONFIG.focusSeconds, focusCycles: 4, shortBreakSeconds: 60 });
    expect(configForMode("stopwatch").mode).toBe("stopwatch");
    expect(configForMode("custom").mode).toBe("custom");
  });

  it("starts once, calculates countdown from elapsed monotonic timestamps, and completes exactly once", () => {
    const f = fixture(); const { controller } = f;
    const config = { ...DEFAULT_SESSION_CONFIG, mode: "custom", focusSeconds: 5 * 60, focusCycles: 1, autoBreakStart: true };
    expect(controller.start(config)).toBe(true);
    expect(controller.start(config)).toBe(false);
    tickInSteps(f, 120_000);
    expect(controller.snapshot().remainingMs).toBe(180_000);
    tickInSteps(f, 180_000);
    expect(controller.snapshot().phase).toBe("COMPLETED");
    expect(controller.snapshot().record.status).toBe("completed");
    expect(controller.snapshot().record.completed_focus_cycles).toBe(1);
    expect(controller.drainEvents().filter((event) => event.type === "FOCUS_INTERVAL_COMPLETED")).toHaveLength(1);
    expect(controller.tick().phase).toBe("COMPLETED");
    expect(controller.drainEvents()).toHaveLength(0);
  });

  it("preserves remaining time through pause/resume and counts paused duration once", () => {
    const f = fixture(); const { controller } = f;
    controller.start({ ...DEFAULT_SESSION_CONFIG, mode: "custom", focusSeconds: 300 });
    tickInSteps(f, 60_000);
    controller.pause();
    expect(controller.snapshot().phase).toBe("FOCUS_PAUSED");
    expect(controller.snapshot().remainingMs).toBe(240_000);
    f.advance(30_000);
    controller.resume();
    expect(controller.snapshot().record.paused_seconds).toBe(30);
    tickInSteps(f, 15_000);
    expect(controller.snapshot().remainingMs).toBe(225_000);
  });

  it("keeps the stopwatch running through a long foreground stall without giving goal credit", () => {
    const f = fixture(); const { controller } = f;
    controller.start({ ...DEFAULT_SESSION_CONFIG, mode: "stopwatch" });
    const snapshot = f.advance(30_000);
    expect(snapshot).toMatchObject({ phase: "FOCUS_ACTIVE", stopwatchElapsedMs: 30_000,
      record: { unverified_focus_seconds: 30, unverified_elapsed_seconds: 30, daily_active_seconds: {} } });
    expect(controller.drainEvents().some((event) => event.type === "SESSION_PAUSED")).toBe(false);
  });

  it("credits ordinary throttled background time and carries over an automatically started break", () => {
    const f = fixture(); const { controller } = f;
    controller.start({ ...DEFAULT_SESSION_CONFIG, mode: "custom", focusSeconds: 300, shortBreakSeconds: 60, focusCycles: 2, autoBreakStart: true, autoNextFocus: true });
    controller.setBackground(true);
    for (let i = 0; i < 4; i += 1) f.advance(60_000);
    const inBreak = f.advance(70_000);
    expect(inBreak).toMatchObject({ phase: "BREAK_ACTIVE", remainingMs: 50_000, record: { active_focus_seconds: 300, break_seconds: 10, unverified_elapsed_seconds: 0 } });
    expect(Object.values(inBreak.record.daily_active_seconds)).toEqual([300]);
    const next = f.advance(55_000);
    expect(next).toMatchObject({ phase: "FOCUS_ACTIVE", remainingMs: 295_000, record: { completed_focus_cycles: 1, break_seconds: 60 } });
    const events = controller.drainEvents();
    expect(events.filter((event) => event.type === "FOCUS_INTERVAL_COMPLETED")).toHaveLength(1);
    expect(events.filter((event) => event.type === "BREAK_COMPLETED")).toHaveLength(1);
  });

  it("reconciles suspended time without inventing extra cycles or moving a deadline past the first interval", () => {
    const f = fixture(); const { controller } = f;
    controller.start({ ...DEFAULT_SESSION_CONFIG, mode: "custom", focusSeconds: 300, focusCycles: 2, autoBreakStart: true });
    const startedAt = f.time().wall;
    controller.setBackground(true);
    controller.suspend();
    const snapshot = f.advance(0, 600_000);
    expect(snapshot).toMatchObject({ phase: "AWAITING_NEXT_INTERVAL", record: {
      completed_focus_cycles: 1, active_focus_seconds: 300, unverified_focus_seconds: 300,
      unverified_elapsed_seconds: 300, daily_active_seconds: {}, break_intervals: [],
    } });
    expect(snapshot.record.focus_intervals[0].ended_at).toBe(startedAt + 300_000);
    expect(controller.setBackground(false).phase).toBe("AWAITING_NEXT_INTERVAL");
    expect(controller.drainEvents().filter((event) => event.type === "FOCUS_INTERVAL_COMPLETED")).toHaveLength(1);
  });

  it("uses monotonic time for unexplained foreground wall-clock changes", () => {
    const f = fixture(); const { controller } = f;
    controller.start({ ...DEFAULT_SESSION_CONFIG, mode: "stopwatch" });
    expect(f.advance(1_000, 3_600_000)).toMatchObject({ stopwatchElapsedMs: 1_000, record: { unverified_focus_seconds: 1 } });
    expect(f.advance(1_000, -3_600_000)).toMatchObject({ stopwatchElapsedMs: 2_000, phase: "FOCUS_ACTIVE" });
  });

  it("supports stopwatch without countdown completion events", () => {
    const f = fixture(); const { controller } = f;
    controller.start({ ...DEFAULT_SESSION_CONFIG, mode: "stopwatch" });
    tickInSteps(f, 10_000);
    expect(controller.snapshot().remainingMs).toBeNull();
    expect(controller.snapshot().stopwatchElapsedMs).toBe(10_000);
    expect(controller.drainEvents().some((event) => event.type === "FOCUS_INTERVAL_COMPLETED")).toBe(false);
    controller.endEarly();
    expect(controller.snapshot().record.status).toBe("completed");
  });

  it("runs multiple cycles, schedules a long break at the configured frequency, and skips breaks without counting them completed", () => {
    const f = fixture(); const { controller } = f;
    controller.start({ ...DEFAULT_SESSION_CONFIG, mode: "custom", focusSeconds: 300, shortBreakSeconds: 60, longBreakSeconds: 300, focusCycles: 3, longBreakEvery: 2 });
    tickInSteps(f, 300_000);
    expect(controller.snapshot().phase).toBe("AWAITING_NEXT_INTERVAL");
    expect(controller.takeBreak()).toBe(true);
    expect(controller.snapshot().breakKind).toBe("short");
    controller.skipBreak();
    expect(controller.snapshot().record.break_intervals[0].status).toBe("skipped");
    controller.continueNext();
    tickInSteps(f, 300_000);
    expect(controller.snapshot().phase).toBe("AWAITING_NEXT_INTERVAL");
    expect(controller.takeBreak()).toBe(true);
    expect(controller.snapshot().breakKind).toBe("long");
  });

  it("lets the last planned focus interval finish without a final break", () => {
    const f = fixture(); const { controller } = f;
    controller.start({ ...DEFAULT_SESSION_CONFIG, mode: "custom", focusSeconds: 300, focusCycles: 1, autoBreakStart: true });
    tickInSteps(f, 300_000);
    expect(controller.snapshot().phase).toBe("COMPLETED");
    expect(controller.snapshot().record.break_intervals).toHaveLength(0);
  });

  it("supports manual breaks and ending early without marking an incomplete focus interval complete", () => {
    const f = fixture(); const { controller } = f;
    controller.start({ ...DEFAULT_SESSION_CONFIG, mode: "custom", focusSeconds: 300 });
    tickInSteps(f, 60_000);
    controller.takeBreak();
    expect(controller.snapshot().phase).toBe("BREAK_ACTIVE");
    tickInSteps(f, 300_000);
    expect(controller.snapshot().phase).toBe("AWAITING_NEXT_INTERVAL");
    controller.continueNext();
    f.advance(10_000);
    controller.endEarly();
    expect(controller.snapshot().record.status).toBe("ended-early");
    expect(controller.snapshot().record.completed_focus_cycles).toBe(0);
    expect(controller.snapshot().record.focus_intervals.every((interval) => interval.status !== "completed")).toBe(true);
  });

  it("cancels sessions distinctly and rejects invalid transitions", () => {
    const f = fixture(); const { controller } = f;
    expect(controller.pause()).toBe(false);
    expect(controller.continueNext()).toBe(false);
    controller.start();
    expect(controller.cancel()).toBe(true);
    expect(controller.snapshot().phase).toBe("CANCELLED");
    expect(controller.snapshot().record.status).toBe("cancelled");
    expect(controller.start()).toBe(true);
  });

  it("tracks local-date totals across midnight and is insensitive to wall-clock jumps for timer duration", () => {
    let mono = 0; let wall = new Date(2026, 5, 1, 23, 59, 59).getTime();
    const controller = new StudySessionController({ clock: { monoNow: () => mono, wallNow: () => wall } });
    controller.start({ ...DEFAULT_SESSION_CONFIG, mode: "stopwatch" });
    mono += 3000; wall += 3000; controller.tick();
    expect(Object.keys(controller.snapshot().record.daily_active_seconds)).toHaveLength(2);
    const activeBeforeClockChange = controller.snapshot().record.active_focus_seconds;
    mono += 1000; wall -= 60 * 60_000; controller.tick();
    expect(controller.snapshot().record.active_focus_seconds).toBe(activeBeforeClockChange + 1);
    expect(Number.isFinite(calculateSessionStatistics(controller.snapshot().record).plannedCompletionPercent)).toBe(false);
  });

  it("separates camera and eye coverage across capture runs and focus intervals", () => {
    const f = fixture();
    const c = f.controller;
    c.start({ ...DEFAULT_SESSION_CONFIG, mode: "stopwatch" });
    c.setMonitoringExpected(true);
    const face = { status: "face-detected", quality: "usable", eyePoseUsable: true };
    const observe = (result = face, eyeUsable = true, frameAt = f.time().mono) =>
      c.recordMonitoringObservation(result, { frameAt, frameAgeMs: 0, eyeUsable, epoch: c.cameraConsentEpoch });
    observe();
    f.advance(500);
    observe();
    expect(observe()).toBe(false);
    c.pause();
    f.advance(3000);
    c.resume();
    expect(observe(face, true, 500)).toBe(false);
    observe({ status: "no-face" }, false);
    f.advance(400);
    observe({ status: "no-face" }, false);
    c.takeBreak();
    f.advance(4000);
    c.skipBreak();
    c.continueNext();
    observe();
    f.advance(500);
    observe();
    c.recordExpressionObservation("neutral");
    c.clearMonitoringContinuity();
    f.advance(400);
    observe();
    f.advance(500);
    observe();
    c.suspend();
    f.advance(8000);
    expect(observe(face, true, f.time().mono - 50)).toBe(false);
    c.endEarly();
    const { summary, record } = c.snapshot();
    expect(record.focus_intervals).toHaveLength(2);
    expect(summary.validEyeMonitoringSeconds).toBeCloseTo(1.5);
    expect(summary.facePresentSeconds).toBeCloseTo(1.5);
    expect(summary.validMonitoringSeconds).toBeCloseTo(1.9);
    expect(summary.monitoringEligibleSeconds).toBeCloseTo(2.3);
    expect(summary.monitoringInterruptedSeconds).toBeCloseTo(0.4);
    expect(summary.unverifiedFocusSeconds).toBeCloseTo(8);
    expect(summary.expressionObservationCount).toBe(1);
    expect(summary.eyeMonitoringCoveragePercent).toBeLessThan(summary.monitoringCoveragePercent);
    expect(calculateSessionStatistics(record)).toEqual(summary);
    c.start({ mode: "stopwatch" });
    expect(c.snapshot().summary).toMatchObject({ validMonitoringSeconds: 0, monitoringEligibleSeconds: 0, expressionObservationCount: 0 });
  });

  it("returns unavailable coverage ratios when there is no eligible time", () => {
    const record = createStudySessionRecord({ ...DEFAULT_SESSION_CONFIG, mode: "stopwatch" }, { id: "test", createdAt: 0, startedAt: 0 });
    expect(calculateSessionStatistics(record)).toMatchObject({ plannedCompletionPercent: null, monitoringCoveragePercent: null, eyeMonitoringCoveragePercent: null });
  });
});
