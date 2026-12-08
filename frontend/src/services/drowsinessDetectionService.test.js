import { describe, expect, it } from "vitest";
import { DrowsinessDetectionService, classifyEyeState } from "./drowsinessDetectionService";

const eye = (ear, offset = 0) => {
  const vertical = ear * 1.5;
  return [{ x: offset, y: 0 }, { x: offset + 1, y: -vertical }, { x: offset + 2, y: -vertical }, { x: offset + 3, y: 0 }, { x: offset + 2, y: vertical }, { x: offset + 1, y: vertical }];
};
const landmarks = (ear) => ({
  leftEye: eye(ear), rightEye: eye(ear, 10), mouth: Array.from({ length: 20 }, (_, index) => ({ x: index, y: 0 })).map((point, index) => ({ ...point, ...(index === 12 ? { x: 0 } : {}), ...(index === 16 ? { x: 4 } : {}), ...(index === 13 ? { x: 1, y: -0.2 } : {}), ...(index === 14 ? { x: 2, y: -0.2 } : {}), ...(index === 15 ? { x: 3, y: -0.2 } : {}), ...(index === 17 ? { x: 3, y: 0.2 } : {}), ...(index === 18 ? { x: 2, y: 0.2 } : {}), ...(index === 19 ? { x: 1, y: 0.2 } : {}) })),
});
const face = (timestamp, ear = 0.3) => ({ timestamp, status: "face-detected", faceCount: 1, detectionConfidence: 0.95, quality: "usable", landmarks: landmarks(ear) });
const feedRange = (service, from, to, ear) => {
  let output;
  for (let timestamp = from; timestamp <= to; timestamp += 200) output = service.observe(face(timestamp, ear));
  return output;
};

