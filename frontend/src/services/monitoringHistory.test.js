import { describe, expect, it } from "vitest";
import { MonitoringHistoryCollector } from "./monitoringHistory";

const frame = (timestamp) => ({ timestamp, status: "face-detected" });
const fresh = { frameAgeMs: 20 };
const open = { monitoringAvailability: "available", eyeState: "open" };
const closed = (length, alert = false) => ({ ...open, eyeState: "closed",
  closureDurationMs: length, event: alert ? { closureDurationMs: length } : null });
const unvalidated = { monitoringAvailability: "limited" };
const record = (end = 130000) => ({ ended_at: end, timer_spans: { spans: [{ kind: "focus", start_ms: 110000, end_ms: end }] } });

function closure(collector, start, end) {
  for (let time = start; time <= end; time += 250) {
    collector.observe(frame(time), fresh, closed(time - start, time - start === 5000));
  }
}

describe("optional monitoring history collection", () => {
  it("keeps one event per validated closure and ends at the last closed frame on reopening", () => {
    const collector = new MonitoringHistoryCollector("session", 2, 110000, 110000);
    collector.enable(110000);
    closure(collector, 111000, 117000);
    collector.observe(frame(117250), fresh, open);
    closure(collector, 118000, 123250);
    const history = collector.finish(record());
    expect(history.generation).toBe(2);
    expect(history.events.filter(({ kind }) => kind === "closure")).toEqual([
      { kind: "closure", start_ms: 111000, end_ms: 117000, alarm_at_ms: 116000, reason: "reopened" },
      { kind: "closure", start_ms: 118000, end_ms: 123250, alarm_at_ms: 123000, reason: "session-ended" },
    ]);
  });

  it("drops pre-consent events, stale frames, duplicates and ambiguous or short closures", () => {
    const collector = new MonitoringHistoryCollector("session", 3, 115000, 115000);
    collector.enable(115000);
    closure(collector, 110000, 115000);
    collector.observe(frame(115000), fresh, open);
    collector.observe(frame(115250), { frameAgeMs: 900 }, closed(5250, true));
    closure(collector, 116000, 117500);
    collector.observe(frame(117750), fresh, unvalidated);
    const history = collector.finish(record());
    expect(history.events.some(({ kind }) => kind === "closure")).toBe(false);
    expect(history.buckets.reduce((sum, row) => sum + row.eligible_ms, 0)).toBe(15000);
  });

  it("splits events on missing observations and never fills expression gaps with a category", () => {
    const collector = new MonitoringHistoryCollector("session", 1, 110000, 110000);
    collector.enable(110000);
    closure(collector, 110000, 115250);
    collector.expression("happy", 111000);
    collector.expression("neutral", 112000);
    collector.previousExpression = null;
    collector.expression("neutral", 118000);
    collector.observe({ status: "observation-gap", timestamp: 116000 });
    closure(collector, 118000, 123250);
    const { buckets, events } = collector.finish(record(123250));
    expect(events.map(({ kind, end_ms }) => [kind, end_ms])).toEqual([
      ["closure", 115250], ["interruption", 118000], ["closure", 123250],
    ]);
    expect(buckets.reduce((sum, bucket) => sum + bucket.expression_ms, 0)).toBe(1000);
    expect(buckets[0].expressions).toEqual({ happy: 1, neutral: 2 });
  });
});
