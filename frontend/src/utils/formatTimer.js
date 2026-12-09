export function formatTimer(milliseconds = 0, { countdown = false } = {}) {
  const seconds = (countdown ? Math.ceil : Math.floor)(Math.max(0, milliseconds ?? 0) / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}
