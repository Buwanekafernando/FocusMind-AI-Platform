import { describe, expect, it } from "vitest";
import { StudySessionController } from "./sessionController";
import { studySessionPayload } from "./studyPersistence";

describe("study activity serialization", () => {
  it("reconciles multiple focus intervals and keeps monitoring measurements out of the save payload", () => {
    let mono = 0;
    const wall = () => 1_800_000_000_000 + mono;
    const controller = new StudySessionController({ clock: { monoNow: () => mono, wallNow: wall } });
    controller.start({ mode: "stopwatch", taskId: "task-1", subjectId: "subject-1", studyPlanOccurrenceId: "occurrence-1" });
    controller.setMonitoringExpected(true);
    const sample = (status, eyeUsable) => controller.recordMonitoringObservation(
      { status, quality: "usable" }, { frameAt: mono, frameAgeMs: 0, eyeUsable, epoch: controller.cameraConsentEpoch },
    );
    sample("face-detected", true);
    mono += 500;
    sample("face-detected", true);
    controller.takeBreak();
    mono += 1250.5;
    controller.skipBreak();
    controller.continueNext();
    sample("no-face", false);
    mono += 500;
    sample("no-face", false);
    controller.recordExpressionObservation("neutral");
    controller.recordDrowsinessEvent();
    controller.endEarly();
    const { summary, record } = controller.snapshot();
    expect(summary).toMatchObject({
      activeFocusSeconds: 1, monitoringEligibleSeconds: 1, validMonitoringSeconds: 1,
      validEyeMonitoringSeconds: 0.5, facePresentSeconds: 0.5,
      eyeMonitoringCoveragePercent: 50, monitoringCoveragePercent: 100,
    });
    const data = studySessionPayload(record);
    expect(data).toMatchObject({ active_focus_seconds: 1, break_seconds: 1.2505, task_id: "task-1",
      subject_id: "subject-1", study_plan_occurrence_id: "occurrence-1" });
    expect(data.focus_intervals).toHaveLength(2);
    expect(data.focus_intervals.every((interval) => Number.isInteger(interval.started_at) && Number.isInteger(interval.ended_at))).toBe(true);
    expect(data).not.toHaveProperty("expression_observation_summary");
    expect(data).not.toHaveProperty("drowsiness_event_count");
    expect(data).not.toHaveProperty("monitoring_eligible_seconds");
  });
});
