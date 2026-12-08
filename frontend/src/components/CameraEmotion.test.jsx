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

const renderFocus = () => render(<MemoryRouter><AuthProvider><NotificationProvider><StudySessionProvider><CameraEmotion /></StudySessionProvider></NotificationProvider></AuthProvider></MemoryRouter>);

describe('Focus workspace monitoring privacy lifecycle', () => {
  beforeEach(() => {
    createEyeTask.mockResolvedValue({ detectForVideo: detectEyeFrame, close: closeEyeTask });
    loadExpressionModels.mockResolvedValue({ detect: runExpressions, close: vi.fn() });
    runExpressions.mockResolvedValue({ status: "no-face" });
    detectEyeFrame.mockReturnValue({ faceLandmarks: [] });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    vi.clearAllMocks();
    localStorage.clear();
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

  it('handles denied camera permission with an option to continue without monitoring', async () => {
    const getUserMedia = vi.fn().mockRejectedValue(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    renderFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Start Session' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /i consent to enable camera monitoring/i }));
    expect(await screen.findByText(/camera permission was denied/i)).toBeInTheDocument();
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
    fireEvent.click(screen.getByRole('checkbox', { name: /i consent to enable camera monitoring/i }));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'End Session' }));
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(2));
    unmount();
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
