import { useCallback, useEffect, useRef, useState } from "react";
import { MONITORING_THRESHOLDS } from "../config/monitoringConfig";

export default function useCamera({ enabled, videoRef, onStream, onUnavailable, onStopped, restartKey = 0, allowHidden = false } = {}) {
  const generationRef = useRef(0);
  const pendingAcquisition = useRef(Promise.resolve());
  const streamRef = useRef(null);
  const [status, setStatus] = useState("inactive");
  const hiddenAllowed = useRef(allowHidden);
  useEffect(() => { hiddenAllowed.current = allowHidden; }, [allowHidden]);
  const onStoppedRef = useRef(onStopped);
  useEffect(() => { onStoppedRef.current = onStopped; }, [onStopped]);

  const stop = useCallback(() => {
    generationRef.current += 1;
    const stream = streamRef.current;
    streamRef.current = null;
    stream?.getTracks().forEach((track) => track.stop());
    if (videoRef?.current) videoRef.current.srcObject = null;
    setStatus("inactive");
    onStoppedRef.current?.();
  }, [videoRef]);

  useEffect(() => {
    if (!enabled) return undefined;
    const generation = ++generationRef.current;
    let disposed = false;
    let stream = null;
    const videoElement = videoRef.current;
    const onVisibility = () => {
      if (document.visibilityState === "hidden" && !hiddenAllowed.current) stop();
    };
    const onTrackEnded = () => {
      if (disposed || generation !== generationRef.current) return;
      stop();
      onUnavailable?.("disconnected", "Camera disconnected. You can continue studying without monitoring.");
    };
    const start = async () => {
      if (disposed || generation !== generationRef.current || (document.visibilityState === "hidden" && !hiddenAllowed.current)) return;
      if (!window.isSecureContext && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") {
        onUnavailable?.("unavailable", "Camera access requires HTTPS or localhost."); return;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        onUnavailable?.("unavailable", "This browser does not support camera access."); return;
      }
      setStatus("requesting");
      try {
        stream = await navigator.mediaDevices.getUserMedia(MONITORING_THRESHOLDS.cameraConstraints);
        if (disposed || generation !== generationRef.current || (document.visibilityState === "hidden" && !hiddenAllowed.current)) {
          stream.getTracks().forEach((track) => track.stop()); return;
        }
        streamRef.current = stream;
        const video = videoElement;
        if (!video) { stop(); return; }
        video.srcObject = stream;
        stream.getTracks().forEach((track) => track.addEventListener("ended", onTrackEnded, { once: true }));
        void video.play()?.catch(() => {});
        if (disposed || generation !== generationRef.current) return;
        setStatus("active");
        onStream?.(stream);
      } catch (error) {
        if (disposed || generation !== generationRef.current) return;
        const message = error?.name === "NotAllowedError" ? "Camera permission was denied. You can continue without monitoring."
          : error?.name === "NotFoundError" ? "No camera was found. You can continue without monitoring."
            : "Camera unavailable. You can continue studying without monitoring.";
        const status = error?.name === "NotAllowedError" ? "permission-denied" : "unavailable";
        setStatus(status);
        onUnavailable?.(status, message);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", stop);
    document.addEventListener("freeze", stop);
    pendingAcquisition.current = pendingAcquisition.current.then(start);
    return () => {
      disposed = true;
      generationRef.current += 1;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", stop);
      document.removeEventListener("freeze", stop);
      stream?.getTracks().forEach((track) => track.removeEventListener("ended", onTrackEnded));
      if (streamRef.current === stream) {
        streamRef.current = null;
        stream?.getTracks().forEach((track) => track.stop());
      }
      if (videoElement) videoElement.srcObject = null;
      onStopped?.();
    };
  }, [enabled, onStream, onUnavailable, onStopped, restartKey, stop, videoRef]);

  return { status: enabled ? status : "inactive", stop };
}
