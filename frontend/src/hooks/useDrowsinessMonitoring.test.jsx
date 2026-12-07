import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import useDrowsinessMonitoring from "./useDrowsinessMonitoring";

function observation(timestamp, ear) {
  const height = ear * 1.5;
  const eye = (x) => [
    { x, y: 0 }, { x: x + 1, y: -height }, { x: x + 2, y: -height },
    { x: x + 3, y: 0 }, { x: x + 2, y: height }, { x: x + 1, y: height },
  ];
  return {
    timestamp, status: "face-detected", faceCount: 1, detectionConfidence: 0.95, quality: "usable",
    landmarks: { leftEye: eye(0), rightEye: eye(10) },
  };
}

function activateAlarm() {
  const onAlertEvent = vi.fn();
  const onAlarmEnd = vi.fn();
  const props = { sessionActive: true, cameraEnabled: true, sessionId: "session", onAlertEvent, onAlarmEnd };
  const hook = renderHook(useDrowsinessMonitoring, { initialProps: props });
  act(() => {
    for (let time = 0; time <= 6200; time += 200) {
      hook.result.current.observe(observation(time, time < 1200 ? 0.3 : 0.08));
    }
  });
  expect(onAlertEvent).toHaveBeenCalledOnce();
  expect(hook.result.current.alarm).toBeTruthy();
  return { ...hook, props };
}

describe("eye alarm lifecycle", () => {
  afterEach(() => vi.useRealTimers());

  it("stops a live alarm when the next valid sample shows reopening", () => {
    const { result, props } = activateAlarm();
    act(() => result.current.observe(observation(6400, 0.21)));
    expect(props.onAlarmEnd).toHaveBeenCalledOnce();
    expect(result.current).toMatchObject({ alarm: null, closureDurationMs: 0, eyeState: "open" });
  });

  it("stops a live alarm when observations stop arriving", () => {
    vi.useFakeTimers();
    const { result, props } = activateAlarm();
    act(() => vi.advanceTimersByTime(750));
    expect(props.onAlarmEnd).toHaveBeenCalledOnce();
    expect(result.current).toMatchObject({ alarm: null, closureDurationMs: 0, monitoringQuality: "observation-gap" });
  });

  it.each(["cameraEnabled", "sessionActive"])("clears the alarm on %s shutdown", (key) => {
    const { result, rerender, props } = activateAlarm();
    rerender({ ...props, [key]: false });
    expect(props.onAlarmEnd).toHaveBeenCalledWith({ includeTest: true });
    expect(result.current).toMatchObject({ alarm: null, closureDurationMs: 0, monitoringAvailability: "inactive" });
  });
});
