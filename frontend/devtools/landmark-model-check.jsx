import { benchmarkEyePipeline } from "./eyePipelineBenchmark";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import * as faceapi from "face-api.js";
import useCamera from "../src/hooks/useCamera.js";
import { detectFaces } from "../src/services/faceDetectionService.js";
import { getFaceModelState, loadFaceModels } from "../src/services/faceModelService.js";
import { DrowsinessDetectionService } from "../src/services/drowsinessDetectionService.js";
import { runSequentialBenchmark } from "../src/utils/inferenceBenchmark.js";
import { mirrorFaceBox, mirrorLandmarkPoint } from "../src/utils/landmarkOverlay.js";
import { buildEyeCalibration } from "../src/utils/calibrationUtils.js";
import { NotificationManager } from "../src/services/notificationManager.js";
import { DEFAULT_SESSION_CONFIG } from "../src/config/timerPresets.js";
import { StudySessionController } from "../src/services/sessionController.js";

const GROUP_COUNTS = { jaw: 17, leftEyebrow: 5, rightEyebrow: 5, nose: 9, leftEye: 6, rightEye: 6, mouth: 20 };
const COLORS = { jaw: "#64748b", leftEyebrow: "#a855f7", rightEyebrow: "#c026d3", nose: "#f59e0b", leftEye: "#0ea5e9", rightEye: "#22c55e", mouth: "#f97316" };
const styles = `
  * { box-sizing: border-box; } body { margin: 0; background: #f3f6fb; color: #162033; font: 15px/1.5 system-ui, sans-serif; }
  main { max-width: 1120px; margin: auto; padding: 28px 18px 64px; } h1 { margin-bottom: 4px; } h2 { margin: 0 0 12px; font-size: 1.2rem; }
  .notice { background: #fff7df; border: 1px solid #f0d785; border-radius: 10px; padding: 12px 16px; margin: 16px 0; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit,minmax(320px,1fr)); gap: 16px; } section { background: white; border: 1px solid #dce3ed; border-radius: 14px; padding: 18px; margin: 16px 0; }
  button, select, input { font: inherit; } button { border: 0; background: #2456a6; color: white; border-radius: 8px; padding: 9px 14px; cursor: pointer; margin: 5px 5px 5px 0; } button:disabled { opacity: .5; cursor: not-allowed; }
  input[type=checkbox] { margin-right: 8px; } .stage { position: relative; width: 100%; aspect-ratio: 4/3; background: #101827; border-radius: 10px; overflow: hidden; margin-top: 12px; }
  .stage img, .stage video { width: 100%; height: 100%; object-fit: contain; } .mirror { transform: scaleX(-1); }
  .overlay { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; } .overlay circle { vector-effect: non-scaling-stroke; }
  pre { background: #101827; color: #dceaff; padding: 12px; border-radius: 8px; overflow: auto; white-space: pre-wrap; } .status { font-weight: 650; } .muted { color: #526174; } .row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  table { border-collapse: collapse; width: 100%; } th,td { text-align: left; border-bottom: 1px solid #e5eaf0; padding: 7px; } .progress { height: 6px; background:#e5eaf0; border-radius: 6px; } .progress span { display:block; height:100%; background:#4f8ee8; border-radius:6px; }
`;

function sourceSize(source) {
  return { width: source?.videoWidth || source?.naturalWidth || source?.width || 0, height: source?.videoHeight || source?.naturalHeight || source?.height || 0 };
}

function errorText(error) { return error instanceof Error ? error.message : "An unexpected diagnostic error occurred."; }

function syntheticEye(ear, offset = 0) {
  const vertical = ear * 1.5;
  return [{ x: offset, y: 0 }, { x: offset + 1, y: -vertical }, { x: offset + 2, y: -vertical }, { x: offset + 3, y: 0 }, { x: offset + 2, y: vertical }, { x: offset + 1, y: vertical }];
}

