import { DROWSINESS_CONFIG as config } from "../config/drowsinessConfig";
import { calculateEyeMetrics } from "../utils/eyeAspectRatio";
import { calculateMouthAspectRatio } from "../utils/mouthAspectRatio";
import { addEyeInterval, calculateEyeClosurePercentage } from "../utils/eyeClosurePercentage";
import { MONITORING_THRESHOLDS } from "../config/monitoringConfig";

export function eyeObservationRejection(result) {
  if (!Number.isFinite(result?.timestamp)) return "invalid-observation-time";
  if (result.status !== "face-detected") return result.quality ?? result.status ?? "unavailable";
  if (result.faceCount !== 1) return result.faceCount > 1 ? "multiple-faces" : "no-face";
  if (result.quality !== "usable") return result.quality ?? "unusable-face";
  // MediaPipe has already gated detection, presence, and tracking inside its task.
  if (result.source !== "mediapipe" && (!Number.isFinite(result.detectionConfidence)
      || result.detectionConfidence < MONITORING_THRESHOLDS.minimumFaceConfidence)) return "low-face-confidence";
  if (!result.landmarks) return "missing-landmarks";
  if (result.eyePoseUsable === false) return "face-angle";
  return null;
}

export function classifyEyeState(metrics, threshold, { left = threshold, right = threshold } = {}) {
  if (!metrics?.valid || !Number.isFinite(metrics.left) || !Number.isFinite(metrics.right)
    || !Number.isFinite(left) || !Number.isFinite(right)) return "uncertain";
  const leftClosed = metrics.left < left;
  const rightClosed = metrics.right < right;
  if (leftClosed !== rightClosed) return "uncertain";
  return leftClosed ? "closed" : "open";
}

const initialOutput = (status = "inactive") => ({
  monitoringAvailability: status,
  eyeState: "unavailable",
  drowsinessState: status === "inactive" ? "inactive" : status === "limited" ? "monitoring-limited" : "monitoring-unavailable",
  leftEar: null, rightEar: null, combinedEar: null, earThreshold: null, closureDurationMs: 0,
  eyeClosurePercentage: null, eyeWindowCoveragePercent: 0, observationFrequencyHz: 0,
  observationGapMs: null, monitoringQuality: status, mar: null, mouthIndicator: "unavailable",
  event: null, repeatedEventCount: 0, validEyeMonitoringDurationMs: 0,
  prolongedClosureEvents: 0, maximumClosureMs: 0,
});

export class DrowsinessDetectionService {
  constructor({ sessionId = null, settings = config } = {}) {
    this.settings = settings;
    this.reset(sessionId);
  }

  reset(sessionId = null) {
    this.sessionId = sessionId;
    this.paused = false;
    this.lastValid = null;
    this.validTimes = [];
    this.intervals = [];
    this.events = [];
    this.openTimes = [];
    this.closureStart = null;
    this.closureSamples = [];
    this.eventForClosure = null;
    this.recoveryStart = null;
    this.mouthStart = null;
    this.validEyeMonitoringDurationMs = 0;
    this.unavailableMonitoringDurationMs = 0;
    this.lastUnavailableAt = null;
    this.maximumClosureMs = 0;
    this.rejectedObservations = {};
    this.output = initialOutput("inactive");
  }

  pause() {
    this.paused = true;
    this.lastValid = null;
    this.validTimes = [];
    this.closureStart = null;
    this.closureSamples = [];
    this.eventForClosure = null;
    this.recoveryStart = null;
    this.mouthStart = null;
    this.lastUnavailableAt = null;
    this.output = { ...this.output, monitoringAvailability: "inactive", eyeState: "unavailable", drowsinessState: "inactive", closureDurationMs: 0, observationFrequencyHz: 0, observationGapMs: null, monitoringQuality: "inactive", mar: null, mouthIndicator: "unavailable" };
    return this.snapshot();
  }

  resume() { this.paused = false; }

