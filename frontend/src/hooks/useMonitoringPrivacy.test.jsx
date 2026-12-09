import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useMonitoringPrivacy } from "./useMonitoringPrivacy";

it("discards staged and in-flight optional uploads on revocation", async () => {
  const consent = { available: true, enabled: true, generation: 1, effective_ms: 1, retention_days: 30 };
  const request = vi.fn(({ method, signal, url }) => {
    if (url === "/api/monitoring/consent") return Promise.resolve({
      data: method ? { ...consent, enabled: false, generation: 2 } : consent,
    });
    return new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
  });
  const local = Object.keys(localStorage);
  const { result } = renderHook(() => useMonitoringPrivacy("privacy-test", request));
  await waitFor(() => expect(result.current.consent?.enabled).toBe(true));
  const finalize = vi.fn((record) => record ? { generation: 1, buckets: [] } : null);
  result.current.registerFinalizer(finalize);
  result.current.stage({ session_id: "sending" });
  result.current.stage({ session_id: "pending" });
  const upload = result.current.send("sending");
  const sent = request.mock.calls.find(([call]) => call.url.endsWith("/sending"))[0];
  await act(async () => { await result.current.change("put", { enabled: false }); });
  await upload;
  await result.current.send("pending");
  expect(sent.signal.aborted).toBe(true);
  expect(result.current.consent.generation).toBe(2);
  expect(finalize).toHaveBeenCalledWith(null);
  expect(request.mock.calls.some(([call]) => call.url.endsWith("/pending"))).toBe(false);
  expect(Object.keys(localStorage)).toEqual(local);
});
