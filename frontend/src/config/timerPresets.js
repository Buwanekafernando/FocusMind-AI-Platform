export const TIMER_PRESETS = Object.freeze({
  quick: { label: "Quick Focus", focusSeconds: 15 * 60, shortBreakSeconds: 5 * 60, longBreakSeconds: 15 * 60, focusCycles: 1, longBreakEvery: 4 },
  pomodoro: { label: "Pomodoro", focusSeconds: 25 * 60, shortBreakSeconds: 5 * 60, longBreakSeconds: 15 * 60, focusCycles: 4, longBreakEvery: 4 },
  extended: { label: "Extended Focus", focusSeconds: 50 * 60, shortBreakSeconds: 10 * 60, longBreakSeconds: 20 * 60, focusCycles: 2, longBreakEvery: 4 },
  deep: { label: "Deep Study", focusSeconds: 90 * 60, shortBreakSeconds: 15 * 60, longBreakSeconds: 30 * 60, focusCycles: 1, longBreakEvery: 4 },
});

export const DEFAULT_SESSION_CONFIG = Object.freeze({
  mode: "pomodoro", title: "Study session", subjectLabel: "", taskId: null, taskTitle: "", subjectId: null, studyPlanOccurrenceId: null, studyPlanRevision: null, studyPlanTitle: "",
  focusSeconds: TIMER_PRESETS.pomodoro.focusSeconds,
  shortBreakSeconds: TIMER_PRESETS.pomodoro.shortBreakSeconds,
  longBreakSeconds: TIMER_PRESETS.pomodoro.longBreakSeconds,
  focusCycles: TIMER_PRESETS.pomodoro.focusCycles, longBreakEvery: TIMER_PRESETS.pomodoro.longBreakEvery,
  cameraPreference: false, completionSound: false, autoBreakStart: false, autoNextFocus: false,
});

const bounds = {
  focusSeconds: [5 * 60, 120 * 60],
  shortBreakSeconds: [60, 30 * 60],
  longBreakSeconds: [5 * 60, 60 * 60],
  focusCycles: [1, 12],
  longBreakEvery: [1, 12],
};

export function validateSessionConfig(input = {}, base = DEFAULT_SESSION_CONFIG) {
  const result = { ...base };
  if (input.mode === "stopwatch" || input.mode === "custom" || Object.hasOwn(TIMER_PRESETS, input.mode)) result.mode = input.mode;

  if ("title" in input && typeof input.title === "string") result.title = input.title.trim().slice(0, 80) || "Study session";
  if ("subjectLabel" in input && typeof input.subjectLabel === "string") result.subjectLabel = input.subjectLabel.trim().slice(0, 80);
  if (typeof input.taskTitle === "string") result.taskTitle = input.taskTitle.slice(0, 120);
  for (const key of ["taskId", "subjectId", "studyPlanOccurrenceId"]) if (key in input) result[key] = typeof input[key] === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(input[key]) ? input[key] : null;
  if (typeof input.studyPlanTitle === "string") result.studyPlanTitle = input.studyPlanTitle.slice(0, 120);
  if ("studyPlanRevision" in input) result.studyPlanRevision = Number.isInteger(input.studyPlanRevision) && input.studyPlanRevision >= 0 ? input.studyPlanRevision : null;
  for (const [key, [min, max]] of Object.entries(bounds)) {
    const lower = key === "focusSeconds" && result.studyPlanOccurrenceId ? 1 : min;
    if (key in input && Number.isInteger(Number(input[key])) && Number(input[key]) >= lower && Number(input[key]) <= max) result[key] = Number(input[key]);
  }
  for (const key of ["cameraPreference", "completionSound", "autoBreakStart", "autoNextFocus"]) if (key in input && typeof input[key] === "boolean") result[key] = input[key];
  return result;
}

export function configForMode(mode, current = DEFAULT_SESSION_CONFIG) {
  if (mode === "stopwatch") return validateSessionConfig({ mode }, current);
  if (mode === "custom") return validateSessionConfig({ ...current, mode }, current);
  const preset = TIMER_PRESETS[mode];
  return preset ? validateSessionConfig({ ...preset, mode }, current) : current;
}
