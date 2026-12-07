import { useEffect } from "react";
import useNotifications from "./useNotifications";

export default function useAudioAlert({ active, allowed = true, volume: configuredVolume = 0.12 }) {
  const { stopDrowsinessAudio, playDrowsinessAudio, audioEnabled, audioStatus, audioPlayedCount, enableAudio, playTestSound, setAudioVolume, disableAudio } = useNotifications();

  useEffect(() => {
    if (!active || !allowed) return undefined;
    return () => stopDrowsinessAudio({ includeTest: true });
  }, [active, allowed, stopDrowsinessAudio]);

  const play = async (eventId) => {
    if (!active || !allowed) return false;
    return playDrowsinessAudio(eventId);
  };

  return {
    allowed,
    enabled: audioEnabled && allowed,
    volume: configuredVolume,
    status: !allowed ? "Disabled in notification preferences" : configuredVolume === 0 ? "Volume is zero" : audioStatus,
    playedCount: audioPlayedCount,
    enable: enableAudio,
    test: () => active && allowed && playTestSound(),
    canTest: active && allowed,
    stop: stopDrowsinessAudio,
    play,
    setVolume: setAudioVolume,
    disable: disableAudio,
  };
}
