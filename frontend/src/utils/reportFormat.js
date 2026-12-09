export function duration(seconds) {
  if (seconds == null || !Number.isFinite(seconds)) return "Unavailable";
  const whole = Math.round(Math.abs(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  const remainder = whole % 60;
  return `${seconds < 0 ? "−" : ""}${hours ? `${hours}h ` : ""}${minutes ? `${minutes}m ` : ""}${remainder || !whole ? `${remainder}s` : ""}`.trim();
}
