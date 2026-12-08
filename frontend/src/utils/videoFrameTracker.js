/** Track the decoded frame independently of the inference loop's clock. */
export function trackVideoFrames(video) {
  let latest = null;
  let consumed = null;
  let callbackId;
  let stopped = false;
  const supportsFrameCallback = typeof video.requestVideoFrameCallback === "function";

  const onFrame = (now, { presentedFrames, mediaTime }) => {
    if (stopped) return;
    latest = { identity: presentedFrames, mediaTime, at: now, source: "presented frame" };
    callbackId = video.requestVideoFrameCallback(onFrame);
  };
  if (supportsFrameCallback) callbackId = video.requestVideoFrameCallback(onFrame);

  return {
    take(now = performance.now()) {
      if (stopped || video.readyState < 2) return null;
      const frame = supportsFrameCallback
        ? latest
        : { identity: video.currentTime, mediaTime: video.currentTime, at: now, source: "video time" };
      if (!frame || !Number.isFinite(frame.identity) || (consumed !== null && frame.identity <= consumed)) return null;
      consumed = frame.identity;
      return frame;
    },
    stop() {
      stopped = true;
      if (callbackId !== undefined) video.cancelVideoFrameCallback(callbackId);
    },
  };
}
