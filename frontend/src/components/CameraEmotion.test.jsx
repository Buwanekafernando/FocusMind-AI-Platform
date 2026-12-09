import App from "../App";
import useMonitoring from "../hooks/useMonitoring";
import { MonitoringProvider } from "../context/MonitoringProvider";
import GlobalEyeAlarm from "./GlobalEyeAlarm";
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CameraEmotion from './CameraEmotion';
import { AuthProvider } from '../context/AuthContext';
import { AudioAlertService } from "../services/audioAlertService";
import api from '../services/api';
import { NotificationProvider } from '../context/NotificationContext';
import { StudySessionProvider } from '../context/StudySessionContext';
import { MemoryRouter } from 'react-router-dom';

const { loadDetector, loadExpressions, loadLandmarks, detectAllFaces } = vi.hoisted(() => ({
  loadDetector: vi.fn().mockResolvedValue(undefined),
  loadExpressions: vi.fn().mockResolvedValue(undefined),
  loadLandmarks: vi.fn().mockImplementation(async () => { return undefined; }),
  detectAllFaces: vi.fn(),
}));

vi.mock('face-api.js', () => ({
  nets: {
    tinyFaceDetector: { isLoaded: true, loadFromUri: loadDetector },
    faceExpressionNet: { isLoaded: true, loadFromUri: loadExpressions },
    faceLandmark68Net: { isLoaded: false, loadFromUri: loadLandmarks },
  },
  TinyFaceDetectorOptions: vi.fn(),
  detectAllFaces,
}));

const { createEyeTask, detectEyeFrame, closeEyeTask, loadExpressionModels, runExpressions } = vi.hoisted(() => ({
  createEyeTask: vi.fn(), detectEyeFrame: vi.fn(), closeEyeTask: vi.fn(), loadExpressionModels: vi.fn(), runExpressions: vi.fn(),
}));

vi.mock("../services/mediaPipeEyeMonitoring", async (importOriginal) => ({
  ...await importOriginal(), createMediaPipeLandmarker: createEyeTask,
}));
vi.mock("../services/expressionWorkerClient", () => ({ createExpressionWorker: loadExpressionModels }));

function mediaPipeEyes(ear) {
  const landmarks = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }));
  const height = ear * 0.04 * 640 / (2 * 480);
  const eye = (indices, x) => {
    const points = [[0, 0], [.01, -height], [.03, -height], [.04, 0], [.03, height], [.01, height]];
    indices.forEach((index, i) => { landmarks[index] = { x: x + points[i][0], y: .4 + points[i][1] }; });
  };
  eye([33, 160, 158, 133, 153, 144], .41);
  eye([362, 385, 387, 263, 373, 380], .55);
  landmarks[1] = { x: .5, y: .52 };
  return { faceLandmarks: [landmarks] };
}

function TestControls() {
  const { cameraAuthorized, cameraSuspended, resumeCamera, stopCamera } = useMonitoring();
  return <>{cameraSuspended && <button onClick={resumeCamera}>Resume Camera</button>}
    {cameraAuthorized && <button onClick={stopCamera}>Stop Camera</button>}</>;
}

const renderFocus = () => render(<MemoryRouter><AuthProvider><NotificationProvider><StudySessionProvider><MonitoringProvider><CameraEmotion /><TestControls /><GlobalEyeAlarm /></MonitoringProvider></StudySessionProvider></NotificationProvider></AuthProvider></MemoryRouter>);

let restorePlaybackQuality;