function syntheticLandmarks(ear) {
  const mouth = Array.from({ length: 20 }, (_, index) => ({ x: index, y: 0 }));
  Object.assign(mouth[12], { x: 0 }); Object.assign(mouth[16], { x: 4 });
  [13, 14, 15].forEach((index) => { mouth[index] = { x: index - 12, y: -0.2 }; });
  [17, 18, 19].forEach((index) => { mouth[index] = { x: 19 - index, y: 0.2 }; });
  const group = (count) => Array.from({ length: count }, (_, index) => ({ x: index + 1, y: index + 2 }));
  return { jaw: group(17), leftEyebrow: group(5), rightEyebrow: group(5), nose: group(9), leftEye: syntheticEye(ear), rightEye: syntheticEye(ear, 10), mouth };
}

function runSyntheticClosureScenario() {
  const engine = new DrowsinessDetectionService({ sessionId: "synthetic-diagnostic-session" });
  let output;
  const feed = (from, to, ear) => {
    for (let timestamp = from; timestamp <= to; timestamp += 200) {
      output = engine.observe({ timestamp, status: "face-detected", faceCount: 1, detectionConfidence: 0.99, quality: "usable", landmarks: syntheticLandmarks(ear) });
    }
  };
  feed(0, 1000, 0.3);
  feed(1200, 6000, 0.08);
  const beforeFiveSeconds = output.events.length;
  feed(6200, 6200, 0.08);
  const alarmAtFiveSeconds = Boolean(output.alarm);
  feed(6400, 6400, 0.3);
  const calibration = buildEyeCalibration({ openSamples: Array(10).fill(0.3), closedSamples: Array(5).fill(0.08) });
  return { label: "Synthetic landmarks only; no camera or model output", openEar: 0.3, closedEar: 0.08, achievedHz: output.observationFrequencyHz, beforeFiveSeconds, alarmAtFiveSeconds, alarmAfterReopening: Boolean(output.alarm), eventCount: output.events.length, calibration };
}

function runSyntheticNotificationScenario() {
  let now = 0;
  const manager = new NotificationManager({ now: () => now });
  manager.startSession("synthetic-phase5-session", now);
  now = 20 * 60_000; manager.tick(now);
  const eyeReminder = manager.snapshot().notifications.find((item) => item.category === "eye-relaxation");
  if (eyeReminder) manager.snooze(eyeReminder.id, 5, now);
  now = 25 * 60_000; manager.tick(now);
  const drowsiness = manager.ingest({ id: "synthetic-prolonged-eye-closure", type: "PROLONGED_EYE_CLOSURE", source: "synthetic-diagnostic-event", sessionId: "synthetic-phase5-session", timestamp: now, severity: "warning", metadata: { repeated: true, closureDurationMs: 5000 } });
  manager.reportAudio("synthetic-prolonged-eye-closure", false);
  if (drowsiness) manager.reportFeedback(drowsiness.id, "intentional-closure", now);
  const duplicateSuppressed = manager.ingest({ id: "synthetic-prolonged-eye-closure", type: "PROLONGED_EYE_CLOSURE", source: "synthetic-diagnostic-event", sessionId: "synthetic-phase5-session", timestamp: now, metadata: { repeated: true } }) === null;
  now += 10_000;
  manager.updateMonitoring({ status: "multiple-faces", optedIn: true, timestamp: now });
  manager.tick(now + 10_000);
  now += 20_000;
  manager.updateMonitoring({ status: "face-detected", optedIn: true, timestamp: now });
  const snapshot = manager.snapshot();
  manager.finishSession("completed", now + 1000);
  return { syntheticOnly: true, cameraUsed: false, databaseUsed: false, duplicateSuppressed, notificationCount: snapshot.notifications.length, notifications: snapshot.notifications.map(({ category, priority, title, snoozedUntil, dismissed, audioPlaybackStatus, feedback }) => ({ category, priority, title, snoozedUntil, dismissed, audioPlaybackStatus, feedback: feedback?.reason ?? null })), completionIncludedAfterFinish: manager.snapshot().notifications.some((item) => item.title === "Session complete") };
}

