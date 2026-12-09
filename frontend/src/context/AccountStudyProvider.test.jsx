import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "./AuthContext";
import { AccountStudyProvider } from "./AccountStudyProvider";
import { useAccountStudy } from "./accountStudyState";
import { NotificationProvider } from "./NotificationContext";
import { StudySessionProvider } from "./StudySessionContext";
import useStudySession from "../hooks/useStudySession";
import api from "../services/api";

const owner = "0123456789abcdef01234567";
const other = "abcdef0123456789abcdef01";
const tokenFor = (sub) => `header.${btoa(JSON.stringify({ sub, email: "student@example.com", exp: Date.now() / 1000 + 600 })).replace(/=+$/, "")}.signature`;

function Workspace() {
  const study = useStudySession();
  const account = useAccountStudy();
  return <>
    <button onClick={() => study.start({ mode: "stopwatch" })}>Start</button>
    <button onClick={() => study.start({ mode: "stopwatch", taskId: owner, subjectId: other })}>Start linked</button>
    <button onClick={study.endEarly}>End</button>
    <button onClick={() => study.setDailyGoal(60)}>Set goal</button>
    <button onClick={() => void account.flush()}>Retry</button>
    <output>{account.saveNotice}</output>
    {Object.entries(account.blockedLinks).map(([id, title]) => <button key={id} onClick={() => account.saveWithoutLink(id)}>Save {title} without link</button>)}
    <output>Daily goal {study.dailyGoalMinutes ?? "off"}</output>
  </>;
}

function open(accountId) {
  localStorage.setItem("token", tokenFor(accountId));
  return render(<AuthProvider><AccountStudyProvider><NotificationProvider><StudySessionProvider>
    <Workspace />
  </StudySessionProvider></NotificationProvider></AccountStudyProvider></AuthProvider>);
}

describe("Phase 7 account study persistence", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("retries an unsaved finished session across reload, scoped to its original account", async () => {
    const saves = [];
    let online = false;
    const request = vi.spyOn(api, "request").mockImplementation(async (config) => {
      if (config.method === "put") {
        saves.push(config);
        if (!online) throw new Error("Offline");
        return { data: config.data };
      }
      const data = config.url.endsWith("/sessions") ? { items: [] } : {};
      return { data };
    });
    const first = open(owner);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    fireEvent.click(screen.getByRole("button", { name: "End" }));
    await screen.findByText(/some finished sessions could not be saved/i);
    expect(saves).toHaveLength(1);
    expect(saves[0].data).toMatchObject({ session_mode: "stopwatch", status: "completed", focus_intervals: [expect.any(Object)] });
    expect(saves[0].data).not.toHaveProperty("valid_eye_monitoring_seconds");
    expect(saves[0].data).not.toHaveProperty("expression_observation_summary");
    const id = saves[0].url.split("/").at(-1);
    const key = `focusmind.pending.${owner}.${id}`;
    expect(JSON.parse(localStorage.getItem(key))).toEqual(saves[0].data);
    first.unmount();
    online = true;
    const unrelated = open(other);
    await act(async () => {});
    expect(saves).toHaveLength(1);
    unrelated.unmount();
    open(owner);
    await waitFor(() => expect(localStorage.getItem(key)).toBeNull());
    expect(saves).toHaveLength(2);
    expect(saves[1].url).toBe(saves[0].url);
    expect(saves[1].data).toEqual(saves[0].data);
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ url: "/api/study/summary", accountToken: localStorage.getItem("token") }));
  });

  it("asks explicitly before detaching a finished session whose task or subject became unavailable", async () => {
    const saves = [];
    vi.spyOn(api, "request").mockImplementation(async (config) => {
      if (config.method === "put") {
        saves.push(config.data);
        if (saves.length === 1) throw { response: { status: 409, data: { detail: { code: "study_link_unavailable" } } } };
        return { data: config.data };
      }
      return { data: config.url.endsWith("/sessions") ? { items: [] } : {} };
    });
    open(owner);
    fireEvent.click(screen.getByRole("button", { name: "Start linked" }));
    fireEvent.click(screen.getByRole("button", { name: "End" }));
    const fallback = await screen.findByRole("button", { name: /without link/i });
    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({ task_id: owner, subject_id: other });
    fireEvent.click(fallback);
    await waitFor(() => expect(saves).toHaveLength(2));
    expect(saves[1]).toMatchObject({ task_id: null, subject_id: null, study_plan_occurrence_id: null });
    expect(saves[1].active_focus_seconds).toBe(saves[0].active_focus_seconds);
  });

  it("loads a saved goal and patches only the edited preference", async () => {
    const request = vi.spyOn(api, "request").mockImplementation(async ({ url }) => ({
      data: url.endsWith("/settings") ? { dailyGoalMinutes: 30 } : url.endsWith("/sessions") ? { items: [] } : {},
    }));
    open(owner);
    await screen.findByText("Daily goal 30");
    fireEvent.click(screen.getByRole("button", { name: "Set goal" }));
    await screen.findByText("Daily goal 60");
    await waitFor(() => expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "patch", url: "/api/study/settings", data: { dailyGoalMinutes: 60 },
    })));
  });
});