describe('Focus workspace monitoring privacy lifecycle', () => {
  beforeEach(() => {
    createEyeTask.mockResolvedValue({ detectForVideo: detectEyeFrame, close: closeEyeTask });
    loadExpressionModels.mockResolvedValue({ detect: runExpressions, close: vi.fn() });
    runExpressions.mockResolvedValue({ status: "no-face" });
    detectEyeFrame.mockReturnValue({ faceLandmarks: [] });
  });
  afterEach(() => {
    cleanup();
    restorePlaybackQuality?.();
    restorePlaybackQuality = undefined;
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    vi.clearAllMocks();
    localStorage.clear();
    window.history.replaceState({}, "", "/");
  });

  it('does not request camera permission before an active session and explicit consent', () => {
    const getUserMedia = vi.fn();
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    renderFocus();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(loadDetector).not.toHaveBeenCalled();
    expect(createEyeTask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Start Session' }));
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(screen.getByText(/camera-free session/i)).toBeInTheDocument();
  });

  it('requests video only after consent and stops the camera stream on unmount', async () => {
    const stop = vi.fn();
    const track = { stop, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const stream = { active: true, getTracks: () => [track] };
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const post = vi.spyOn(api, 'post');
    const { unmount } = renderFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Start Session' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /i consent to enable camera monitoring/i }));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
    expect(getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: false, video: expect.any(Object) }));
    expect(post).not.toHaveBeenCalled();
    unmount();
    expect(stop).toHaveBeenCalledOnce();
  });

  it("keeps the active session available when MediaPipe fails and never routes expressions into eye monitoring", async () => {
    createEyeTask.mockRejectedValueOnce(new Error("Missing model"));
    const track = { stop: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() };
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn().mockResolvedValue({ active: true, getTracks: () => [track] }) } });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    renderFocus();
    fireEvent.click(screen.getByRole("button", { name: "Start Session" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /i consent to enable camera monitoring/i }));
    expect(await screen.findByText(/MediaPipe eye monitoring unavailable/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pause Session" })).toBeEnabled();
    expect(runExpressions).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry eye model" }));
    await waitFor(() => expect(createEyeTask).toHaveBeenCalledTimes(2));
  });

  it.each(["initialization failure", "inference failure", "pending inference"])("raises and stops the alarm through expression %s", async (failure) => {
    vi.useFakeTimers();
    if (failure === "initialization failure") loadExpressionModels.mockRejectedValueOnce(new Error("Expression weights unavailable"));
    if (failure === "inference failure") runExpressions.mockRejectedValue(new Error("Expression backend unavailable"));
    if (failure === "pending inference") runExpressions.mockImplementation(() => new Promise(() => {}));
    const track = { stop: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const getUserMedia = vi.fn().mockResolvedValue({ active: true, getTracks: () => [track] });
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(2);
    vi.spyOn(HTMLMediaElement.prototype, "currentTime", "get").mockImplementation(() => performance.now() / 1000);
    const playbackQuality = HTMLVideoElement.prototype.getVideoPlaybackQuality;
    HTMLVideoElement.prototype.getVideoPlaybackQuality = () => ({ totalVideoFrames: Math.floor(performance.now() / 50) });
    restorePlaybackQuality = () => {
      if (playbackQuality) HTMLVideoElement.prototype.getVideoPlaybackQuality = playbackQuality;
      else delete HTMLVideoElement.prototype.getVideoPlaybackQuality;
    };
    vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(640);
    vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(480);
    vi.spyOn(AudioAlertService.prototype, "enable").mockResolvedValue(true);
    const play = vi.spyOn(AudioAlertService.prototype, "play").mockResolvedValue(true);
    const stop = vi.spyOn(AudioAlertService.prototype, "stopDrowsiness");
    detectEyeFrame.mockReturnValue(mediaPipeEyes(0.30));
    renderFocus();
    fireEvent.click(screen.getByRole("button", { name: "Start Session" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /i consent to enable camera monitoring/i }));
    await act(() => vi.advanceTimersByTimeAsync(1400));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Enable alarm audio" })));
    detectEyeFrame.mockReturnValue(mediaPipeEyes(0.08));
    await act(() => vi.advanceTimersByTimeAsync(4600));
    expect(screen.queryByRole("heading", { name: "Take a short break" })).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(800));
    expect(screen.getByRole("heading", { name: "Take a short break" })).toBeInTheDocument();
    expect(play).toHaveBeenCalledOnce();
    if (failure === "initialization failure") expect(runExpressions).not.toHaveBeenCalled();
    else expect(runExpressions).toHaveBeenCalledWith(expect.any(HTMLVideoElement), expect.any(Number), expect.objectContaining({ width: expect.any(Number), height: expect.any(Number) }));
    stop.mockClear();
    if (failure === "pending inference") {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      act(() => document.dispatchEvent(new Event("visibilitychange")));
      expect(stop).toHaveBeenCalled();
      expect(screen.queryByRole("heading", { name: "Take a short break" })).not.toBeInTheDocument();
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      act(() => document.dispatchEvent(new Event("visibilitychange")));
      expect(getUserMedia).toHaveBeenCalledOnce();
      fireEvent.click(screen.getByRole("button", { name: "Resume Camera" }));
      await act(() => vi.advanceTimersByTimeAsync(4800));
      expect(screen.queryByRole("heading", { name: "Take a short break" })).not.toBeInTheDocument();
      expect(play).toHaveBeenCalledOnce();
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      return;
    }
    detectEyeFrame.mockReturnValue(mediaPipeEyes(0.30));
    await act(() => vi.advanceTimersByTimeAsync(220));
    expect(screen.queryByRole("heading", { name: "Take a short break" })).not.toBeInTheDocument();
    expect(stop).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Pause Session" }));
    expect(closeEyeTask).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(getUserMedia).toHaveBeenCalledOnce();
  });

  it("preserves one camera across routes, warns from another route, then stops globally", async () => {
    vi.useFakeTimers();
    let frameCallback;
    const video = HTMLVideoElement.prototype;
    const requestFrame = vi.fn((callback) => { frameCallback = callback; return 1; });
    Object.defineProperty(video, "requestVideoFrameCallback", { configurable: true, value: requestFrame });
    Object.defineProperty(video, "cancelVideoFrameCallback", { configurable: true, value: vi.fn() });
    vi.spyOn(video, "play").mockResolvedValue(undefined);
    vi.spyOn(video, "readyState", "get").mockReturnValue(2);
    vi.spyOn(video, "videoWidth", "get").mockReturnValue(640);
    vi.spyOn(video, "videoHeight", "get").mockReturnValue(480);
    const track = { stop: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const getUserMedia = vi.fn().mockResolvedValue({ active: true, getTracks: () => [track] });
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
    const permission = vi.fn().mockResolvedValue("granted");
    const desktop = vi.fn(function () { this.close = vi.fn(); });
    desktop.permission = "granted";
    desktop.requestPermission = permission;
    vi.stubGlobal("Notification", desktop);
    vi.spyOn(AudioAlertService.prototype, "enable").mockResolvedValue(true);
    const play = vi.spyOn(AudioAlertService.prototype, "play").mockResolvedValue(true);
    const stopAudio = vi.spyOn(AudioAlertService.prototype, "stopDrowsiness");
    localStorage.setItem("token", `header.${btoa(JSON.stringify({ sub: "student@example.com", exp: Date.now() / 1000 + 3600 }))}.signature`);
    window.history.replaceState({}, "", "/focus");
    render(<App />);
    try {
      fireEvent.click(screen.getByRole("button", { name: "Start Session" }));
      fireEvent.click(screen.getByRole("checkbox", { name: /i consent to enable camera monitoring/i }));
      fireEvent.click(screen.getByRole("checkbox", { name: /allow camera monitoring in other tabs/i }));
      expect(permission).not.toHaveBeenCalled();
      await act(async () => fireEvent.click(screen.getByRole("checkbox", { name: /show break and wellness reminders/i })));
      expect(permission).toHaveBeenCalledOnce();
      await act(() => vi.advanceTimersByTimeAsync(50));
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Enable alarm audio" })));
      fireEvent.click(screen.getByRole("button", { name: "Pause Session" }));
      fireEvent.click(screen.getByRole("button", { name: "Resume Session" }));
      await act(() => vi.advanceTimersByTimeAsync(50));
      expect(track.stop).toHaveBeenCalledOnce();
      track.stop.mockClear();
      fireEvent.click(screen.getByRole("link", { name: "Dashboard", exact: true }));
      expect(screen.getByRole("link", { name: "Open active focus session" })).toBeInTheDocument();
      expect(track.stop).not.toHaveBeenCalled();
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      act(() => document.dispatchEvent(new Event("visibilitychange")));
      let presentedFrames = 0;
      const deliverFrames = (count, eye) => act(async () => {
        detectEyeFrame.mockReturnValue(mediaPipeEyes(eye));
        for (let frame = 0; frame < count; frame++) {
          presentedFrames++;
          frameCallback(performance.now(), { presentedFrames, mediaTime: presentedFrames / 5 });
          await vi.advanceTimersByTimeAsync(200);
        }
      });
      await deliverFrames(8, 0.30);
      expect(screen.getByText("Background monitoring active")).toBeInTheDocument();
      await deliverFrames(24, 0.08);
      expect(play).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(screen.getByText("Monitoring interrupted")).toBeInTheDocument();
      await deliverFrames(30, 0.08);
      expect(screen.getByRole("heading", { name: "Take a short break" })).toBeInTheDocument();
      expect(play).toHaveBeenCalledOnce();
      expect(desktop).toHaveBeenCalledWith("FocusMind", expect.objectContaining({ body: "Take a short break", silent: true }));
      stopAudio.mockClear();
      await deliverFrames(2, 0.30);
      expect(stopAudio).toHaveBeenCalled();
      expect(screen.queryByRole("heading", { name: "Take a short break" })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Stop Camera" }));
      expect(track.stop).toHaveBeenCalledOnce();
      expect(screen.getByText("Camera disabled")).toBeInTheDocument();
    } finally {
      cleanup();
      delete video.requestVideoFrameCallback;
      delete video.cancelVideoFrameCallback;
      vi.unstubAllGlobals();
    }
  });

  it('handles denied camera permission with an option to continue without monitoring', async () => {
    const getUserMedia = vi.fn().mockRejectedValue(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    renderFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Start Session' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /i consent to enable camera monitoring/i }));
    expect(await screen.findByText(/camera permission was denied/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Pause Session" }));
    fireEvent.click(screen.getByRole("button", { name: "Resume Session" }));
    expect(await screen.findByRole("button", { name: "Resume Camera" })).toBeEnabled();
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(screen.getByText(/camera-free session/i)).toBeInTheDocument();
  });

  it('stops camera tracks when a session is paused or completed', async () => {
    const stop = vi.fn();
    const track = { stop, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const stream = { active: true, getTracks: () => [track] };
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const { unmount } = renderFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Start Session' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /i consent to enable camera monitoring/i }));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Pause Session' }));
    await waitFor(() => expect(stop).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Resume Session' }));
    expect(screen.queryByRole("button", { name: "Resume Camera" })).not.toBeInTheDocument();
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'End Session' }));
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(2));
    unmount();
  });

  it("automatically restarts after a manual break and retains consent for this session only", async () => {
    const track = { stop: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const getUserMedia = vi.fn().mockResolvedValue({ active: true, getTracks: () => [track] });
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    renderFocus();
    fireEvent.click(screen.getByRole("button", { name: "Start Session" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /i consent to enable camera monitoring/i }));
    fireEvent.click(screen.getByRole("checkbox", { name: /allow camera monitoring in other tabs/i }));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Take Break" }));
    expect(track.stop).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Skip Break" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue Focus" }));
    expect(screen.getByRole("checkbox", { name: /allow camera monitoring in other tabs/i })).toBeChecked();
    expect(screen.queryByRole("button", { name: "Resume Camera" })).not.toBeInTheDocument();
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    act(() => document.dispatchEvent(new Event("freeze")));
    expect(track.stop).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "End Session" }));
    fireEvent.click(screen.getByRole("button", { name: "Start Session" }));
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("checkbox", { name: /i consent to enable camera monitoring/i })).not.toBeChecked();
  });

  it("keeps an explicitly stopped camera off after timer resume", async () => {
    const track = { stop: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const getUserMedia = vi.fn().mockResolvedValue({ active: true, getTracks: () => [track] });
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    renderFocus();
    fireEvent.click(screen.getByRole("button", { name: "Start Session" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /i consent to enable camera monitoring/i }));
    fireEvent.click(screen.getByRole("checkbox", { name: /allow camera monitoring in other tabs/i }));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Stop Camera" }));
    fireEvent.click(screen.getByRole("button", { name: "Pause Session" }));
    fireEvent.click(screen.getByRole("button", { name: "Resume Session" }));
    expect(track.stop).toHaveBeenCalledOnce();
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(screen.getByRole("checkbox", { name: /allow camera monitoring in other tabs/i })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Resume Camera" }));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
  });

  it("recovers automatically over consecutive scheduled breaks, then respects revoked consent", async () => {
    vi.useFakeTimers();
    let live = 0;
    const getUserMedia = vi.fn(async () => {
      expect(live).toBe(0);
      live++;
      const track = { stop: vi.fn(() => { live--; }), addEventListener: vi.fn(), removeEventListener: vi.fn() };
      return { active: true, getTracks: () => [track] };
    });
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    renderFocus();
    fireEvent.click(screen.getByRole("button", { name: /custom/i }));
    fireEvent.change(screen.getByLabelText("Focus minutes"), { target: { value: 5 } });
    fireEvent.change(screen.getByLabelText("Short break minutes"), { target: { value: 1 } });
    fireEvent.click(screen.getByLabelText("Start scheduled breaks automatically"));
    fireEvent.click(screen.getByLabelText("Start next focus interval automatically after breaks"));
    fireEvent.click(screen.getByRole("button", { name: "Start Session" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /i consent to enable camera monitoring/i }));
    await act(() => vi.advanceTimersByTimeAsync(1));
    for (const expected of [2, 3]) {
      await act(() => vi.advanceTimersByTimeAsync(300_000));
      expect(live).toBe(0);
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(live).toBe(1);
      expect(getUserMedia).toHaveBeenCalledTimes(expected);
    }
    fireEvent.click(screen.getByRole("checkbox", { name: /i consent to enable camera monitoring/i }));
    fireEvent.click(screen.getByRole("button", { name: "Pause Session" }));
    fireEvent.click(screen.getByRole("button", { name: "Resume Session" }));
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(live).toBe(0);
    expect(getUserMedia).toHaveBeenCalledTimes(3);
  });

  it('stops camera tracks on logout and when the tab becomes hidden', async () => {
    const stop = vi.fn();
    const track = { stop, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const stream = { active: true, getTracks: () => [track] };
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const { unmount } = renderFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Start Session' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /i consent to enable camera monitoring/i }));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(stop).toHaveBeenCalledOnce());
    expect(screen.getByRole('button', { name: 'Pause Session' })).toBeEnabled();
    expect(screen.getByRole('checkbox', { name: /i consent to enable camera monitoring/i })).toBeChecked();
    expect(screen.queryByRole('button', { name: 'Resume Session' })).not.toBeInTheDocument();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(getUserMedia).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Resume Camera' }));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    window.dispatchEvent(new Event('auth:logout'));
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(2));
    unmount();
  });
});
