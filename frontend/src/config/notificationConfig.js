export const NOTIFICATION_LIMIT = 100;
export const NOTIFICATION_EXPIRY_MS = 24 * 60 * 60 * 1000;
export const MONITORING_QUALITY_SUSTAIN_MS = 10_000;
export const DEFAULT_NOTIFICATION_PREFERENCES = Object.freeze({
  enabled: true,
  planReminders: false,
  drowsiness: true,
  breakReminders: true,
  breakIntervalMinutes: 25,
  hydration: true,
  hydrationIntervalMinutes: 60,
  eyeRelaxation: true,
  eyeRelaxationIntervalMinutes: 20,
  stretching: true,
  stretchingIntervalMinutes: 50,
  monitoringQuality: true,
  wellbeingPrompts: true,
  drowsinessAudioAllowed: true,
  timerSoundsAllowed: false,
  audioVolume: 0.12,
  snoozeMinutes: 5,
});

export const NOTIFICATION_RULES = Object.freeze({
  drowsiness: { category: "drowsiness", priority: "high", cooldownMs: 30_000 },
  repeatedDrowsiness: { category: "drowsiness", priority: "high", cooldownMs: 30_000 },
  monitoringQuality: { category: "monitoring-quality", priority: "medium", cooldownMs: 60_000 },
  planReminder: { category: "study-plan", priority: "medium", cooldownMs: 0 },
  studyBreak: { category: "study-break", priority: "medium", cooldownMs: 25 * 60_000 },
  hydration: { category: "hydration", priority: "low", cooldownMs: 60 * 60_000 },
  eyeRelaxation: { category: "eye-relaxation", priority: "low", cooldownMs: 20 * 60_000 },
  stretching: { category: "stretching", priority: "low", cooldownMs: 50 * 60_000 },
  wellbeing: { category: "wellbeing", priority: "low", cooldownMs: 60_000 },
  sessionCompleted: { category: "session-progress", priority: "low", cooldownMs: 0 },
  focusIntervalCompleted: { category: "session-progress", priority: "medium", cooldownMs: 0 },
  breakCompleted: { category: "session-progress", priority: "low", cooldownMs: 0 },
  studyGoalReached: { category: "study-goal", priority: "low", cooldownMs: 0 },
});

export const RECOMMENDATION_MESSAGES = Object.freeze({
  planReminder: { title: "Study plan starts soon", message: "Open your study planner to review the upcoming session." },
  shortBreak: { title: "Study break", message: "You have been studying for 25 minutes. Consider taking a short break." },
  longBreak: { title: "Longer break", message: "You have been studying for a while. Consider taking a longer break or stretching if comfortable." },
  hydration: { title: "Water reminder", message: "Remember to drink some water if you need it." },
  eyeRelaxation: { title: "Eye rest", message: "Give your eyes a short rest. Look at something farther away for about 20 seconds." },
  stretching: { title: "Stretch reminder", message: "You have been studying for a while. Consider standing up and stretching if comfortable." },
  drowsiness: { title: "Eye closure detected", message: "A prolonged eye closure was detected. If you are tired, consider pausing or ending your session to rest." },
  repeatedDrowsiness: { title: "Consider resting", message: "Several prolonged eye closures have been detected. If you are feeling tired, consider ending your study session and getting some rest." },
  monitoringQuality: { title: "Monitoring unavailable", message: "Eye monitoring is temporarily unavailable. Adjust your camera position or lighting if you want to continue monitoring. Camera-free study is also available." },
  wellbeing: { title: "Thanks for checking in", message: "Your check-in is optional. Take a moment at your own pace." },
  sessionCompleted: { title: "Session complete", message: "Your study session has ended. Take a break before your next session if you need one." },
  focusIntervalCompleted: { title: "Focus interval complete", message: "Your planned focus interval is complete. Take a break or continue when you are ready." },
  breakCompleted: { title: "Break complete", message: "Your break has ended. Continue to another focus interval when you are ready." },
  studyGoalReached: { title: "Daily study goal reached", message: "You have reached your temporary recorded study-time goal for today." },
});

export const FUTURE_EVENT_TYPES = Object.freeze([
  "TASK_DEADLINE_APPROACHING", "TASK_OVERDUE", "TASK_COMPLETED", "STUDY_GOAL_REACHED",
  "FOCUS_INTERVAL_STARTED", "FOCUS_INTERVAL_COMPLETED", "BREAK_STARTED", "BREAK_COMPLETED",
]);
