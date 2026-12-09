/** Track the decoded frame independently of the inference loop's clock. */
export function trackVideoFrames(video, { allowClockFallback = true } = {}) {
  let latest = null;
  let consumed = null;
  let consumedMediaTime = -Infinity;
  let callbackId;
  let stopped = false;
  const supportsFrameCallback = typeof video.requestVideoFrameCallback === "function";

  const onFrame = (now, { presentedFrames, mediaTime, captureTime }) => {
    if (stopped) return;
    latest = { identity: presentedFrames, mediaTime, at: Number.isFinite(captureTime) && captureTime <= now ? captureTime : now, source: "presented frame" };
    callbackId = video.requestVideoFrameCallback(onFrame);
  };
  if (supportsFrameCallback) callbackId = video.requestVideoFrameCallback(onFrame);

  return {
    take(now = performance.now(), { requirePresentedFrame = false } = {}) {
      if (stopped || video.readyState < 2 || (requirePresentedFrame && !supportsFrameCallback)) return null;
      const frameCount = supportsFrameCallback ? null : video.getVideoPlaybackQuality?.()?.totalVideoFrames;
      const fallback = Number.isFinite(frameCount)
        ? { identity: frameCount, mediaTime: video.currentTime, at: now, source: "decoded frame count" }
        : allowClockFallback ? { identity: video.currentTime, mediaTime: video.currentTime, at: now, source: "video time" } : null;
      const frame = supportsFrameCallback ? latest : fallback;
      if (!frame || !Number.isFinite(frame.identity) || (consumed !== null && frame.identity <= consumed)) return null;
      if (!Number.isFinite(frame.mediaTime) || frame.mediaTime <= consumedMediaTime) return null;
      consumed = frame.identity;
      consumedMediaTime = frame.mediaTime;
      return frame;
    },
    discard() { latest = null; },
    stop() {
      stopped = true;
      if (callbackId !== undefined) video.cancelVideoFrameCallback(callbackId);
    },
  };
}
