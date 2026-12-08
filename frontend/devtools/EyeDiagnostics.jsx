import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DROWSINESS_CONFIG as config } from "../src/config/drowsinessConfig";
import useCamera from "../src/hooks/useCamera";
import useEyeCalibration from "../src/hooks/useEyeCalibration";
import useDrowsinessMonitoring from "../src/hooks/useDrowsinessMonitoring";
import { AudioAlertService } from "../src/services/audioAlertService";
import { detectFaces } from "../src/services/faceDetectionService";
import { loadFaceModels } from "../src/services/faceModelService";
import { calculateEyeMetrics, pointDistance } from "../src/utils/eyeAspectRatio";
import { median } from "../src/utils/calibrationUtils";
import { trackVideoFrames } from "../src/utils/videoFrameTracker";
import { createComparisonLandmarker, toEyeObservation } from "./mediaPipeEyeComparison";
import "./eye-monitoring.css";

const models = { faceApi: "face-api.js", mediaPipe: "MediaPipe" };
const trials = [
  ["Open eyes", "Face the camera and keep your eyes comfortably open.", 3],
  ["Natural blinking", "Look at the camera and blink naturally.", 5],
  ["Left-eye closure", "Close only your left eye briefly, then reopen it.", 3],
  ["Right-eye closure", "Close only your right eye briefly, then reopen it.", 3],
  ["Short bilateral closure", "Close both eyes for about two seconds, then reopen.", 4],
  ["Five-second closure", "While comfortably seated, close both eyes when measurement starts. Reopen when you hear the alarm or when the seven-second measurement ends.", 7],
  ["Reopening", "While seated, close both eyes when measurement starts. Reopen promptly when the alarm sounds. Check that the sound and warning stop.", 9],
];

const format = (value, digits = 3) => Number.isFinite(value) ? value.toFixed(digits) : "—";
const stateLabel = (value) => ({ open: "Open", closed: "Closed" })[value] ?? "Unavailable";
const playingStages = ["open", "natural", "closed"];

function drawPreview(canvas, frame, landmarks) {
  if (!canvas) return;
  if (canvas.width !== frame.width) canvas.width = frame.width;
  if (canvas.height !== frame.height) canvas.height = frame.height;
  const context = canvas.getContext("2d");
  context.drawImage(frame, 0, 0);
  context.strokeStyle = "#91ffcf";
  context.lineWidth = 2;
  context.fillStyle = "#eaffe8";
  for (const eye of [landmarks?.leftEye, landmarks?.rightEye]) {
    if (!eye) continue;
    context.beginPath();
    eye.forEach(({ x, y }, index) => index === 0 ? context.moveTo(x, y) : context.lineTo(x, y));
    context.closePath();
    context.stroke();
    for (const { x, y } of eye) {
      context.beginPath();
      context.arc(x, y, 2.5, 0, Math.PI * 2);
      context.fill();
    }
  }
}

function eyeDistances(points) {
  if (!points) return null;
  return [pointDistance(points[0], points[3]), pointDistance(points[1], points[5]), pointDistance(points[2], points[4])];
}

