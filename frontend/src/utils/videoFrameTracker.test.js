import { describe, expect, it, vi } from "vitest";
import { trackVideoFrames } from "./videoFrameTracker";

describe("video frame freshness", () => {
  it("consumes each presented frame once and retains its actual observation time", () => {
    let deliver;
    const video = {
      readyState: 2,
      requestVideoFrameCallback: vi.fn((callback) => { deliver = callback; return 4; }),
      cancelVideoFrameCallback: vi.fn(),
    };
    const frames = trackVideoFrames(video);
    expect(frames.take(99)).toBeNull();
    deliver(100, { presentedFrames: 7, mediaTime: 0.2 });
    expect(frames.take(120)).toMatchObject({ identity: 7, at: 100, source: "presented frame" });
    expect(frames.take(300)).toBeNull();
    deliver(500, { presentedFrames: 8, mediaTime: 0.6 });
    expect(frames.take(510)).toMatchObject({ identity: 8, at: 500 });
    frames.stop();
    expect(video.cancelVideoFrameCallback).toHaveBeenCalledWith(4);
    expect(frames.take(550)).toBeNull();
  });

  it("rejects a stalled or rewound video clock in browsers without the frame callback", () => {
    const video = { readyState: 2, currentTime: 0 };
    const frames = trackVideoFrames(video);
    expect(frames.take(10)).toMatchObject({ source: "video time", identity: 0, at: 10 });
    expect(frames.take(5000)).toBeNull();
    video.currentTime = 0.2;
    expect(frames.take(5100)).toMatchObject({ identity: 0.2 });
    video.currentTime = 0.1;
    expect(frames.take(5200)).toBeNull();
  });

  it("requires evidence of decoding when production disables clock-only fallback", () => {
    const video = { readyState: 2, currentTime: 0.2 };
    const frames = trackVideoFrames(video, { allowClockFallback: false });
    expect(frames.take(200)).toBeNull();
    video.getVideoPlaybackQuality = () => ({ totalVideoFrames: 10 });
    expect(frames.take(300)).toMatchObject({ source: "decoded frame count" });
    video.currentTime = 0.5;
    expect(frames.take(500)).toBeNull();
    expect(frames.take(500, { requirePresentedFrame: true })).toBeNull();
  });
});
