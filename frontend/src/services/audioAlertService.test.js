import { describe, expect, it, vi } from "vitest";
import { AudioAlertService } from "./audioAlertService";

class FakeAudioContext {
  constructor() { this.state = "suspended"; this.currentTime = 0; this.destination = {}; this.oscillators = []; this.gains = []; }
  async resume() { this.state = "running"; }
  async close() { this.state = "closed"; }
  createOscillator() {
    const oscillator = { frequency: { setValueAtTime: vi.fn() }, connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), addEventListener: vi.fn((_, listener) => { oscillator.onEnded = listener; }) };
    this.oscillators.push(oscillator);
    return oscillator;
  }
  createGain() {
    const gain = { gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn(), disconnect: vi.fn() };
    this.gains.push(gain);
    return gain;
  }
}

describe("local audio alert", () => {
  it("requires explicit enablement and schedules one bounded repeating alarm", async () => {
    const audio = new AudioAlertService({ AudioContextConstructor: FakeAudioContext });
    expect(await audio.play("event-1")).toBe(false);
    await audio.enable();
    audio.setVolume(0.08);
    expect(await audio.play("event-1")).toBe(true);
    const [oscillator] = audio.context.oscillators;
    expect(oscillator.frequency.setValueAtTime).toHaveBeenNthCalledWith(1, 660, 0);
    expect(oscillator.frequency.setValueAtTime).toHaveBeenNthCalledWith(2, 825, 0.8);
    expect(oscillator.stop).toHaveBeenCalledWith(15);
    audio.setVolume(0.21);
    expect(audio.context.gains[1].gain.setValueAtTime).toHaveBeenLastCalledWith(0.21, 0);
    expect(await audio.play("event-2")).toBe(false);
    audio.stopDrowsiness();
    expect(oscillator.disconnect).toHaveBeenCalledOnce();
    expect(await audio.play("event-1")).toBe(false);
    expect(await audio.play("event-2")).toBe(true);
  });

  it("previews the same alarm pattern and mutes current and future playback", async () => {
    const audio = new AudioAlertService({ AudioContextConstructor: FakeAudioContext });
    await audio.enable();
    expect(await audio.play(null, { kind: "test" })).toBe(true);
    const [preview] = audio.context.oscillators;
    expect(preview.frequency.setValueAtTime).toHaveBeenNthCalledWith(2, 825, 0.8);
    expect(preview.stop).toHaveBeenCalledWith(2.4);
    expect(await audio.play("live")).toBe(true);
    expect(preview.disconnect).toHaveBeenCalledOnce();
    const live = audio.context.oscillators[1];
    audio.disable();
    expect(live.disconnect).toHaveBeenCalledOnce();
    expect(await audio.play("muted")).toBe(false);
    await audio.enable();
    audio.setVolume(0);
    expect(await audio.play("zero-volume")).toBe(false);
  });

  it("reports a suspended context or playback error and allows retry", async () => {
    const audio = new AudioAlertService({ AudioContextConstructor: FakeAudioContext });
    await audio.enable();
    audio.context.state = "suspended";
    await expect(audio.play("event")).rejects.toThrow(/suspended/);
    await audio.enable();
    const create = audio.context.createOscillator.bind(audio.context);
    vi.spyOn(audio.context, "createOscillator").mockImplementationOnce(() => {
      const oscillator = create();
      oscillator.start.mockImplementation(() => { throw new Error("output device failed"); });
      return oscillator;
    });
    await expect(audio.play("event")).rejects.toThrow("output device failed");
    expect(audio.playing.size).toBe(0);
    expect(await audio.play("event")).toBe(true);
  });

  it("handles unsupported audio without attempting playback", async () => {
    const audio = new AudioAlertService({ AudioContextConstructor: null });
    await expect(audio.enable()).rejects.toThrow(/not supported/i);
    expect(await audio.play("event")).toBe(false);
  });

  it("plays a short timer completion tone through the shared service", async () => {
    const audio = new AudioAlertService({ AudioContextConstructor: FakeAudioContext });
    await audio.enable();
    expect(await audio.play("drowsy-1")).toBe(true);
    audio.context.oscillators[0].onEnded();
    expect(await audio.playTimer("timer-1")).toBe(true);
    expect(audio.context.oscillators).toHaveLength(2);
    expect(audio.context.oscillators[1].stop).toHaveBeenCalledWith(0.28);
    await audio.close();
  });
});