function useEyeModel(id, active, onAlarm, onAlarmEnd, recordSample) {
  const canvasRef = useRef(null);
  const [last, setLast] = useState(null);
  const calibration = useEyeCalibration({ sessionId: id, sessionActive: active, cameraEnabled: active });
  const alarmStarted = useCallback((event) => {
    onAlarm(id, event);
  }, [id, onAlarm]);
  const alarmStopped = useCallback(() => onAlarmEnd(id), [id, onAlarmEnd]);
  const monitoring = useDrowsinessMonitoring({
    sessionId: id, sessionActive: active, cameraEnabled: active, calibration: calibration.calibration,
    onAlertEvent: alarmStarted, onAlarmEnd: alarmStopped,
  });
  const observeCalibration = calibration.observe;
  const observeMonitoring = monitoring.observe;
  const observe = useCallback((observation, timing, frame) => {
    const { landmarks } = observation;
    const raw = calculateEyeMetrics(landmarks);
    const accepted = observeMonitoring(observation, timing);
    observeCalibration(observation, timing);
    drawPreview(canvasRef.current, frame, landmarks);
    setLast({ raw, timing, leftDistances: eyeDistances(landmarks?.leftEye), rightDistances: eyeDistances(landmarks?.rightEye), blinkLeft: observation.blinkLeft, blinkRight: observation.blinkRight });
    recordSample(id, observation, timing, accepted);
  }, [id, observeCalibration, observeMonitoring, recordSample]);
  const pause = monitoring.pause;
  const clearCalibration = calibration.reset;
  const reset = useCallback(() => {
    pause();
    clearCalibration();
    setLast(null);
    if (canvasRef.current) canvasRef.current.width = 640;
  }, [clearCalibration, pause]);
  return { canvasRef, last, calibration, monitoring, observe, reset };
}

function CalibrationControls({ calibration, ready }) {
  return <section className="calibration">
    <h3>Personal calibration</h3>
    <p>{calibration.message}</p>
    {calibration.sampleCounts && <p>Accepted frames · {calibration.sampleCounts.open} open · {calibration.sampleCounts.natural} natural · {calibration.sampleCounts.closed} closed</p>}
    {Object.entries(calibration.rejected).map(([reason, count]) => <p key={reason}>{reason.replaceAll("-", " ")} · {count}</p>)}
    {calibration.calibration && <p>Open baseline L / R {format(calibration.calibration.eyes.left.openBaseline)} / {format(calibration.calibration.eyes.right.openBaseline)}.<br />
      Closed baseline L / R {format((calibration.closedAttempt ?? calibration.calibration).eyes.left.closedBaseline)} / {format((calibration.closedAttempt ?? calibration.calibration).eyes.right.closedBaseline)}.</p>}
    <div className="actions">
      {!playingStages.includes(calibration.stage) && calibration.stage !== "choose-closed" && <button disabled={!ready} onClick={calibration.start}>Collect open-eye baseline</button>}
      {calibration.stage === "choose-closed" && <>
        <button className="primary" disabled={!ready} onClick={calibration.collectClosed}>Collect closed-eye baseline</button>
        <button onClick={calibration.finishOpenOnly}>Use open baseline only</button>
      </>}
      {playingStages.includes(calibration.stage) && <button onClick={() => calibration.cancel()}>Cancel calibration</button>}
      {calibration.calibration && <button onClick={calibration.reset}>Reset calibration</button>}
    </div>
  </section>;
}