  markAlert(eventId, alertTriggered) {
    this.events = this.events.map((event) => event.id === eventId ? { ...event, alertTriggered } : event);
    return this.snapshot();
  }

  dismissEvent(eventId) {
    this.events = this.events.map((event) => event.id === eventId ? { ...event, alertDismissed: true } : event);
    return this.snapshot();
  }

  reportIncorrectEvent(eventId) {
    this.events = this.events.map((event) => event.id === eventId ? { ...event, alertDismissed: true, incorrectFeedback: true } : event);
    return this.snapshot();
  }

  observe(result, { threshold = this.settings.initialEarThreshold, thresholds, calibrationStatus = "threshold-based", inferenceDurationMs = null, frameAgeMs = null } = {}) {
    if (this.paused) return this.snapshot();
    const timestamp = result?.timestamp;
    if (Math.max(frameAgeMs ?? 0, inferenceDurationMs ?? 0) >= this.settings.maximumObservationGapMs) {
      return this.#unavailable(timestamp, "unavailable", "stale-observation");
    }
    const rejection = eyeObservationRejection(result);
    if (rejection) return this.#unavailable(timestamp, "unavailable", rejection);

    const leftThreshold = thresholds?.left ?? threshold;
    const rightThreshold = thresholds?.right ?? threshold;
    const sameThreshold = leftThreshold === this.output.leftThreshold && rightThreshold === this.output.rightThreshold;
    const eyes = calculateEyeMetrics(result.landmarks, { maximumAsymmetry: this.settings.maximumEyeAsymmetry });
    if (!eyes.valid) return this.#unavailable(timestamp, "unavailable", eyes.reason);
    const marResult = calculateMouthAspectRatio(result.landmarks.mouth);
    const previous = this.lastValid;
    const gap = previous ? timestamp - previous.timestamp : null;
    const continuous = Number.isFinite(gap) && gap > 0 && gap <= this.settings.maximumObservationGapMs;
    if (previous && (gap <= 0 || !Number.isFinite(gap))) return this.#unavailable(timestamp, "unavailable", "invalid-observation-time");
    if (previous && (!continuous || !sameThreshold)) {
      this.closureStart = null;
      this.closureSamples = [];
      this.eventForClosure = null;
      this.recoveryStart = null;
      this.mouthStart = null;
      this.validTimes = [];
    }
    this.validTimes.push(timestamp);
    this.validTimes = this.validTimes.filter((value) => timestamp - value <= this.settings.samplingWindowMs);
    const duration = continuous ? gap : 0;
    if (!continuous) this.intervals = this.intervals.filter((interval) => interval.end > timestamp - this.settings.closureWindowMs);
    const elapsedSampling = this.validTimes.length > 1 ? timestamp - this.validTimes[0] : 0;
    const frequency = elapsedSampling > 0 ? (this.validTimes.length - 1) / (elapsedSampling / 1000) : 0;
    const samplingReady = this.validTimes.length >= this.settings.minimumFrequencySamples && frequency >= this.settings.minimumObservationHz;
    const eyeState = classifyEyeState(eyes, threshold, thresholds);
    const continuousEyeState = continuous && sameThreshold && ["open", "closed"].includes(previous.eyeState) && ["open", "closed"].includes(eyeState);
    if (continuousEyeState) {
      this.validEyeMonitoringDurationMs += duration;
      this.intervals = addEyeInterval(this.intervals, { start: previous.timestamp, end: timestamp, closed: previous.eyeState === "closed" && eyeState === "closed" }, {
        now: timestamp, windowMs: this.settings.closureWindowMs, maxGapMs: this.settings.maximumObservationGapMs,
      });
    }
    if (this.lastUnavailableAt !== null) {
      const unavailableGap = timestamp - this.lastUnavailableAt;
      if (unavailableGap > 0 && unavailableGap <= this.settings.maximumObservationGapMs) this.unavailableMonitoringDurationMs += unavailableGap;
      this.lastUnavailableAt = null;
    }
    const window = calculateEyeClosurePercentage(this.intervals, { now: timestamp, windowMs: this.settings.closureWindowMs, minimumCoverage: this.settings.closureWindowMinimumCoverage });
    const mouthOpen = marResult.valid && marResult.value >= this.settings.mouthOpeningThreshold;
    if (mouthOpen && this.mouthStart === null) this.mouthStart = timestamp;
    if (!mouthOpen) this.mouthStart = null;
    const mouthIndicator = !marResult.valid ? "unavailable" : mouthOpen && timestamp - this.mouthStart >= this.settings.prolongedMouthOpeningMs ? "prolonged-mouth-opening" : mouthOpen ? "mouth-open" : "not-prolonged";

    let state = "eyes-open";
    let closureDurationMs = 0;
    let event = null;
    let monitoringAvailability = "available";
    let monitoringQuality = "good";
    if (!samplingReady) {
      monitoringAvailability = "limited";
      monitoringQuality = previous && !continuous ? "observation-gap" : "warming-up";
      state = "monitoring-limited";
      this.closureStart = null;
      this.closureSamples = [];
      this.eventForClosure = null;
    } else if (eyeState === "uncertain") {
      monitoringAvailability = "limited";
      monitoringQuality = eyes.reason || "ambiguous-eye-state";
      this.#recordRejection(monitoringQuality);
      state = "monitoring-limited";
      this.closureStart = null;
      this.closureSamples = [];
      this.eventForClosure = null;
    } else if (eyeState === "closed") {
      if (this.closureStart === null) {
        this.closureStart = timestamp;
        this.closureSamples = [];
        this.eventForClosure = null;
      }
      this.closureSamples.push({ left: eyes.left, right: eyes.right, combined: eyes.combined });
      closureDurationMs = Math.max(0, timestamp - this.closureStart);
      this.maximumClosureMs = Math.max(this.maximumClosureMs, closureDurationMs);
      if (closureDurationMs < this.settings.briefClosureMaximumMs) state = "brief-eye-closure";
      else if (closureDurationMs < this.settings.sustainedClosureAlertMs) state = "sustained-eye-closure";
      else {
        state = "potential-drowsiness";
        if (!this.eventForClosure) {
          event = this.#createEvent(timestamp, closureDurationMs, calibrationStatus);
          this.eventForClosure = event;
        }
      }
    } else if (eyeState === "open") {
      if (this.closureStart !== null && this.eventForClosure) {
        this.events = this.events.map((item) => item.id === this.eventForClosure.id ? { ...item, recoveryTimestamp: timestamp, closureDurationMs: previous.timestamp - this.closureStart } : item);
        this.recoveryStart = timestamp;
        state = "recovering";
      } else {
        if (this.recoveryStart !== null && timestamp - this.recoveryStart < this.settings.recoveryOpenDurationMs) state = "recovering";
        else { this.recoveryStart = null; state = "eyes-open"; }
      }
      this.closureStart = null;
      this.closureSamples = [];
      this.eventForClosure = null;
    }

    const repeatedEventCount = this.#recentEvents(timestamp).length;
    if (repeatedEventCount >= this.settings.repeatedEventCount && state === "potential-drowsiness") state = "repeated-drowsiness";
    this.lastValid = { timestamp, eyeState, ear: eyes.combined };
    this.output = {
      monitoringAvailability, eyeState: monitoringAvailability === "available" ? eyeState : "unavailable", drowsinessState: state,
      leftEar: eyes.left, rightEar: eyes.right, combinedEar: eyes.combined, earThreshold: threshold, leftThreshold, rightThreshold,
      closureDurationMs, eyeClosurePercentage: window.percentage, eyeWindowCoveragePercent: window.coveragePercent,
      observationFrequencyHz: frequency, observationGapMs: gap, monitoringQuality,
      mar: marResult.valid ? marResult.value : null, mouthIndicator,
      event, repeatedEventCount, validEyeMonitoringDurationMs: this.validEyeMonitoringDurationMs,
      prolongedClosureEvents: this.events.length, maximumClosureMs: this.maximumClosureMs,
      unavailableMonitoringDurationMs: this.unavailableMonitoringDurationMs,
      inferenceDurationMs,
    };
    return this.snapshot();
  }

