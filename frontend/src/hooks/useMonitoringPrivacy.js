import { useCallback, useEffect, useRef, useState } from "react";

export function useMonitoringPrivacy(accountId, request) {
  const [consent, setConsent] = useState(null);
  const [privacyRevision, setPrivacyRevision] = useState(0);
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [pausedLocally, setPausedLocally] = useState(false);
  const channel = useRef(null);
  const generation = useRef(0);
  const finalizer = useRef(null);
  const consentRef = useRef(null);
  const changing = useRef(false);
  const latestRead = useRef(0);
  const payloads = useRef(new Map());
  const uploads = useRef(new Set());
  const clear = useCallback((notify = true) => {
    generation.current++;
    finalizer.current?.(null);
    payloads.current.clear();
    for (const controller of uploads.current) controller.abort();
    uploads.current.clear();
    if (notify) setPrivacyRevision((value) => value + 1);
  }, []);
  const load = useCallback(async (signal) => {
    const current = generation.current;
    const read = ++latestRead.current;
    const applicable = () => !signal?.aborted && !changing.current && current === generation.current && read === latestRead.current;
    try {
      const { data } = await request({ url: "/api/monitoring/consent", signal });
      if (applicable() && typeof data.available === "boolean") {
        const prior = consentRef.current;
        if (prior && (prior.generation !== data.generation || prior.enabled !== data.enabled)) clear();
        consentRef.current = data;
        setConsent(data);
      }
    } catch {
      if (applicable() && consentRef.current?.enabled) {
        clear();
        consentRef.current = null;
        setConsent(null);
      }
    }
  }, [request, clear]);
  useEffect(() => {
    if (!accountId) return undefined;
    const controller = new AbortController();
    const refresh = () => void load(controller.signal);
    const invalidate = () => { clear(); consentRef.current = null; setConsent(null); refresh(); };
    if (typeof BroadcastChannel !== "undefined") {
      channel.current = new BroadcastChannel(`focusmind.monitoring.${accountId}`);
      channel.current.onmessage = invalidate;
    }
    refresh();
    const poll = window.setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      window.clearInterval(poll);
      window.removeEventListener("focus", refresh);
      channel.current?.close();
      channel.current = null;
      clear(false);
    };
  }, [accountId, clear, load]);

  const change = useCallback(async (method, data) => {
    if (changing.current) return;
    changing.current = true;
    clear();
    setConsent(null);
    setPending(true);
    setNotice("");
    try {
      const result = await request({ method, data, url: method === "delete" ? "/api/monitoring/history" : "/api/monitoring/consent" });
      generation.current++;
      setPausedLocally(false);
      consentRef.current = result.data;
      setConsent(result.data);
      channel.current?.postMessage("changed");
      setNotice(method === "delete" ? "Saved monitoring history deleted and consent revoked." : "Monitoring history preferences saved.");
    } catch {
      const removal = method === "delete" || !data?.enabled;
      if (removal) setPausedLocally(true);
      setNotice(removal ? "The server did not confirm this privacy change. Collection in this tab is paused. Try again to apply the change to your account."
        : "Monitoring history preferences could not be changed. Try again.");
      changing.current = false;
      void load();
    } finally { changing.current = false; setPending(false); }
  }, [clear, load, request]);

  const registerFinalizer = useCallback((callback) => {
    finalizer.current = callback;
    return () => { if (finalizer.current === callback) finalizer.current = null; };
  }, []);
  const stage = useCallback((record) => {
    const payload = finalizer.current?.(record);
    if (payload) payloads.current.set(record.session_id, payload);
  }, []);
  const discard = useCallback((id) => { payloads.current.delete(id); }, []);
  const send = useCallback(async (id) => {
    const payload = payloads.current.get(id);
    if (!payload) return;
    payloads.current.delete(id);
    const controller = new AbortController();
    uploads.current.add(controller);
    try {
      await request({ url: `/api/monitoring/history/${id}`, method: "put", data: payload, signal: controller.signal });
      return !controller.signal.aborted;
    } catch {
      if (!controller.signal.aborted) setNotice("The study session saved. Its optional monitoring history could not be saved.");
    } finally {
      uploads.current.delete(controller);
    }
  }, [request]);
  return { consent, pausedLocally, privacyRevision, notice, pending, change, registerFinalizer, stage, send, discard };
}