function ModelPanel({ name, runtime, model, mediaPipe, frameStalled }) {
  const { canvasRef, last, calibration, monitoring } = model;
  const pair = (left, right) => `${format(left)} / ${format(right)}`;
  const distances = (values) => values?.map((value) => format(value, 1)).join(" / ") ?? "—";
  return <article className="panel">
    <header><h2>{name}</h2><span className={monitoring.eyeState === "closed" ? "pill closed" : "pill"}>{stateLabel(monitoring.eyeState)}</span></header>
    <canvas ref={canvasRef} width="640" height="480" aria-label={`${name} camera preview and eye landmarks`} />
    <p className="runtime" role="status">{runtime}</p>
    {monitoring.alarm && <p className="alarm" role="alert">Five-second closure detected. Take a short break.</p>}
    <dl className="metrics">
      <div><dt>Raw EAR · L / R</dt><dd>{pair(last?.raw.left, last?.raw.right)}</dd></div>
      <div><dt>Validated EAR · L / R</dt><dd>{monitoring.monitoringAvailability === "available" ? pair(monitoring.leftEar, monitoring.rightEar) : "—"}</dd></div>
      <div><dt>Left distances · width / lids (px)</dt><dd>{distances(last?.leftDistances)}</dd></div>
      <div><dt>Right distances · width / lids (px)</dt><dd>{distances(last?.rightDistances)}</dd></div>
      <div><dt>EAR thresholds · L / R</dt><dd>{pair(calibration.calibration?.thresholds.left ?? config.initialEarThreshold, calibration.calibration?.thresholds.right ?? config.initialEarThreshold)}</dd></div>
      <div><dt>Continuous closure</dt><dd>{format(monitoring.closureDurationMs / 1000, 2)} s</dd></div>
      <div><dt>Calibration</dt><dd>{calibration.calibration?.mode === "open-and-closed" ? "Open and closed verified" : calibration.calibration ? "Open only · closure unverified" : "Default thresholds"}</dd></div>
      <div><dt>Monitoring quality</dt><dd>{monitoring.monitoringQuality.replaceAll("-", " ")}</dd></div>
      <div><dt>Last frame / age at result</dt><dd>{last ? `${last.timing.source} ${format(last.timing.identity, last.timing.source === "video time" ? 3 : 0)} · ${format(last.timing.frameAgeMs, 0)} ms` : "—"}</dd></div>
      <div><dt>Frame freshness</dt><dd>{(frameStalled || ["observation-gap", "stale-observation"].includes(monitoring.monitoringQuality)) ? "Stale or interrupted" : last ? "Unique frame received" : "Waiting for camera"}</dd></div>
      <div><dt>Inference / validated cadence</dt><dd>{format(last?.timing.inferenceDurationMs, 1)} ms / {format(monitoring.observationFrequencyHz, 1)} Hz</dd></div>
      {mediaPipe && <div><dt>Blink scores · subject L / R</dt><dd>{pair(last?.blinkLeft, last?.blinkRight)}</dd></div>}
      <div><dt>Alarm</dt><dd>{monitoring.alarm ? "Active" : "Idle"}</dd></div>
    </dl>
    <CalibrationControls calibration={calibration} ready={monitoring.monitoringAvailability === "available"} />
  </article>;
}

function newTrial() {
  return { latency: [], left: [], right: [], blinkLeft: [], blinkRight: [], firstFrame: null, lastFrame: null, states: { open: 0, closed: 0 }, invalid: 0, alarms: 0, maxClosure: 0 };
}

function TrialResults({ results }) {
  if (!results.length) return null;
  return <div className="results"><table>
    <caption>Guided trial results</caption>
    <thead><tr><th>Trial</th><th>Model</th><th>Usable EAR median L / R</th><th>Blink score median L / R</th><th>Open / closed / rejected</th><th>Max closure</th><th>Alarms</th><th>Sample rate</th><th>Inference p95</th></tr></thead>
    <tbody>{results.flatMap(({ name, data }, index) => Object.entries(data).map(([key, value]) => {
      const sorted = [...value.latency].sort((a, b) => a - b);
      const span = (value.lastFrame - value.firstFrame) / 1000;
      return <tr key={`${index}-${key}`}><th scope="row">{name}</th><td>{models[key]}</td>
        <td>{format(median(value.left))} / {format(median(value.right))}</td>
        <td>{format(median(value.blinkLeft))} / {format(median(value.blinkRight))}</td>
        <td>{value.states.open} / {value.states.closed} / {value.invalid}</td>
        <td>{format(value.maxClosure / 1000, 2)} s</td><td>{value.alarms}</td>
        <td>{format(span > 0 ? (sorted.length - 1) / span : null, 1)} Hz</td>
        <td>{format(sorted[Math.ceil(sorted.length * 0.95) - 1], 1)} ms</td></tr>;
    }))}</tbody>
  </table></div>;
}

