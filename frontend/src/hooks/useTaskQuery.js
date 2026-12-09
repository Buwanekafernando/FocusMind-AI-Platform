import { useEffect, useState } from "react";
import { useAccountStudy } from "../context/accountStudyState";
import { localDateKey } from "../services/sessionController";

export function useTaskQuery(url, params, allPages = false) {
  const { enabled, request, revision } = useAccountStudy() ?? {};
  const query = JSON.stringify(params ?? {});
  const queryKey = JSON.stringify([url, query, allPages]);
  const key = JSON.stringify([queryKey, revision]);
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!enabled || !url) return undefined;
    const controller = new AbortController();
    const load = async () => {
      try {
        const options = { url, params: JSON.parse(query), signal: controller.signal };
        const { data } = await request(options);
        if (allPages && data.has_more) {
          const items = [...data.items];
          let hasMore = data.has_more;
          for (let page = 2; hasMore; page++) {
            const response = await request({ ...options, params: { ...options.params, page } });
            items.push(...response.data.items);
            hasMore = response.data.has_more;
          }
          if (!controller.signal.aborted) setResult({ key, queryKey, data: { ...data, items } });
        } else if (!controller.signal.aborted) setResult({ key, queryKey, data });
      } catch {
        if (!controller.signal.aborted) setResult({ key, queryKey, error: true });
      }
    };
    void load();
    return () => controller.abort();
  }, [enabled, key, query, queryKey, request, url, allPages]);
  return result?.queryKey === queryKey && (result.key === key || result.data)
    ? result : { loading: Boolean(enabled && url) };
}

export const useTaskLabels = (collection) => useTaskQuery(`/api/${collection}`, {}, true);

export function useTaskDate() {
  const [today, setToday] = useState(() => localDateKey(Date.now()));
  useEffect(() => {
    const update = () => setToday(localDateKey(Date.now()));
    window.addEventListener("focus", update);
    const timer = window.setInterval(update, 60_000);
    return () => { window.removeEventListener("focus", update); window.clearInterval(timer); };
  }, []);
  return today;
}

export function taskError(error, fallback) {
  const detail = error?.response?.data?.detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail) && detail.length) return detail.map((entry) =>
    `${entry.loc?.at(-1) ?? "Field"}: ${entry.msg}`).join(". ");
  return fallback;
}
