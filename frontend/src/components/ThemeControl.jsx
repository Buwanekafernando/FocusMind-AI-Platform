import { useEffect, useState } from "react";
import { SunMoon } from "lucide-react";

const key = "focusmind-theme";
export default function ThemeControl({ compact = false }) {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme ?? "system");
  useEffect(() => {
    const sync = () => setTheme(document.documentElement.dataset.theme ?? "system");
    window.addEventListener("focusmind-theme", sync);
    return () => window.removeEventListener("focusmind-theme", sync);
  }, []);
  return <label className={`theme-control ${compact ? "theme-control-compact" : ""}`}>
    <SunMoon size={17} aria-hidden="true" /><span className={compact ? "sr-only" : ""}>Theme</span>
    <select aria-label={compact ? "Color theme" : undefined} value={theme} onChange={(event) => {
      document.documentElement.dataset.theme = event.target.value;
      localStorage.setItem(key, event.target.value);
      window.dispatchEvent(new Event("focusmind-theme"));
    }}><option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option></select>
  </label>;
}
