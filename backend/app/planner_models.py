from datetime import date, time
from typing import Annotated, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import Field, field_validator, model_validator

from app.study_models import StrictInput
from app.task_models import Reference, Title

PlanState = Literal["scheduled", "in-progress", "partial", "completed", "missed", "cancelled"]
CompletionMethod = Literal["duration", "tasks", "both", "manual"]
PlanKind = Literal["scheduled", "flexible"]


class PlanInput(StrictInput):
    title: Title
    description: str = Field(default="", max_length=4000)
    subject_id: Reference | None = None
    date: str
    timezone: str = Field(min_length=1, max_length=80)
    kind: PlanKind = "flexible"
    start_time: str | None = None
    end_time: str | None = None
    target_minutes: int = Field(ge=1, le=1440)
    recurrence: Literal["once", "daily", "weekly"] = "once"
    weekdays: list[Annotated[int, Field(ge=0, le=6)]] = Field(default_factory=list, max_length=7)
    task_ids: list[Reference] = Field(default_factory=list, max_length=50)
    required_task_ids: list[Reference] = Field(default_factory=list, max_length=50)
    completion_method: CompletionMethod = "duration"

    @field_validator("date")
    @classmethod
    def check_date(cls, value):
        day = date.fromisoformat(value)
        if day.isoformat() != value or not 1970 <= day.year <= 9998:
            raise ValueError("Use a supported YYYY-MM-DD date")
        return value

    @field_validator("timezone")
    @classmethod
    def check_timezone(cls, value):
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError):
            raise ValueError("Use a valid IANA time zone") from None
        return value

    @model_validator(mode="after")
    def check_rules(self):
        if self.kind == "scheduled":
            for value in (self.start_time, self.end_time):
                if not value or len(value) != 5 or time.fromisoformat(value).isoformat(timespec="minutes") != value:
                    raise ValueError("Scheduled plans require a start and end time in HH:MM format")
            if self.start_time == self.end_time:
                raise ValueError("Start and end times must differ")
        elif self.start_time is not None or self.end_time is not None:
            raise ValueError("Flexible plans use the whole local day")
        if self.recurrence == "weekly" and not self.weekdays:
            raise ValueError("Select at least one weekday")
        if len(set(self.task_ids)) != len(self.task_ids) or len(set(self.required_task_ids)) != len(self.required_task_ids):
            raise ValueError("Task links must be unique")
        if not set(self.required_task_ids).issubset(self.task_ids):
            raise ValueError("Required tasks must also be linked")
        if self.completion_method in ("tasks", "both") and not self.required_task_ids:
            raise ValueError("This completion method needs at least one required task")
        return self


class PlanUpdate(PlanInput):
    expected_revision: int = Field(ge=0)


class PlanAction(StrictInput):
    expected_revision: int = Field(ge=0)


class Replacement(PlanAction):
    date: str
    start_time: str | None = None
    end_time: str | None = None

    _valid_date = field_validator("date")(PlanInput.check_date.__func__)
