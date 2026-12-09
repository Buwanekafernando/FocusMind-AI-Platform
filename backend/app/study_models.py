from typing import Annotated, Literal
from datetime import date
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

Identifier = Annotated[str, Field(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")]
Seconds = Annotated[float, Field(ge=0, le=31_536_000, allow_inf_nan=False)]
Timestamp = Annotated[int, Field(ge=0, le=253402300799999)]
SessionStatus = Literal["completed", "ended-early", "cancelled"]
Mode = Literal["custom", "stopwatch", "quick", "pomodoro", "extended", "deep"]


class StrictInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class FocusInterval(StrictInput):
    interval_id: Identifier
    started_at: Timestamp
    ended_at: Timestamp
    active_seconds: Seconds
    status: Literal["completed", "interrupted", "stopped", "ended-early", "cancelled"]


class TimerSpan(StrictInput):
    kind: Literal["focus", "break"]
    start_ms: Timestamp
    end_ms: Timestamp
    seconds: Seconds


class TimerSpans(StrictInput):
    version: Literal[1]
    spans: list[TimerSpan] = Field(max_length=4000)
    unplaced_focus_seconds: Seconds
    unplaced_break_seconds: Seconds


class SessionData(StrictInput):
    session_title: Annotated[str, Field(min_length=1, max_length=80)]
    session_mode: Mode
    status: SessionStatus
    created_at: Timestamp
    started_at: Timestamp
    ended_at: Timestamp
    active_focus_seconds: Seconds
    break_seconds: Seconds
    paused_seconds: Seconds
    unverified_focus_seconds: Seconds
    unverified_elapsed_seconds: Seconds
    elapsed_session_seconds: Seconds
    planned_focus_seconds: Seconds | None = None
    completed_focus_cycles: int = Field(ge=0, le=12)
    task_id: Identifier | None = None
    subject_id: Identifier | None = None
    subject_label: Annotated[str, Field(max_length=80)] | None = None
    study_plan_occurrence_id: Identifier | None = None
    study_plan_revision: int | None = Field(default=None, ge=0)
    timer_spans: TimerSpans | None = None
    focus_intervals: list[FocusInterval] = Field(max_length=500)
    daily_active_seconds: dict[str, Seconds] = Field(max_length=370)

    @field_validator("daily_active_seconds")
    @classmethod
    def valid_days(cls, days):
        for day in days:
            if date.fromisoformat(day).isoformat() != day:
                raise ValueError("Expected ISO calendar dates")
        return days

    @model_validator(mode="after")
    def validate_totals(self):
        if not self.created_at <= self.started_at <= self.ended_at:
            raise ValueError("Session timestamps out of order")
        if self.unverified_focus_seconds > min(self.active_focus_seconds, self.unverified_elapsed_seconds) + 0.01:
            raise ValueError("Invalid unverified focus duration")
        if sum(self.daily_active_seconds.values()) > self.active_focus_seconds - self.unverified_focus_seconds + 0.01:
            raise ValueError("Daily focus exceeds verified focus duration")
        intervals = self.focus_intervals
        if len({item.interval_id for item in intervals}) != len(intervals):
            raise ValueError("Duplicate focus interval")
        if any(item.ended_at < item.started_at for item in intervals):
            raise ValueError("Invalid focus interval timestamps")
        if abs(sum(item.active_seconds for item in intervals) - self.active_focus_seconds) > 0.01:
            raise ValueError("Focus intervals do not reconcile with session duration")
        if sum(item.status == "completed" for item in intervals) != self.completed_focus_cycles:
            raise ValueError("Completed focus interval count does not match")
        if self.timer_spans is not None:
            cursor = self.started_at
            sums = {"focus": self.timer_spans.unplaced_focus_seconds, "break": self.timer_spans.unplaced_break_seconds}
            for span in self.timer_spans.spans:
                if not cursor <= span.start_ms < span.end_ms <= self.ended_at:
                    raise ValueError("Timer spans must be ordered, non-overlapping and inside the session")
                if not 0 < span.seconds <= (span.end_ms - span.start_ms + 2002) / 1000:
                    raise ValueError("Invalid timer span duration")
                sums[span.kind] += span.seconds
                cursor = span.end_ms
            if abs(sums["focus"] - max(0, self.active_focus_seconds - self.unverified_focus_seconds)) > 0.01 or abs(sums["break"] - self.break_seconds) > 0.01:
                raise ValueError("Timer spans do not reconcile with session totals")
        return self


class NotificationSettings(StrictInput):
    enabled: bool = True
    planReminders: bool = False
    drowsiness: bool = True
    breakReminders: bool = True
    hydration: bool = True
    eyeRelaxation: bool = True
    stretching: bool = True
    monitoringQuality: bool = True
    wellbeingPrompts: bool = True
    drowsinessAudioAllowed: bool = True
    timerSoundsAllowed: bool = False
    breakIntervalMinutes: int = Field(default=25, ge=5, le=240)
    hydrationIntervalMinutes: int = Field(default=60, ge=10, le=240)
    eyeRelaxationIntervalMinutes: int = Field(default=20, ge=5, le=120)
    stretchingIntervalMinutes: int = Field(default=50, ge=10, le=240)
    audioVolume: float = Field(default=0.12, ge=0, le=0.3, allow_inf_nan=False)
    snoozeMinutes: Literal[5, 10, 15] = 5


class FocusSettings(StrictInput):
    mode: Mode
    focusSeconds: int = Field(ge=300, le=7200)
    shortBreakSeconds: int = Field(ge=60, le=1800)
    longBreakSeconds: int = Field(ge=300, le=3600)
    focusCycles: int = Field(ge=1, le=12)
    longBreakEvery: int = Field(ge=1, le=12)
    completionSound: bool
    autoBreakStart: bool
    autoNextFocus: bool


class SettingsPatch(StrictInput):
    theme: Literal["system", "light", "dark"] = "system"
    dailyGoalMinutes: int | None = Field(default=None, ge=1, le=1440)
    weeklyGoalMinutes: int | None = Field(default=None, ge=1, le=10080)
    focus: FocusSettings | None = None
    notifications: NotificationSettings = Field(default_factory=NotificationSettings)


HistoryCategory = Literal["monitoring", "wellbeing"]


class HistoryConsent(StrictInput):
    granted: bool
