import { describe, expect, it } from "vitest";
import { createMonitoringAvailability } from "./monitoringAvailability";

describe("session monitoring availability", () => {
  it("counts validated adjacent observations only and excludes suspended time", () => {
    const availability = createMonitoringAvailability("study-1");
    availability.sample(0, false);
    availability.sample(200, true);
    expect(availability.sample(400, true)).toEqual({ sessionId: "study-1", available: true, validMs: 200, interruptedMs: 200 });
    availability.sample(1400, true);
    availability.suspend();
    availability.sample(40000, false);
    expect(availability.sample(40200, false)).toEqual({ sessionId: "study-1", available: false, validMs: 200, interruptedMs: 1400 });
  });
});