function runSyntheticSessionScenario() {
  let mono = 0; let wall = 1_800_000_000_000;
  const create = () => new StudySessionController({ clock: { monoNow: () => mono, wallNow: () => wall } });
  const tick = (engine, seconds) => { for (let i = 0; i < seconds; i += 1) { mono += 1000; wall += 1000; engine.tick(); } };
  const completion = create();
  completion.start({ ...DEFAULT_SESSION_CONFIG, mode: "custom", focusSeconds: 300, focusCycles: 1, cameraPreference: false });
  tick(completion, 300);
  const completed = completion.snapshot();
  const pauseResume = create();
  pauseResume.start({ ...DEFAULT_SESSION_CONFIG, mode: "stopwatch" });
  tick(pauseResume, 12); pauseResume.pause(); mono += 30_000; wall += 30_000; pauseResume.resume(); tick(pauseResume, 8);
  const paused = pauseResume.snapshot();
  const cancel = create(); cancel.start({ ...DEFAULT_SESSION_CONFIG, mode: "stopwatch" }); tick(cancel, 3); cancel.cancel();
  const cancelled = cancel.snapshot();
  return { syntheticOnly: true, cameraUsed: false, databaseUsed: false, completion: { phase: completed.phase, activeFocusSeconds: completed.record.active_focus_seconds, completedCycles: completed.record.completed_focus_cycles, status: completed.record.status }, pauseResume: { phase: paused.phase, activeFocusSeconds: paused.record.active_focus_seconds, pausedSeconds: paused.record.paused_seconds }, cancel: { phase: cancelled.phase, status: cancelled.record.status, activeFocusSeconds: cancelled.record.active_focus_seconds }, duplicateCompletionSuppressed: completion.drainEvents().filter((event) => event.type === "FOCUS_INTERVAL_COMPLETED").length === 1, cameraPreferenceDidNotGrantConsent: completed.record.camera_enabled === false };
}

export function Overlay({ result, width, height, mirrored, mode }) {
  if (!result || result.faceCount !== 1 || !width || !height) return null;
  const box = result.box ? (mirrored ? mirrorFaceBox(result.box, width) : result.box) : null;
  const showBox = mode === "box" || mode === "all";
  const groups = result.landmarks;
  const showAll = mode === "all";
  const visibleGroups = !groups ? [] : showAll ? Object.entries(groups) : mode === "eyes" ? [["leftEye", groups.leftEye], ["rightEye", groups.rightEye]] : mode === "mouth" ? [["mouth", groups.mouth]] : [];
  return <svg className="overlay" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet" aria-label="Local face landmark overlay">
    {showBox && box && <rect x={box.x} y={box.y} width={box.width} height={box.height} fill="none" stroke="#facc15" strokeWidth="2" />}
    {visibleGroups.flatMap(([name, points]) => points.map((point, index) => {
      const mapped = mirrored ? mirrorLandmarkPoint(point, width) : point;
      return <circle key={`${name}-${index}`} cx={mapped.x} cy={mapped.y} r={Math.max(2, width / 320)} fill={COLORS[name]} stroke="white" strokeWidth=".7" />;
    }))}
  </svg>;
}

