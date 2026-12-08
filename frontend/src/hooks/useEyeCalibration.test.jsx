import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import useEyeCalibration from "./useEyeCalibration";

const eye = (ear, offset = 0) => {
  const vertical = ear * 1.5;
  return [{ x: offset, y: 0 }, { x: offset + 1, y: -vertical }, { x: offset + 2, y: -vertical }, { x: offset + 3, y: 0 }, { x: offset + 2, y: vertical }, { x: offset + 1, y: vertical }];
};
const observation = (timestamp, ear = 0.3) => ({
  timestamp, status: "face-detected", faceCount: 1, detectionConfidence: 0.95, quality: "usable",
  landmarks: { leftEye: eye(ear), rightEye: eye(ear, 10) },
});

describe("personal calibration workflow", () => {
  it("collects open and natural observations and supports open-only calibration", () => {
    const { result } = renderHook(() => useEyeCalibration({ sessionId: "s1", sessionActive: true, cameraEnabled: true }));
    act(() => expect(result.current.start()).toBe(true));
    for (let timestamp = 0; timestamp <= 5000; timestamp += 200) act(() => result.current.observe(observation(timestamp)));
    expect(result.current.stage).toBe("natural");
    for (let timestamp = 5500; timestamp <= 7000; timestamp += 500) act(() => result.current.observe(observation(timestamp, timestamp === 6000 ? 0.08 : 0.3)));
    expect(result.current.stage).toBe("choose-closed");
    act(() => expect(result.current.finishOpenOnly()).toBe(true));
    expect(result.current).toMatchObject({ status: "calibrated", stage: "complete", calibration: { valid: true, mode: "open-relative" } });
    expect(result.current.calibration.threshold).toBeCloseTo(0.216);
  });

  it("accepts an optional closed-eye sample and rejects unsafe-quality interruptions", () => {
    const { result } = renderHook(() => useEyeCalibration({ sessionId: "s2", sessionActive: true, cameraEnabled: true }));
    act(() => result.current.start());
    for (let timestamp = 0; timestamp <= 5000; timestamp += 200) act(() => result.current.observe(observation(timestamp)));
    for (let timestamp = 5200; timestamp <= 7200; timestamp += 200) act(() => result.current.observe(observation(timestamp)));
    act(() => expect(result.current.collectClosed()).toBe(true));
    for (let timestamp = 7400; timestamp <= 9400; timestamp += 200) act(() => result.current.observe(observation(timestamp, 0.08)));
    expect(result.current).toMatchObject({ status: "calibrated", calibration: { mode: "open-and-closed", closedBaseline: expect.any(Number) } });

    act(() => result.current.start());
    act(() => result.current.observe({ ...observation(10000), status: "no-face", faceCount: 0 }));
    expect(result.current).toMatchObject({ status: "calibrated", stage: "idle" });
    act(() => result.current.reset());
    expect(result.current.status).toBe("not-calibrated");
  });

  it("reports overlapping closed-eye geometry from the Phase 6.2 report", () => {
    const { result } = renderHook(() => useEyeCalibration({ sessionId: "overlap", sessionActive: true, cameraEnabled: true }));
    act(() => result.current.start());
    for (let timestamp = 0; timestamp <= 7200; timestamp += 200) act(() => result.current.observe(observation(timestamp, 0.275)));
    act(() => result.current.collectClosed());
    for (let timestamp = 7400; timestamp <= 9400; timestamp += 200) {
      act(() => result.current.observe({
        ...observation(timestamp), landmarks: { leftEye: eye(0.292), rightEye: eye(0.280, 10) },
      }));
    }
    expect(result.current).toMatchObject({
      status: "calibrated", stage: "complete", calibration: { mode: "open-relative" },
      closedAttempt: { valid: false }, sampleCounts: { closed: 9 },
    });
    expect(result.current.closedAttempt.eyes.left.closedBaseline).toBeCloseTo(0.292);
    expect(result.current.closedAttempt.eyes.right.closedBaseline).toBeCloseTo(0.280);
    expect(result.current.message).toMatch(/closed-observations-not-separated/);
    expect(result.current.calibration.thresholds.left).toBeCloseTo(0.198);
  });

  it("records unusable closed geometry separately from separation failure", () => {
    const { result } = renderHook(() => useEyeCalibration({ sessionId: "geometry", sessionActive: true, cameraEnabled: true }));
    act(() => result.current.start());
    for (let timestamp = 0; timestamp <= 7200; timestamp += 200) act(() => result.current.observe(observation(timestamp)));
    act(() => result.current.collectClosed());
    for (let timestamp = 7400; timestamp <= 9400; timestamp += 200) {
      act(() => result.current.observe({ ...observation(timestamp), landmarks: null }));
    }
    expect(result.current).toMatchObject({ rejected: { "missing-landmarks": 11 }, sampleCounts: { closed: 0 } });
    expect(result.current.message).toMatch(/insufficient-closed-observations/);
  });

  it("rejects a baseline with too few valid observations", () => {
    const { result } = renderHook(() => useEyeCalibration({ sessionId: "s3", sessionActive: true, cameraEnabled: true }));
    act(() => result.current.start());
    act(() => result.current.observe(observation(1000)));
    act(() => result.current.observe(observation(7000)));
    expect(result.current).toMatchObject({ status: "rejected", stage: "failed" });
  });
});
