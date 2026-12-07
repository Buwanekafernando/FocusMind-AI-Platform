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
    for (let timestamp = 7400; timestamp <= 9000; timestamp += 200) act(() => result.current.observe(observation(timestamp, 0.08)));
    expect(result.current).toMatchObject({ status: "calibrated", calibration: { mode: "open-and-closed", closedBaseline: expect.any(Number) } });

    act(() => result.current.start());
    act(() => result.current.observe({ ...observation(10000), status: "no-face", faceCount: 0 }));
    expect(result.current).toMatchObject({ status: "calibrated", stage: "idle" });
    act(() => result.current.reset());
    expect(result.current.status).toBe("not-calibrated");
  });

  it("rejects a baseline with too few valid observations", () => {
    const { result } = renderHook(() => useEyeCalibration({ sessionId: "s3", sessionActive: true, cameraEnabled: true }));
    act(() => result.current.start());
    act(() => result.current.observe(observation(1000)));
    act(() => result.current.observe(observation(7000)));
    expect(result.current).toMatchObject({ status: "rejected", stage: "failed" });
  });
});
