import { useEffect, useState } from "react";
import { useAccountStudy } from "../context/accountStudyState";

export function usePrivateReport(url, params) {
  const { enabled, request, revision, monitoringPrivacy } = useAccountStudy() ?? {};
  const privacy = monitoringPrivacy?.privacyRevision;
  const query = JSON.stringify(params ?? {});
  const key = JSON.stringify([url, query, revision, privacy]);
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!enabled || !url || monitoringPrivacy?.pending) return undefined;
    const controller = new AbortController();
    request({ url, params: JSON.parse(query), signal: controller.signal }).then(({ data }) => {
      if (!controller.signal.aborted) setResult({ key, data });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ key, error: true });
    });
    return () => { controller.abort(); setResult(null); };
  }, [enabled, request, url, query, key, monitoringPrivacy?.pending]);
  return result?.key === key && !monitoringPrivacy?.pending ? result : { loading: Boolean(enabled && url) };
}