export default function EyeDiagnostics() {
  const videoRef = useRef(null);
  const processing = useRef(null);
  const samples = useRef(null);
  const trialTimer = useRef(null);
  const audioOwner = useRef(null);
  const audioGeneration = useRef(0);
  const selectedSound = useRef("faceApi");
  const audio = useMemo(() => new AudioAlertService(), []);
  const [consent, setConsent] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [frameStalled, setFrameStalled] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const [audioStatus, setAudioStatus] = useState("Muted until enabled");
  const [volume, setVolume] = useState(config.alarmVolume);
  const [runtime, setRuntime] = useState({ faceApi: "Ready to load", mediaPipe: "Ready to load" });
  const [trialIndex, setTrialIndex] = useState(0);
  const [trialStatus, setTrialStatus] = useState("");
  const [trialRunning, setTrialRunning] = useState(false);
  const [results, setResults] = useState([]);

  const recordSample = useCallback((id, observation, timing, accepted) => {
    const trial = samples.current?.[id];
    if (trial) {
      trial.latency.push(timing.inferenceDurationMs);
      trial.firstFrame ??= observation.timestamp;
      trial.lastFrame = observation.timestamp;
      if (Number.isFinite(observation.blinkLeft)) trial.blinkLeft.push(observation.blinkLeft);
      if (Number.isFinite(observation.blinkRight)) trial.blinkRight.push(observation.blinkRight);
      if (accepted?.monitoringAvailability === "available") {
        trial.left.push(accepted.leftEar);
        trial.right.push(accepted.rightEar);
        trial.states[accepted.eyeState] += 1;
        trial.maxClosure = Math.max(trial.maxClosure, accepted.closureDurationMs);
      } else {
        trial.invalid += 1;
      }
    }
  }, []);
  const onAlarm = useCallback((key, event) => {
    if (samples.current) samples.current[key].alarms += 1;
    if (selectedSound.current !== key || !audio.enabled || audio.volume === 0) return;
    audioOwner.current = key;
    void audio.play(event.id).then((played) => {
      if (played && audioOwner.current === key) setAudioStatus(`Alarm started for ${models[key]}`);
    }).catch((error) => setAudioStatus(error.message));
  }, [audio]);
  const onAlarmEnd = useCallback((key) => {
    if (audioOwner.current !== key) return;
    audioOwner.current = null;
    audio.stopDrowsiness();
    if (audio.enabled) setAudioStatus("Enabled");
  }, [audio]);
  const faceApi = useEyeModel("faceApi", cameraOn, onAlarm, onAlarmEnd, recordSample);
  const mediaPipe = useEyeModel("mediaPipe", cameraOn, onAlarm, onAlarmEnd, recordSample);
  const observeFaceApi = faceApi.observe;
  const observeMediaPipe = mediaPipe.observe;
  const resetFaceApi = faceApi.reset;
  const resetMediaPipe = mediaPipe.reset;

  const stopProcessing = useCallback(() => {
    processing.current?.();
    processing.current = null;
    audioGeneration.current += 1;
    audio.stopDrowsiness({ includeTest: true });
    audioOwner.current = null;
    if (audio.enabled) setAudioStatus("Enabled");
    clearTimeout(trialTimer.current);
    samples.current = null;
    setTrialRunning(false);
    setFrameStalled(false);
    setTrialStatus("");
    setResults([]);
    setRuntime({ faceApi: "Camera stopped", mediaPipe: "Camera stopped" });
    resetFaceApi();
    resetMediaPipe();
  }, [audio, resetFaceApi, resetMediaPipe]);

  const onStream = useCallback((stream) => {
    const video = videoRef.current;
    const frames = trackVideoFrames(video);
    const frame = document.createElement("canvas");
    const context = frame.getContext("2d");
    let task;
    let timer;
    let stopped = false;
    let faceApiReady = false;
    let lastFrameAt = performance.now();
    processing.current = () => {
      stopped = true;
      clearTimeout(timer);
      frames.stop();
      task?.close();
      frame.width = 0;
    };
    setRuntime({ faceApi: "Loading local models…", mediaPipe: "Loading local model and WASM…" });
    const report = (key, message) => { if (!stopped) setRuntime((previous) => previous[key] === message ? previous : { ...previous, [key]: message }); };
    void loadFaceModels({ retry: true }).then((state) => {
      faceApiReady = state.coreReady && state.landmarksAvailable;
      report("faceApi", faceApiReady ? "Ready · 68-point eye geometry" : "Landmark model unavailable");
    }).catch((error) => report("faceApi", error.message));
    void createComparisonLandmarker().then((loaded) => {
      if (stopped) { loaded.close(); return; }
      task = loaded;
      report("mediaPipe", "Ready · CPU/WASM · maximum two faces");
    }).catch((error) => report("mediaPipe", error.message));

    const step = async () => {
      if (stopped || !stream.active || document.hidden) return;
      const start = performance.now();
      const decoded = frames.take(start);
      if (decoded) lastFrameAt = decoded.at;
      setFrameStalled(start - lastFrameAt >= config.maximumObservationGapMs);
      if (decoded && video.videoWidth && video.videoHeight) {
        if (frame.width !== video.videoWidth) frame.width = video.videoWidth;
        if (frame.height !== video.videoHeight) frame.height = video.videoHeight;
        context.drawImage(video, 0, 0);
        const timestamp = performance.timeOrigin + decoded.at;
        const infer = async (key, detect, observe) => {
          const started = performance.now();
          let result;
          try { result = await detect(); }
          catch { result = { timestamp, status: "inference-error", faceCount: 0 }; }
          if (stopped || !stream.active || document.hidden) return;
          const finished = performance.now();
          observe(result, { ...decoded, inferenceDurationMs: finished - started, frameAgeMs: finished - decoded.at }, frame);
          if (result.status === "inference-error") report(key, "Inference failed on the latest frame. Retrying.");
          else report(key, key === "faceApi" ? "Ready · 68-point eye geometry" : "Ready · CPU/WASM · maximum two faces");
        };
        if (faceApiReady) await infer("faceApi", () => detectFaces(frame, { includeLandmarks: true, includeExpressions: false, now: timestamp }), observeFaceApi);
        if (!stopped && task) await infer("mediaPipe", () => toEyeObservation(task.detectForVideo(frame, decoded.at), frame, timestamp), observeMediaPipe);
      }
      if (!stopped && stream.active && !document.hidden) timer = window.setTimeout(step, Math.max(20, config.targetLandmarkIntervalMs - (performance.now() - start)));
    };
    void step();
  }, [observeFaceApi, observeMediaPipe]);

  const onUnavailable = useCallback((_status, message) => {
    setCameraError(message);
    setCameraOn(false);
  }, []);
  const camera = useCamera({ enabled: cameraOn && consent, videoRef, onStream, onStopped: stopProcessing, onUnavailable });
  const stopCamera = camera.stop;
  useEffect(() => {
    const stopOnHide = () => {
      if (document.hidden) {
        setCameraOn(false);
        setConsent(false);
      }
    };
    document.addEventListener("visibilitychange", stopOnHide);
    return () => document.removeEventListener("visibilitychange", stopOnHide);
  }, []);
  useEffect(() => () => { void audio.close().catch(() => {}); }, [audio]);

  const startOrTestAudio = async (test) => {
    const generation = ++audioGeneration.current;
    try {
      await audio.enable();
      if (generation !== audioGeneration.current || !audio.enabled) return;
      const played = test ? await audio.play(null, { kind: "test" }) : false;
      if (generation !== audioGeneration.current) return;
      setAudioStatus(test ? (played ? "Test alarm started · 2.4 s" : "Test unavailable · check volume or wait for the current alarm") : "Enabled");
    } catch (error) {
      if (generation === audioGeneration.current) setAudioStatus(error.message);
    }
  };

  const [trialName, trialInstruction, trialSeconds] = trials[trialIndex];
  const runTrial = () => {
    setTrialRunning(true);
    setTrialStatus("Get ready · measurement starts in two seconds");
    trialTimer.current = window.setTimeout(() => {
      const data = { faceApi: newTrial(), mediaPipe: newTrial() };
      samples.current = data;
      setTrialStatus(`Measuring · ${trialSeconds} seconds`);
      trialTimer.current = window.setTimeout(() => {
        samples.current = null;
        setResults((previous) => [...previous, { name: trialName, data }].slice(-14));
        setTrialStatus("Measurement complete · relax your eyes");
        setTrialRunning(false);
      }, trialSeconds * 1000);
    }, 2000);
  };

  return <main>
    <a className="back" href="./landmark-model-check.html">← Landmark and performance diagnostics</a>
    <h1>Eye monitoring diagnostics</h1>
    <p>Compare both models on the same webcam frames. Processing stays in this tab, and stopping the camera clears trial data.</p>
    <section className="toolbar" aria-label="Camera and alarm controls">
      <div className="actions">
        <label><input type="checkbox" checked={consent} onChange={(event) => { setConsent(event.target.checked); if (!event.target.checked) setCameraOn(false); }} /> I consent to local webcam processing</label>
        <button className="primary" disabled={!consent || cameraOn} onClick={() => { setCameraError(""); setCameraOn(true); }}>Start camera</button>
        <button disabled={!cameraOn} onClick={() => { stopCamera(); setCameraOn(false); }}>Stop camera</button>
        <span className="pill">{camera.status}</span>
      </div>
      {cameraError && <p role="alert">{cameraError}</p>}
      <div className="actions">
        <label>Audible model <select defaultValue="faceApi" onChange={(event) => { audio.stopDrowsiness(); audioOwner.current = null; selectedSound.current = event.target.value; if (audio.enabled) setAudioStatus("Enabled"); }}>
          {Object.entries(models).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select></label>
        <button onClick={() => void startOrTestAudio(false)}>Enable audio</button>
        <button onClick={() => void startOrTestAudio(true)}>Test Alarm Sound</button>
        <button onClick={() => { audioGeneration.current += 1; audio.disable(); audioOwner.current = null; setAudioStatus("Muted"); }}>Mute</button>
        <label>Volume <input type="range" min="0" max="0.3" step="0.01" value={volume} onChange={(event) => { const value = Number(event.target.value); audio.setVolume(value); setVolume(value); }} /></label>
        <span role="status">{volume === 0 ? "Volume is zero" : audioStatus}</span>
      </div>
    </section>
    <video className="camera-source" ref={videoRef} muted playsInline aria-hidden="true" />
    <section className="guide" aria-labelledby="guide-heading">
      <h2 id="guide-heading">Guided tests</h2>
      <div className="actions">
        <label>Trial <select value={trialIndex} disabled={trialRunning} onChange={(event) => { setTrialIndex(Number(event.target.value)); setTrialStatus(""); }}>
          {trials.map(([name], index) => <option key={name} value={index}>{index + 1}. {name}</option>)}
        </select></label>
        <button className="primary" disabled={camera.status !== "active" || trialRunning} onClick={runTrial}>Start trial</button>
        <p role="status">{trialStatus}</p>
      </div>
      <p>{trialInstruction}</p>
    </section>
    <div className="comparison">
      <ModelPanel name={models.faceApi} model={faceApi} runtime={runtime.faceApi} frameStalled={frameStalled} />
      <ModelPanel name={models.mediaPipe} model={mediaPipe} runtime={runtime.mediaPipe} frameStalled={frameStalled} mediaPipe />
    </div>
    <TrialResults results={results} />
    <p className="note">EAR columns use image left and right. Blink scores use your anatomical left and right. Raw values show the latest model output; validated values require usable, continuous observations. Blink scores are diagnostic and do not drive the alarm.</p>
  </main>;
}
