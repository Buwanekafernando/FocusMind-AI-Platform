import { DROWSINESS_CONFIG as config } from "../config/drowsinessConfig";

// Chromium exposes a track reader on Window. A one-frame queue prevents catch-up processing.
export function readTrackFrames(track, onFrame, onGap, onEnded) {
  if (typeof window.MediaStreamTrackProcessor !== "function") return null;
  let reader;
  try {
    reader = new window.MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader();
  } catch {
    return null;
  }

  let cancelled = false;
  let previousCapture = -Infinity;
  let previousDelivery = -Infinity;
  let previousSample = -Infinity;
  let earliestOffset = Infinity;
  void (async () => {
    try {
      while (!cancelled) {
        const { done, value } = await reader.read();
        if (done) break;
        try {
          if (cancelled) break;
          const at = performance.now();
          const capture = value.timestamp / 1000;
          if (!Number.isFinite(capture) || capture <= previousCapture) continue;
          const captureGap = capture - previousCapture;
          const deliveryGap = at - previousDelivery;
          const offset = at - capture;
          earliestOffset = Math.min(earliestOffset, offset);
          previousCapture = capture;
          previousDelivery = at;
          if (deliveryGap >= config.maximumObservationGapMs || captureGap >= config.maximumObservationGapMs) {
            earliestOffset = offset;
            onGap();
            continue;
          }
          if (offset - earliestOffset >= config.maximumObservationGapMs) {
            onGap();
            continue;
          }
          if (at - previousSample < config.targetLandmarkIntervalMs) continue;
          previousSample = at;
          onFrame(value, { at, ageMs: offset - earliestOffset, source: "camera track" });
        } finally {
          value.close();
        }
      }
    } catch {
      // The watchdog and compositor fallback can continue if the reader fails.
    } finally {
      reader.releaseLock();
      if (!cancelled) {
        onGap();
        onEnded();
      }
    }
  })();

  return () => {
    cancelled = true;
    void reader.cancel().catch(() => {});
  };
}
