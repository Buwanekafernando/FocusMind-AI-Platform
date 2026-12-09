import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import AuthContext from "./AuthContext";
import { AccountStudyContext } from "./accountStudyState";
import api from "../services/api";
import { useMonitoringPrivacy } from "../hooks/useMonitoringPrivacy";
import { localDateKey } from "../services/sessionController";
import { studySessionPayload } from "../services/studyPersistence";

const stale = (error) => error.code === "ERR_CANCELED";
const studyApi = "/api/study";

export function AccountStudyProvider({ children }) {
  const { accountId, token } = useContext(AuthContext);
  const storagePrefix = `focusmind.pending.${accountId}.`;
  const [settings, setSettings] = useState({});
  const [consents, setConsents] = useState(null);
  const [notice, setNotice] = useState("");
  const [blockedLinks, setBlockedLinks] = useState({});
  const [saveNotice, setSaveNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const pending = useRef(new Map());
  const sending = useRef(new Set());
  const preferenceWrites = useRef(Promise.resolve());
  const unsavedSettings = useRef({});
  const request = useCallback((options) => api.request({ ...options, accountToken: token }), [token]);
  const monitoringPrivacy = useMonitoringPrivacy(accountId, request);
  const { stage, send, discard } = monitoringPrivacy;
  const reload = useCallback(() => setRevision((value) => value + 1), []);
  const flush = useCallback(async () => {
    if (!accountId) return;
    for (const [id, payload] of pending.current) {
      if (sending.current.has(id)) continue;
      sending.current.add(id);
      try {
        await request({ method: "put", url: `${studyApi}/sessions/${id}`, data: payload });
        pending.current.delete(id);
        setBlockedLinks((items) => Object.fromEntries(Object.entries(items).filter(([key]) => key !== id)));
        try { localStorage.removeItem(storagePrefix + id); } catch { /* Storage may be disabled. */ }
        reload();
        void send(id).then((saved) => { if (saved) reload(); });
      } catch (error) {
        if (error.response?.status === 410) {
          discard(id);
          pending.current.delete(id);
          setBlockedLinks((items) => Object.fromEntries(Object.entries(items).filter(([key]) => key !== id)));
          try { localStorage.removeItem(storagePrefix + id); } catch { /* Storage may be disabled. */ }
          reload();
        } else if (error.response?.data?.detail?.code === "study_link_unavailable") {
          setBlockedLinks((items) => ({ ...items, [id]: payload.session_title }));
        } else if (!stale(error)) {
          const rejected = [409, 422].includes(error.response?.status);
          setSaveNotice(rejected ? "A finished session was rejected by the server. Its local retry copy is still available."
            : "Some finished sessions could not be saved. Retry when connected.");
        }
      } finally {
        sending.current.delete(id);
      }
    }
    if (!pending.current.size) setSaveNotice("");
  }, [accountId, request, reload, storagePrefix, send, discard]);

  const saveSession = useCallback((record) => {
    if (!accountId) return;
    stage(record);
    const payload = studySessionPayload(record);
    pending.current.set(record.session_id, payload);
    try { localStorage.setItem(storagePrefix + record.session_id, JSON.stringify(payload)); }
    catch { setSaveNotice("Retry storage is unavailable. Keep this tab open until the session saves."); }
    void flush();
  }, [accountId, flush, storagePrefix, stage]);

  const saveWithoutLink = useCallback((id) => {
    const payload = pending.current.get(id);
    if (!payload || sending.current.has(id)) return;
    const unlinked = { ...payload, task_id: null, subject_id: null, study_plan_occurrence_id: null, study_plan_revision: null };
    pending.current.set(id, unlinked);
    try { localStorage.setItem(storagePrefix + id, JSON.stringify(unlinked)); } catch { /* Retry in this tab. */ }
    setBlockedLinks((items) => Object.fromEntries(Object.entries(items).filter(([key]) => key !== id)));
    void flush();
  }, [flush, storagePrefix]);

  const updateSettings = useCallback((patch) => {
    if (!accountId) return;
    const previous = unsavedSettings.current;
    unsavedSettings.current = { ...previous, ...patch, ...(patch.notifications && {
      notifications: { ...previous.notifications, ...patch.notifications },
    }) };
    setSettings((value) => ({ ...value, ...patch, ...(patch.notifications && {
      notifications: { ...value.notifications, ...patch.notifications },
    }) }));
    preferenceWrites.current = preferenceWrites.current.then(async () => {
      const changes = unsavedSettings.current;
      if (!Object.keys(changes).length) return;
      unsavedSettings.current = {};
      try {
        const goalChanged = "dailyGoalMinutes" in changes || "weeklyGoalMinutes" in changes;
        await request({ method: "patch", url: `${studyApi}/settings`, data: changes,
          ...(goalChanged && { params: { goal_day: localDateKey(Date.now()) } }) });
        if (goalChanged) reload();
        setNotice("");
      } catch (error) {
        const newer = unsavedSettings.current;
        unsavedSettings.current = { ...changes, ...newer, ...((changes.notifications || newer.notifications) && {
          notifications: { ...changes.notifications, ...newer.notifications },
        }) };
        if (!stale(error)) setNotice("Preferences could not be saved. Retry when connected.");
      }
    });
  }, [accountId, request, reload]);

  useEffect(() => {
    if (!accountId) return undefined;
    const controller = new AbortController();
    const load = async () => {
      for (const path of ["settings", "history-consents"]) {
        try {
          const { data } = await request({ url: `${studyApi}/${path}`, signal: controller.signal });
          if (controller.signal.aborted) return;
          if (path === "settings") setSettings((current) => ({
            theme: "system", ...data, ...current, notifications: { ...data.notifications, ...current.notifications },
          }));
          else setConsents(data);
        } catch (error) {
          if (!stale(error)) setNotice("Account settings could not be loaded.");
        }
      }
    };
    void load();
    try {
      for (const key of Object.keys(localStorage).filter((entry) => entry.startsWith(storagePrefix))) {
        const id = key.slice(storagePrefix.length);
        if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id)) continue;
        try { pending.current.set(id, studySessionPayload(JSON.parse(localStorage.getItem(key)))); }
        catch { setSaveNotice("A local retry entry could not be read."); }
      }
    } catch { /* Retry storage may be disabled. */ }
    const sync = () => { void flush(); updateSettings({}); };
    void flush();
    window.addEventListener("online", sync);
    return () => { controller.abort(); window.removeEventListener("online", sync); };
  }, [accountId, flush, request, storagePrefix, updateSettings]);

  const changeHistory = useCallback(async (category, granted) => {
    try {
      if (granted === undefined) {
        await request({ method: "delete", url: `${studyApi}/sensitive-history/${category}` });
        setConsents((value) => ({ ...value, [category]: false }));
      } else {
        const { data } = await request({ method: "put", url: `${studyApi}/history-consents/${category}`, data: { granted } });
        setConsents(data);
      }
      setNotice(granted === undefined ? "History deleted and consent revoked." : "");
    } catch (error) {
      if (!stale(error)) setNotice("Could not update history privacy settings. Try again.");
    }
  }, [request]);

  useEffect(() => {
    if (!settings.theme) return;
    document.documentElement.dataset.theme = settings.theme;
    window.dispatchEvent(new Event("focusmind-theme"));
  }, [settings.theme]);

  const value = useMemo(() => ({
    enabled: Boolean(accountId), legacyLogin: Boolean(token && !accountId), request, saveSession, flush, blockedLinks, saveWithoutLink, revision, reload, settings, updateSettings, notice, saveNotice, consents, changeHistory, monitoringPrivacy,
  }), [accountId, token, request, saveSession, flush, blockedLinks, saveWithoutLink, revision, reload, settings, updateSettings, notice, saveNotice, consents, changeHistory, monitoringPrivacy]);
  return <AccountStudyContext.Provider value={value}>{children}</AccountStudyContext.Provider>;
}