  summary({ audibleAlerts = 0, calibration = null } = {}) {
    const now = Date.now();
    return {
      validEyeMonitoringDurationMs: this.validEyeMonitoringDurationMs,
      unavailableMonitoringDurationMs: this.unavailableMonitoringDurationMs,
      prolongedClosureEvents: this.events.length,
      repeatedDrowsinessEvents: this.events.filter((event) => event.repeated).length,
      audibleAlerts,
      maximumClosureMs: this.maximumClosureMs,
      calibrationStatus: calibration?.valid ? "calibrated" : "not-calibrated",
      eyeMonitoringLimitations: this.output.monitoringAvailability === "limited" ? this.output.monitoringQuality : null,
      eyeClosurePercentage: this.output.eyeClosurePercentage,
      recentEventCount: this.#recentEvents(now).length,
    };
  }

  snapshot() {
    const alarm = this.events.find((event) => event.id === this.eventForClosure?.id && !event.alertDismissed) ?? null;
    return { ...this.output, alarm, rejectedObservations: { ...this.rejectedObservations }, events: [...this.events] };
  }

  #recordRejection(reason) {
    this.rejectedObservations[reason] = (this.rejectedObservations[reason] ?? 0) + 1;
  }

  #unavailable(timestamp, reason = "unavailable", detail = null) {
    this.#recordRejection(detail ?? reason);
    if (Number.isFinite(timestamp)) {
      if (this.lastUnavailableAt !== null) {
        const elapsed = timestamp - this.lastUnavailableAt;
        if (elapsed > 0 && elapsed <= this.settings.maximumObservationGapMs) this.unavailableMonitoringDurationMs += elapsed;
      }
      this.lastUnavailableAt = timestamp;
    }
    this.closureStart = null;
    this.closureSamples = [];
    this.eventForClosure = null;
    this.validTimes = [];
    this.lastValid = null;
    this.recoveryStart = null;
    this.mouthStart = null;
    this.output = {
      ...this.output,
      monitoringAvailability: ["unavailable", "multiple-faces"].includes(reason) ? "unavailable" : "limited",
      eyeState: "unavailable",
      drowsinessState: "monitoring-unavailable",
      leftEar: null, rightEar: null, combinedEar: null, closureDurationMs: 0,
      eyeClosurePercentage: null, eyeWindowCoveragePercent: 0,
      observationGapMs: null, observationFrequencyHz: 0,
      monitoringQuality: detail || reason, mar: null, mouthIndicator: "unavailable", event: null,
      repeatedEventCount: Number.isFinite(timestamp) ? this.#recentEvents(timestamp).length : 0,
    };
    return this.snapshot();
  }

  #recentEvents(timestamp) {
    this.events = this.events.filter((event) => timestamp - event.timestamp <= this.settings.repeatedEventWindowMs);
    const repeated = this.events.length >= this.settings.repeatedEventCount;
    if (repeated) this.events = this.events.map((event) => ({ ...event, repeated: true }));
    return this.events;
  }

  #createEvent(timestamp, closureDurationMs, calibrationStatus) {
    const values = this.closureSamples;
    const mean = (key) => values.length ? values.reduce((sum, sample) => sum + sample[key], 0) / values.length : null;
    const repeated = this.#recentEvents(timestamp).length + 1 >= this.settings.repeatedEventCount;
    const event = {
      id: `${this.sessionId || "session"}-${timestamp}`,
      sessionId: this.sessionId,
      timestamp,
      closureDurationMs,
      leftEarMean: mean("left"), rightEarMean: mean("right"), combinedEarMean: mean("combined"),
      calibrationStatus,
      monitoringQuality: "good",
      alertTriggered: false,
      alertDismissed: false,
      recoveryTimestamp: null,
      repeated,
    };
    this.events.push(event);
    return event;
  }
}
