import { afterEach, describe, expect, it, vi } from "vitest";
import { readTrackFrames } from "./readTrackFrames";

describe("background track reader", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("uses one frame of buffering, rejects duplicates and gaps, and closes every frame", async () => {
    let input;
    const cancel = vi.fn();
    const processor = vi.fn(function () {
      this.readable = new ReadableStream({ start(controller) { input = controller; }, cancel });
    });
    vi.stubGlobal("MediaStreamTrackProcessor", processor);
    const track = {};
    const onFrame = vi.fn();
    const onGap = vi.fn();
    const onEnded = vi.fn();
    const stop = readTrackFrames(track, onFrame, onGap, onEnded);
    expect(processor).toHaveBeenCalledWith({ track, maxBufferSize: 1 });
    const deliver = async (timestamp) => {
      const close = vi.fn();
      input.enqueue({ timestamp, close });
      await Promise.resolve();
      expect(close).toHaveBeenCalledOnce();
    };
    await deliver(1000);
    await deliver(101000);
    await deliver(101000);
    await deliver(1001000);
    expect(onFrame).toHaveBeenCalledOnce();
    expect(onGap).toHaveBeenCalledTimes(2);
    stop();
    await Promise.resolve();
    expect(cancel).toHaveBeenCalledOnce();
    expect(onEnded).not.toHaveBeenCalled();
  });

  it("returns no reader when the processor is unavailable", () => {
    vi.stubGlobal("MediaStreamTrackProcessor", undefined);
    expect(readTrackFrames({}, vi.fn(), vi.fn(), vi.fn())).toBeNull();
  });
});
