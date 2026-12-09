import { createContext } from "react";

const noop = () => false;
export default createContext({
  snapshot: { phase: "READY", config: null, record: null, summary: null }, history: [],
  dailyGoalMinutes: null, dailyGoalProgressSeconds: 0, configure: noop, start: noop,
  pause: noop, resume: noop, takeBreak: noop, skipBreak: noop, continueNext: noop,
  endEarly: noop, cancel: noop, clearHistory: noop, setDailyGoal: noop, reset: noop,
  recordMonitoringObservation: noop, clearMonitoringContinuity: noop, recordExpressionObservation: noop,
  setMonitoringExpected: noop, recordDrowsinessEvent: noop, recordIncorrectAlert: noop,
});