describe("drowsiness state service", () => {
  it("classifies both eyes independently and does not treat a unilateral wink as bilateral closure", () => {
    expect(classifyEyeState({ valid: true, left: 0.08, right: 0.09, combined: 0.085 }, 0.2)).toBe("closed");
    expect(classifyEyeState({ valid: true, left: 0.08, right: 0.3, combined: 0.19 }, 0.2)).toBe("uncertain");
    expect(classifyEyeState({ valid: true, left: 0.3, right: 0.29, combined: 0.295 }, 0.2)).toBe("open");
  });

  it("does not alarm for open eyes or brief closures and detects one sustained event", () => {
    const service = new DrowsinessDetectionService({ sessionId: "synthetic-session" });
    feedRange(service, 0, 1000, 0.3);
    feedRange(service, 1200, 1600, 0.08);
    feedRange(service, 1800, 2600, 0.3);
    expect(service.snapshot().events).toHaveLength(0);
    feedRange(service, 2800, 5200, 0.08);
    expect(service.snapshot().events).toHaveLength(0);
    feedRange(service, 5400, 7600, 0.08);
    expect(service.snapshot().alarm).toBeNull();
    const output = service.observe(face(7800, 0.08));
    expect(output.alarm?.closureDurationMs).toBe(5000);
    expect(output.events).toHaveLength(1);
    expect(service.observe(face(8000, 0.08)).events).toHaveLength(1);
    expect(output.drowsinessState).toMatch(/potential-drowsiness|repeated-drowsiness/);
    expect(output.events[0]).toMatchObject({ sessionId: "synthetic-session", leftEarMean: expect.any(Number), rightEarMean: expect.any(Number) });
    expect(service.observe(face(8200, 0.21))).toMatchObject({
      drowsinessState: "recovering", eyeState: "open", alarm: null, closureDurationMs: 0,
    });
    feedRange(service, 8400, 9400, 0.3);
    expect(service.snapshot().events[0].recoveryTimestamp).toBeGreaterThan(0);
    expect(service.snapshot().drowsinessState).toBe("eyes-open");
  });

  it("suspends closure tracking after an unsupported gap, invalid landmarks, no face or multiple faces", () => {
    const service = new DrowsinessDetectionService();
    feedRange(service, 0, 1000, 0.3);
    feedRange(service, 1200, 1800, 0.08);
    const gap = service.observe(face(2800, 0.08));
    expect(gap.monitoringAvailability).toBe("limited");
    expect(gap.drowsinessState).toBe("monitoring-limited");
    const absent = service.observe({ timestamp: 3000, status: "no-face", faceCount: 0 });
    expect(absent.monitoringAvailability).toBe("unavailable");
    expect(absent.eyeState).toBe("unavailable");
    const multi = service.observe({ timestamp: 3200, status: "multiple-faces", faceCount: 2 });
    expect(multi.monitoringAvailability).toBe("unavailable");
  });

  it("requires sufficient real observation cadence before closure classification", () => {
    const service = new DrowsinessDetectionService();
    for (const timestamp of [0, 800, 1600, 2400, 3200, 4000]) service.observe(face(timestamp, 0.08));
    expect(service.snapshot().monitoringAvailability).toBe("limited");
    expect(service.snapshot().events).toHaveLength(0);
  });

  it("requires 68-point eye groups and never treats malformed landmarks as closed", () => {
    const service = new DrowsinessDetectionService();
    const output = service.observe({ ...face(1000, 0.05), landmarks: { ...landmarks(0.05), leftEye: [{ x: NaN, y: 1 }] } });
    expect(output.monitoringAvailability).toBe("unavailable");
    expect(output.eyeState).toBe("unavailable");
    expect(output.events).toHaveLength(0);
  });

  it("counts repeated prolonged events within the configured rolling window", () => {
    const service = new DrowsinessDetectionService();
    let clock = 0;
    feedRange(service, clock, clock + 1000, 0.3); clock += 1200;
    for (let index = 0; index < 3; index += 1) {
      feedRange(service, clock, clock + 5000, 0.08); clock += 5200;
      feedRange(service, clock, clock + 1200, 0.3); clock += 1400;
    }
    const output = service.snapshot();
    expect(output.events.length).toBeGreaterThanOrEqual(3);
    expect(output.repeatedEventCount).toBeGreaterThanOrEqual(3);
  });

  it.each([
    ["missing face", { status: "no-face", faceCount: 0 }],
    ["multiple faces", { status: "multiple-faces", faceCount: 2 }],
    ["looking away", { eyePoseUsable: false }],
    ["invalid eyes", { landmarks: null }],
  ])("clears an active alarm on %s and requires a fresh closure", (_name, override) => {
    const service = new DrowsinessDetectionService();
    feedRange(service, 0, 1000, 0.3);
    expect(feedRange(service, 1200, 6200, 0.08).alarm).toBeTruthy();
    expect(service.observe({ ...face(6400, 0.08), ...override })).toMatchObject({
      alarm: null, closureDurationMs: 0, eyeState: "unavailable",
    });
    expect(feedRange(service, 6600, 11600, 0.08).events).toHaveLength(1);
  });

  it("uses the personal threshold and discards closure time if it changes", () => {
    const service = new DrowsinessDetectionService();
    feedRange(service, 0, 1000, 0.3);
    feedRange(service, 1200, 6000, 0.18);
    expect(service.observe(face(6200, 0.18), { threshold: 0.17 })).toMatchObject({
      closureDurationMs: 0, alarm: null, earThreshold: 0.17,
    });
    for (let timestamp = 6400; timestamp <= 7400; timestamp += 200) {
      service.observe(face(timestamp, 0.18), { threshold: 0.17 });
    }
    expect(service.snapshot()).toMatchObject({ eyeState: "open", events: [] });
  });

  it("uses independent eye thresholds and leaves a unilateral result unavailable", () => {
    const service = new DrowsinessDetectionService();
    const settings = { thresholds: { left: 0.24, right: 0.16 } };
    for (let timestamp = 0; timestamp <= 6200; timestamp += 200) {
      service.observe(face(timestamp, 0.19), settings);
    }
    expect(service.snapshot()).toMatchObject({ eyeState: "unavailable", closureDurationMs: 0, alarm: null });
  });

  it("drops a late or duplicate observation even while an alarm is active", () => {
    const service = new DrowsinessDetectionService();
    feedRange(service, 0, 1000, 0.3);
    expect(feedRange(service, 1200, 6200, 0.08).alarm).toBeTruthy();
    expect(service.observe(face(6400, 0.08), { frameAgeMs: 750 })).toMatchObject({
      alarm: null, monitoringQuality: "stale-observation", closureDurationMs: 0,
    });
    service.observe(face(6600, 0.08));
    expect(service.observe(face(6600, 0.08))).toMatchObject({
      alarm: null, monitoringQuality: "invalid-observation-time",
    });
  });

  it("dismisses one closure without rearming until the user reopens their eyes", () => {
    const service = new DrowsinessDetectionService();
    feedRange(service, 0, 1000, 0.3);
    const { alarm } = feedRange(service, 1200, 6200, 0.08);
    expect(service.dismissEvent(alarm.id).alarm).toBeNull();
    expect(feedRange(service, 6400, 8000, 0.08)).toMatchObject({ alarm: null, event: null });
    feedRange(service, 8200, 8600, 0.3);
    expect(feedRange(service, 8800, 13800, 0.08).alarm?.id).not.toBe(alarm.id);
  });

  it("pauses without counting missing time and preserves only summary data", () => {
    const service = new DrowsinessDetectionService({ sessionId: "s1" });
    feedRange(service, 0, 1000, 0.3);
    const before = service.snapshot().validEyeMonitoringDurationMs;
    service.pause();
    const paused = service.observe(face(6000, 0.08));
    expect(paused.monitoringAvailability).toBe("inactive");
    expect(service.summary().validEyeMonitoringDurationMs).toBe(before);
  });
});
