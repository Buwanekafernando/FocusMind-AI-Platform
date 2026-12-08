import { DROWSINESS_CONFIG } from "../config/drowsinessConfig";

export class AudioAlertService {
  constructor({ AudioContextConstructor = globalThis.AudioContext || globalThis.webkitAudioContext, settings = DROWSINESS_CONFIG } = {}) {
    this.AudioContextConstructor = AudioContextConstructor;
    this.settings = settings;
    this.context = null;
    this.enabled = false;
    this.enableGeneration = 0;
    this.volume = settings.alarmVolume;
    this.playing = new Map();
    this.playedEvents = new Set();
  }

  async enable() {
    if (!this.AudioContextConstructor) throw new Error("Audio alerts are not supported by this browser.");
    if (!this.context || this.context.state === "closed") this.context = new this.AudioContextConstructor();
    const context = this.context;
    const generation = ++this.enableGeneration;
    await context.resume();
    if (generation !== this.enableGeneration) return false;
    if (context.state !== "running") throw new Error("Audio output could not be started. Use the test sound after checking browser audio permission.");
    this.enabled = true;
    return true;
  }

  setVolume(value) {
    if (!Number.isFinite(value)) return false;
    this.volume = Math.min(0.3, Math.max(0, value));
    if (this.volume === 0) this.stop();
    for (const { outputGain } of this.playing.values()) {
      outputGain.gain.setValueAtTime(this.volume, this.context.currentTime);
    }
    return true;
  }

  async play(eventId = null, { kind = "drowsiness" } = {}) {
    if (!this.enabled || this.volume === 0) return false;
    if (this.context?.state !== "running") {
      throw new Error("Audio output is suspended. Use Test alarm sound to restart it.");
    }
    if (eventId && this.playedEvents.has(eventId)) return false;
    // A live alarm takes precedence over a preview or timer tone.
    if (kind === "drowsiness") {
      this.stop("test");
      this.stop("timer");
    }
    if (this.playing.size) return false;

    const { alarmBeepDurationMs, alarmFrequencyHz, alarmMaximumDurationMs, alarmTestDurationMs, alarmCycleMs } = this.settings;
    const durationMs = kind === "drowsiness" ? alarmMaximumDurationMs : kind === "test" ? alarmTestDurationMs : alarmBeepDurationMs;
    const oscillator = this.context.createOscillator();
    const envelope = this.context.createGain();
    const outputGain = this.context.createGain();
    const started = this.context.currentTime;
    const ended = started + durationMs / 1000;
    outputGain.gain.setValueAtTime(this.volume, started);
    oscillator.type = "sine";
    for (let offset = 0; offset < durationMs; offset += alarmCycleMs) {
      const pulse = started + offset / 1000;
      const pulseEnd = Math.min(ended, pulse + alarmBeepDurationMs / 1000);
      oscillator.frequency.setValueAtTime(alarmFrequencyHz * (offset % (2 * alarmCycleMs) === 0 ? 1 : 1.25), pulse);
      envelope.gain.setValueAtTime(0.0001, pulse);
      envelope.gain.exponentialRampToValueAtTime(1, pulse + 0.015);
      envelope.gain.exponentialRampToValueAtTime(0.0001, pulseEnd);
      envelope.gain.setValueAtTime(0, pulseEnd);
    }
    oscillator.connect(envelope);
    envelope.connect(outputGain);
    outputGain.connect(this.context.destination);

    const disconnect = () => {
      if (!this.playing.has(oscillator)) return;
      oscillator.disconnect();
      envelope.disconnect();
      outputGain.disconnect();
      this.playing.delete(oscillator);
    };
    oscillator.addEventListener("ended", disconnect, { once: true });
    this.playing.set(oscillator, { kind, outputGain, disconnect });
    try {
      oscillator.start(started);
      oscillator.stop(ended);
    } catch (error) {
      disconnect();
      throw error;
    }
    if (eventId) {
      this.playedEvents.add(eventId);
      if (this.playedEvents.size > 100) this.playedEvents.delete(this.playedEvents.values().next().value);
    }
    return true;
  }

  async playTimer(eventId) { return this.play(eventId, { kind: "timer" }); }

  stop(kind = null) {
    for (const [oscillator, playback] of this.playing) {
      if (kind && kind !== playback.kind) continue;
      try { oscillator.stop(); } catch { /* It may have already ended. */ }
      playback.disconnect();
    }
  }

  disable() {
    this.enableGeneration += 1;
    this.enabled = false;
    this.stop();
  }

  stopDrowsiness({ includeTest = false } = {}) {
    this.stop("drowsiness");
    if (includeTest) this.stop("test");
  }

  async close() {
    this.disable();
    if (this.context && this.context.state !== "closed") await this.context.close();
    this.context = null;
  }
}
