import { useEffect, useState } from "react";
import { SunMoon } from "lucide-react";

import { useAccountStudy } from "../context/accountStudyState";

const key = "focusmind-theme";
export default function ThemeControl({ compact = false }) {
  const account = useAccountStudy();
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
      if (account?.enabled) account.updateSettings({ theme: event.target.value });
      else localStorage.setItem(key, event.target.value);
      window.dispatchEvent(new Event("focusmind-theme"));
    }}><option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option></select>
  </label>;
}
