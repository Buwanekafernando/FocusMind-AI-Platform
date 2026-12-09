export const calendarDate = (date) => date.toISOString().slice(0, 10);
const calendarObject = (value) => new Date(`${value}T00:00:00Z`);

export function addCalendarDays(value, days) {
  const date = calendarObject(value);
  date.setUTCDate(date.getUTCDate() + days);
  return calendarDate(date);
}

export function calendarRange(selected, view) {
  if (view === "day") return { first: selected, before: addCalendarDays(selected, 1) };
  const date = calendarObject(selected);
  if (view === "week") {
    const first = addCalendarDays(selected, -((date.getUTCDay() + 6) % 7));
    return { first, before: addCalendarDays(first, 7) };
  }
  const month = `${selected.slice(0, 7)}-01`;
  const firstDate = calendarObject(month);
  const first = addCalendarDays(month, -((firstDate.getUTCDay() + 6) % 7));
  return { first, before: addCalendarDays(first, 42) };
}

export function moveCalendar(selected, view, direction) {
  if (view !== "month") return addCalendarDays(selected, (view === "week" ? 7 : 1) * direction);
  const date = calendarObject(`${selected.slice(0, 7)}-01`);
  date.setUTCMonth(date.getUTCMonth() + direction);
  return calendarDate(date);
}

export function formatCalendarDate(value, options = { dateStyle: "medium" }) {
  return new Intl.DateTimeFormat(undefined, { ...options, timeZone: "UTC" }).format(calendarObject(value));
}

export function studyMinutes(seconds) {
  const value = Math.max(0, Number(seconds) || 0);
  const minutes = Math.floor(value / 60);
  return value > 0 && minutes === 0 ? "<1 min" : `${minutes} min`;
}

export const planStatus = (status) => ({
  scheduled: "Scheduled", "in-progress": "In progress", partial: "Partial",
  missed: "Missed", completed: "Completed", cancelled: "Cancelled",
})[status] ?? status;