export function FocusMindDiagnostic() {
  const videoRef = useRef(null);
  const imageRef = useRef(null);
  const objectUrlRef = useRef(null);
  const stopBenchmarkRef = useRef(false);
  const inFlightRef = useRef(false);
  const benchmarkLockRef = useRef(false);
  const [models, setModels] = useState(getFaceModelState());
  const [modelError, setModelError] = useState("");
  const [imageReady, setImageReady] = useState(false);
  const [imageResult, setImageResult] = useState(null);
  const [cameraConsent, setCameraConsent] = useState(false);
  const [cameraRequested, setCameraRequested] = useState(false);
  const [cameraRunning, setCameraRunning] = useState(false);
  const [cameraMessage, setCameraMessage] = useState("Camera is off. No permission has been requested.");
  const [cameraResult, setCameraResult] = useState(null);
  const [overlayMode, setOverlayMode] = useState("all");
  const [benchmarkSource, setBenchmarkSource] = useState("image");
  const [benchmarkDuration, setBenchmarkDuration] = useState(15000);
  const [benchmarkRunning, setBenchmarkRunning] = useState(false);
  const [benchmarkResults, setBenchmarkResults] = useState([]);
  const [eyeBenchmarkResults, setEyeBenchmarkResults] = useState([]);
  const [benchmarkProgress, setBenchmarkProgress] = useState("");
  const [diagnosticError, setDiagnosticError] = useState("");
  const [syntheticResult, setSyntheticResult] = useState(null);
  const [sessionScenario, setSessionScenario] = useState(null);
  const [notificationScenario, setNotificationScenario] = useState(null);
  const [imageMirrored, setImageMirrored] = useState(false);

  const onStream = useCallback(() => { setCameraMessage("Camera active; video is processed in this browser only."); }, []);
  const onUnavailable = useCallback((status, message) => {
    setCameraMessage(message);
    if (status === "disconnected" || status === "unavailable" || status === "resume-required") {
      setCameraRunning(false);
      setCameraRequested(false);
      setCameraResult(null);
    }
  }, []);
  const onStopped = useCallback(() => { setCameraResult(null); }, []);
  const { status: cameraStatus, stop: stopCamera } = useCamera({
    enabled: cameraRequested && cameraConsent && cameraRunning,
    videoRef,
    onStream,
    onUnavailable,
    onStopped,
  });

  useEffect(() => {
    let mounted = true;
    loadFaceModels({ includeLandmarks: true }).then((state) => { if (mounted) setModels(state); })
      .catch((error) => { if (mounted) setModelError(errorText(error)); });
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        if (benchmarkSource === "webcam") stopBenchmarkRef.current = true;
        setCameraRunning(false);
        setCameraRequested(false);
        setCameraResult(null);
        setCameraMessage("Camera stopped because this tab became hidden. Start a new test explicitly to resume.");
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [benchmarkSource]);

  useEffect(() => () => {
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    if (videoRef.current?.srcObject) videoRef.current.srcObject.getTracks().forEach((track) => track.stop());
    stopBenchmarkRef.current = true;
  }, []);

  const clearImage = () => {
    setImageReady(false); setImageResult(null); imageRef.current?.removeAttribute("src");
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    objectUrlRef.current = null;
  };

  const selectImage = (event) => {
    clearImage(); setDiagnosticError("");
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) { setDiagnosticError("Select an image file supported by this browser."); return; }
    const url = URL.createObjectURL(file);
    objectUrlRef.current = url;
    const image = imageRef.current;
    image.onload = () => { setImageReady(true); setImageResult(null); };
    image.onerror = () => { clearImage(); setDiagnosticError("The selected image could not be decoded locally."); };
    image.src = url;
  };

  const analyzeImage = async () => {
    if (!imageReady || !imageRef.current) return;
    setDiagnosticError(""); setImageResult(null);
    try { setImageResult(await detectFaces(imageRef.current, { includeLandmarks: models.landmarksAvailable, now: Date.now() })); }
    catch (error) { setDiagnosticError(`Image inference failed: ${errorText(error)}`); }
  };

  const stopWebcam = useCallback((message = "Camera test stopped. The camera is off.") => {
    if (benchmarkSource === "webcam") stopBenchmarkRef.current = true;
    setCameraRunning(false); setCameraRequested(false); setCameraResult(null); setCameraMessage(message); stopCamera();
  }, [benchmarkSource, stopCamera]);

  useEffect(() => {
    let timer;
    let cancelled = false;
    const video = videoRef.current;
    if (!cameraRunning || benchmarkRunning || cameraStatus !== "active" || !video) return undefined;
    const observe = async () => {
      if (cancelled || inFlightRef.current) return;
      inFlightRef.current = true;
      try {
        const result = await detectFaces(video, { includeLandmarks: models.landmarksAvailable, now: Date.now() });
        if (!cancelled) setCameraResult(result);
      } catch (error) {
        if (!cancelled) { setCameraResult(null); setDiagnosticError(`Webcam inference failed: ${errorText(error)}`); stopWebcam("Camera test stopped after an inference error."); }
      } finally {
        inFlightRef.current = false;
        if (!cancelled && cameraRunning && !benchmarkLockRef.current) timer = window.setTimeout(observe, 500);
      }
    };
    observe();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [cameraRunning, cameraStatus, benchmarkRunning, models.landmarksAvailable, stopWebcam]);

  const startWebcam = () => {
    if (!cameraConsent) return;
    setDiagnosticError(""); setCameraResult(null); setCameraMessage("Requesting camera permission after your explicit consent.");
    setImageResult(null); setCameraRunning(true); setCameraRequested(true);
  };

  const activeSource = benchmarkSource === "webcam" ? videoRef.current : imageRef.current;
  const benchmarkInputReady = benchmarkSource === "webcam"
    ? cameraStatus === "active" && cameraRunning
    : imageReady;

  const runBenchmarks = async () => {
    if (!benchmarkInputReady || !activeSource || benchmarkLockRef.current) return;
    stopBenchmarkRef.current = false;
    benchmarkLockRef.current = true;
    setBenchmarkRunning(true); setBenchmarkResults([]); setDiagnosticError("");
    const pipelines = [
      { name: "A - Face detection", run: (source) => faceapi.detectAllFaces(source, new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.1 })).run() },
      { name: "B - Face detection + landmarks", run: (source) => faceapi.detectAllFaces(source, new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.1 })).withFaceLandmarks(false).run() },
      { name: "C - Face + landmarks + expressions", run: (source) => faceapi.detectAllFaces(source, new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.1 })).withFaceLandmarks(false).withFaceExpressions().run() },
    ];
    const size = sourceSize(activeSource);
    try {
      while (inFlightRef.current && !stopBenchmarkRef.current) await new Promise((resolve) => window.setTimeout(resolve, 20));
      for (const pipeline of pipelines) {
        if (stopBenchmarkRef.current) break;
        setBenchmarkProgress(`Warming up and measuring ${pipeline.name}...`);
        const result = await runSequentialBenchmark({
          runInference: () => pipeline.run(activeSource),
          durationMs: Number(benchmarkDuration), warmupCount: 2,
          shouldStop: () => stopBenchmarkRef.current,
          onProgress: ({ completed, failures }) => setBenchmarkProgress(`${pipeline.name}: ${completed} completed, ${failures} failed`),
        });
        setBenchmarkResults((previous) => [...previous, {
          pipeline: pipeline.name, source: benchmarkSource === "webcam" ? "Live webcam" : "Selected local image",
          dimensions: `${size.width} x ${size.height}`, backend: faceapi.tf?.getBackend?.() ?? "not exposed",
          browser: navigator.userAgent, ...result,
        }]);
      }
    } catch (error) { setDiagnosticError(`Benchmark failed: ${errorText(error)}`); }
    finally { benchmarkLockRef.current = false; setBenchmarkRunning(false); setBenchmarkProgress(stopBenchmarkRef.current ? "Benchmark stopped; completed pipeline results are retained." : "Benchmark finished."); }
  };

  const runEyeBenchmarks = async () => {
    if (!benchmarkInputReady || !activeSource || benchmarkLockRef.current) return;
    stopBenchmarkRef.current = false;
    benchmarkLockRef.current = true;
    setBenchmarkRunning(true);
    setEyeBenchmarkResults([]);
    setDiagnosticError("");
    try {
      while (inFlightRef.current && !stopBenchmarkRef.current) await new Promise((resolve) => window.setTimeout(resolve, 20));
      for (const combined of [false, true]) {
        if (stopBenchmarkRef.current) break;
        setBenchmarkProgress(combined ? "Measuring MediaPipe plus face-api.js expressions?" : "Measuring MediaPipe alone?");
        const result = await benchmarkEyePipeline(activeSource, { combined, durationMs: Number(benchmarkDuration), shouldStop: () => stopBenchmarkRef.current });
        if (!stopBenchmarkRef.current) setEyeBenchmarkResults((previous) => [...previous, result]);
      }
    } catch (error) { setDiagnosticError(`Eye pipeline benchmark failed: ${errorText(error)}`); }
    finally {
      benchmarkLockRef.current = false;
      setBenchmarkRunning(false);
      setBenchmarkProgress(stopBenchmarkRef.current ? "Benchmark stopped." : "Eye pipeline benchmark finished.");
    }
  };

  const stopBenchmarks = () => { stopBenchmarkRef.current = true; };
  const current = cameraResult || imageResult;
  const countsValid = Boolean(current?.landmarks && Object.entries(GROUP_COUNTS).every(([key, count]) => current.landmarks[key]?.length === count));
  const totalPoints = current?.landmarks ? Object.values(current.landmarks).reduce((sum, points) => sum + points.length, 0) : 0;
  const modelStatus = (name) => models[name] || "loading";

  return <><style>{styles}</style><main>
    <h1>FocusMind computer vision diagnostics</h1>
    <p><a href="./eye-monitoring.html">Open the side-by-side eye monitoring diagnostics</a></p>
    <p className="muted">Development-only local diagnostic. Images and video remain in this browser and are never submitted or saved.</p>
    <div className="notice"><strong>Privacy:</strong> no microphone, uploads, recording, backend calls, facial identity, or persistent landmark storage. Webcam stays off until consent and the Start button.</div>
    <section>
      <h2>Model readiness</h2>
      <div className="row"><span>Face detector: <b>{modelStatus("detector")}</b></span><span>Expressions: <b>{modelStatus("expressions")}</b></span><span>68-point landmarks: <b>{modelStatus("landmarks")}</b></span></div>
      {modelError && <p role="alert">Model loading error: {modelError}</p>}
      {models.coreReady && !models.landmarksAvailable && <p role="status">Expression detection is available; landmark diagnostics are unavailable because the landmark model did not load.</p>}
      <button onClick={async () => { setModelError(""); try { setModels(await loadFaceModels({ includeLandmarks: true, retry: true })); } catch (error) { setModelError(errorText(error)); } }}>Retry model loading</button>
    </section>
    <div className="grid">
      <section>
        <h2>Local image test</h2>
        <p>Select an image you are authorized to use. It is decoded and analyzed locally; it is not copied into the project.</p>
        <input type="file" accept="image/*" aria-label="Select a local face image" onChange={selectImage} disabled={benchmarkRunning} />
        <div className="row"><button onClick={analyzeImage} disabled={!imageReady || !models.coreReady || benchmarkRunning}>Analyze selected image</button><button onClick={clearImage} disabled={!imageReady || benchmarkRunning}>Clear image</button><label><input type="checkbox" checked={imageMirrored} onChange={(event) => setImageMirrored(event.target.checked)} />Mirror image preview</label></div>
        <div className="stage">{imageReady && <img ref={imageRef} className={imageMirrored ? "mirror" : ""} alt="Selected local image preview" />}<Overlay result={imageResult} width={sourceSize(imageRef.current).width} height={sourceSize(imageRef.current).height} mirrored={imageMirrored} mode={overlayMode} /></div>
        <p className="muted">No sample face image is bundled. Choose a consented image to verify positive inference.</p>
      </section>
      <section>
        <h2>Consent-gated webcam test</h2>
        <label><input type="checkbox" checked={cameraConsent} onChange={(event) => { setCameraConsent(event.target.checked); if (!event.target.checked) stopWebcam("Consent withdrawn; camera test stopped."); }} />I consent to camera processing locally in this browser for this test.</label>
        <div className="row"><button onClick={startWebcam} disabled={!cameraConsent || cameraRunning || benchmarkRunning || !models.coreReady}>Start Camera Test</button><button onClick={() => stopWebcam()} disabled={!cameraRunning}>Stop Camera Test</button><span className="status">Camera: {cameraStatus}</span></div>
        <p role="status">{cameraMessage}</p>
        <div className="stage"><video ref={videoRef} className="mirror" muted playsInline aria-label="Local webcam preview" /><Overlay result={cameraResult} width={sourceSize(videoRef.current).width} height={sourceSize(videoRef.current).height} mirrored mode={overlayMode} /></div>
      </section>
    </div>
    <section>
      <h2>Observed result</h2>
      <div className="row"><label>Overlay <select value={overlayMode} onChange={(event) => setOverlayMode(event.target.value)}><option value="all">All landmarks</option><option value="eyes">Eyes only</option><option value="mouth">Mouth only</option><option value="box">Face box only</option><option value="off">Off</option></select></label></div>
      <p className="status">Face status: {current?.status || "No current observation"}; face count: {current?.faceCount ?? 0}; detection confidence: {current?.detectionConfidence?.toFixed(3) ?? "—"}</p>
      <p>Box: {current?.box ? `x ${current.box.x.toFixed(1)}, y ${current.box.y.toFixed(1)}, ${current.box.width.toFixed(1)} × ${current.box.height.toFixed(1)}` : "—"}; frame: {current?.frameSize ? `${current.frameSize.width} × ${current.frameSize.height}` : "—"}</p>
      <p>Landmarks: {totalPoints || "—"}; validity: {current?.landmarks ? (countsValid ? "valid" : "invalid") : "unavailable"}; eyes: {current?.landmarks ? `${current.landmarks.leftEye.length} + ${current.landmarks.rightEye.length}` : "—"}; mouth: {current?.landmarks?.mouth.length ?? "—"}; last successful inference: {current?.timestamp ? new Date(current.timestamp).toLocaleTimeString() : "—"}</p>
      {current?.landmarkError && <p role="status">{current.landmarkError}</p>}
      <table><thead><tr><th>Landmark group</th><th>Expected</th><th>Observed</th></tr></thead><tbody>{Object.entries(GROUP_COUNTS).map(([name, count]) => <tr key={name}><td>{name}</td><td>{count}</td><td>{current?.landmarks?.[name]?.length ?? "—"}</td></tr>)}</tbody></table>
      <h3>Expression probabilities</h3>{current?.probabilities ? <pre>{JSON.stringify(current.probabilities, null, 2)}</pre> : <p className="muted">No single-face expression observation available.</p>}
    </section>
    <section>
      <h2>Phase 4 synthetic eye scenario</h2>
      <p>Synthetic landmark fixtures exercise EAR, calibration, sampling continuity and sustained-closure rules. These coordinates are mocked and do not verify face-api.js accuracy or real-world performance.</p>
      <button onClick={() => setSyntheticResult(runSyntheticClosureScenario())}>Run synthetic open and sustained-closure scenario</button>
      {syntheticResult && <pre>{JSON.stringify(syntheticResult, null, 2)}</pre>}
    </section>
    <section>
      <h2>Phase 5 notification scenarios</h2>
      <p>These are synthetic application events and mocked timestamps. No camera, user account, backend, database, or real study history is used.</p>
      <button onClick={() => setNotificationScenario(runSyntheticNotificationScenario())}>Run synthetic reminder, drowsiness, duplicate, snooze, recovery, feedback, and completion scenarios</button>
      <button onClick={() => setSessionScenario(runSyntheticSessionScenario())}>Run synthetic focus timer, pause/resume, completion, and cancellation scenarios</button>
      {sessionScenario && <section><h2>Phase 6 timer controller scenarios</h2><p>Synthetic controller/time values only; no camera, account, backend, or database.</p><pre>{JSON.stringify(sessionScenario, null, 2)}</pre></section>}
      {notificationScenario && <pre>{JSON.stringify(notificationScenario, null, 2)}</pre>}
    </section>
    <section>
      <h2>Sequential inference benchmark</h2>
      <p>Each pipeline warms up twice, then runs sequentially for the selected duration. Benchmark type is explicitly labeled; results reflect this browser and device only.</p>
      <div className="row"><label>Input <select value={benchmarkSource} onChange={(event) => setBenchmarkSource(event.target.value)} disabled={benchmarkRunning}><option value="image">Selected local image</option><option value="webcam">Live webcam (explicitly start it first)</option></select></label><label>Duration <select value={benchmarkDuration} onChange={(event) => setBenchmarkDuration(Number(event.target.value))} disabled={benchmarkRunning}><option value={10000}>10 seconds per pipeline</option><option value={15000}>15 seconds per pipeline</option><option value={20000}>20 seconds per pipeline</option></select></label><button onClick={runBenchmarks} disabled={!benchmarkInputReady || benchmarkRunning || !models.coreReady || !models.landmarksAvailable}>Start benchmark</button><button onClick={stopBenchmarks} disabled={!benchmarkRunning}>Stop benchmark</button></div>
      <div className="row"><button onClick={runEyeBenchmarks} disabled={!benchmarkInputReady || benchmarkRunning || !models.coreReady}>Compare MediaPipe alone and combined</button></div>
      {eyeBenchmarkResults.map((result) => <div key={String(result.combined)}>
        <h3>{result.combined ? "MediaPipe + face-api.js expressions" : "MediaPipe alone"} ? {result.source}</h3>
        <p>{result.dimensions} ? {result.valid}/{result.samples} valid ? {result.validHz.toFixed(2)} valid Hz ? maximum valid gap {result.validGap.max?.toFixed(1) ?? "?"} ms.</p>
        <p>Median/p95 inference: MediaPipe {result.eye.median?.toFixed(1) ?? "?"}/{result.eye.p95?.toFixed(1) ?? "?"} ms ? face-api.js {result.expression.median?.toFixed(1) ?? "?"}/{result.expression.p95?.toFixed(1) ?? "?"} ms ({result.expressionResults}/{result.expressionCalls} expression results).</p>
        {result.expressionError && <p role="status">Expression worker: {result.expressionError}</p>}
        <p>Browser refresh gap p95/max: {result.refreshGap.p95?.toFixed(1) ?? "?"}/{result.refreshGap.max?.toFixed(1) ?? "?"} ms.</p>
      </div>)}
      <p role="status">{benchmarkProgress}</p>
      {benchmarkResults.map((result) => <div key={result.pipeline}><h3>{result.pipeline} · {result.source}</h3><p>Input {result.dimensions}; backend: {result.backend}; calls: {result.completed}; failures: {result.failures}; elapsed: {(result.elapsedMs / 1000).toFixed(2)}s; actual rate: {result.observationsPerSecond.toFixed(2)} observations/s.</p><p>Latency avg {result.averageMs?.toFixed(2) ?? "—"} ms · median {result.medianMs?.toFixed(2) ?? "—"} ms · p95 {result.p95Ms?.toFixed(2) ?? "—"} ms · max {result.maxMs?.toFixed(2) ?? "—"} ms.</p><details><summary>Browser information</summary><code>{result.browser}</code></details></div>)}
      <p className="muted">Warm-up calls are excluded from metrics. Failed measured calls count as failures but not completed observations. No calls overlap.</p>
    </section>
    {diagnosticError && <section role="alert"><strong>Diagnostic notice:</strong> {diagnosticError}</section>}
    <section><h2>Diagnostic notes</h2><ul><li>One face is required for individual landmark and expression inspection; no-face and multi-face observations clear overlays.</li><li>The overlay uses the real source dimensions and mirrors coordinates for the mirrored webcam preview.</li><li>TensorFlow.js backend is reported through the installed face-api.js export when available.</li><li>Benchmarking is separate from the production monitoring scheduler; it does not claim live accuracy or guarantee a target rate.</li></ul></section>
  </main></>;
}

createRoot(document.getElementById("root")).render(<FocusMindDiagnostic />);
