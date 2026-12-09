import useNotifications from "../hooks/useNotifications";

const toggles = [
  ["enabled", "Enable notifications"], ["planReminders", "Upcoming scheduled study plans"], ["drowsiness", "Drowsiness notifications"], ["breakReminders", "Study break reminders"],
  ["hydration", "Hydration reminders"], ["eyeRelaxation", "Eye relaxation reminders"], ["stretching", "Stretch reminders"],
  ["monitoringQuality", "Monitoring quality guidance"], ["wellbeingPrompts", "Optional well-being prompts"],
  ["drowsinessAudioAllowed", "Allow audible drowsiness alerts (still requires in-session enable)"],
  ["timerSoundsAllowed", "Allow focus timer completion sounds"]
];
const intervalOptions = [
  ["breakIntervalMinutes", "Study break interval (minutes)", [15, 25, 30, 50]],
  ["hydrationIntervalMinutes", "Hydration reminder interval (minutes)", [30, 45, 60, 90]],
  ["eyeRelaxationIntervalMinutes", "Eye relaxation interval (minutes)", [15, 20, 30, 40]],
  ["stretchingIntervalMinutes", "Stretch reminder interval (minutes)", [30, 45, 50, 60]],
];

export default function NotificationPreferences() {
  const { preferences, updatePreferences } = useNotifications();
  return <section className="content-card notification-preferences" aria-labelledby="notification-preferences-title">
    <h2 id="notification-preferences-title">Notification preferences</h2>
    <p>Reminder settings are saved to your account. Browser notification permission and audio activation remain device-specific. Study plan reminders may be delayed or missed while the app is closed or suspended.</p>
    <div className="preference-toggle-list">{toggles.map(([key, label]) => <label key={key}><input type="checkbox" checked={preferences[key]} onChange={(event) => updatePreferences({ [key]: event.target.checked })} /> {label}</label>)}</div>
    <div className="preference-intervals">{intervalOptions.map(([key, label, options]) => <label key={key}>{label}<select value={preferences[key]} onChange={(event) => updatePreferences({ [key]: Number(event.target.value) })}>{options.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>)}</div>
    <label className="preference-range">Audible alert volume <input type="range" min="0" max="0.3" step="0.01" value={preferences.audioVolume} onChange={(event) => updatePreferences({ audioVolume: Number(event.target.value) })} /> <span>{Math.round(preferences.audioVolume * 100)}%</span></label>
    <label>Routine reminder snooze<select value={preferences.snoozeMinutes} onChange={(event) => updatePreferences({ snoozeMinutes: Number(event.target.value) })}><option value="5">5 minutes</option><option value="10">10 minutes</option><option value="15">15 minutes</option></select></label>
  </section>;
}
