import { DROWSINESS_CONFIG } from "../config/drowsinessConfig";

export function createMonitoringAvailability(sessionId) {
  let lastAt = null;
  let lastValid = false;
  let validMs = 0;
  let interruptedMs = 0;
  return {
    sessionId,
    sample(at, valid) {
      if (lastAt !== null && at > lastAt) {
        const elapsed = at - lastAt;
        if (valid && lastValid && elapsed < DROWSINESS_CONFIG.maximumObservationGapMs) validMs += elapsed;
        else interruptedMs += elapsed;
      }
      if (lastAt === null || at > lastAt) {
        lastAt = at;
        lastValid = valid;
      }
      return { sessionId, available: lastValid, validMs, interruptedMs };
    },
    suspend() {
      lastAt = null;
      lastValid = false;
    },
  };
}
