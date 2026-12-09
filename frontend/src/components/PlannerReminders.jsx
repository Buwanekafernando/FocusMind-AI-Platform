import { useEffect } from "react";
import { useAccountStudy } from "../context/accountStudyState";
import useNotifications from "../hooks/useNotifications";
import { addCalendarDays, calendarDate } from "../utils/plannerCalendar";

export default function PlannerReminders() {
  const { enabled, request, revision } = useAccountStudy() ?? {};
  const { preferences, ingest } = useNotifications();
  const allowed = preferences.enabled && preferences.planReminders;
  useEffect(() => {
    if (!enabled || !allowed) return undefined;
    const controller = new AbortController();
    let running = false;
    const check = async () => {
      if (running || controller.signal.aborted) return;
      running = true;
      const today = calendarDate(new Date());
      const params = { first: addCalendarDays(today, -1), before: addCalendarDays(today, 2), status: "scheduled" };
      try {
        let page = 1;
        let more = true;
        while (more && !controller.signal.aborted) {
          const { data } = await request({ url: "/api/planner/occurrences", params: { ...params, page }, signal: controller.signal });
          for (const item of data.items) {
            const lead = item.start_ms - Date.now();
            if (controller.signal.aborted || item.kind !== "scheduled" || lead <= 0 || lead > 900_000) continue;
            const result = await request({ url: `/api/planner/occurrences/${item.id}/claim-reminder`,
              method: "post", signal: controller.signal });
            if (result.data.claimed && !controller.signal.aborted) ingest({
              id: `planner-${item.id}-${result.data.key}`, type: "STUDY_PLAN_UPCOMING",
              source: "study-planner", timestamp: Date.now(), metadata: { deadlineAt: item.start_ms },
            });
          }
          more = data.has_more;
          page++;
        }
      } catch { /* Retry on the next check. */ }
      finally { running = false; }
    };
    void check();
    const timer = window.setInterval(check, 30_000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, [allowed, enabled, request, revision, ingest]);
  return null;
}
