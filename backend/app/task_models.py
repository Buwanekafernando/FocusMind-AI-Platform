from datetime import date
from typing import Annotated, Literal

from pydantic import Field, StringConstraints, field_validator

from app.study_models import StrictInput

Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
Reference = Annotated[str, Field(pattern=r"^[0-9a-f]{24}$")]
Priority = Literal["low", "medium", "high"]
TaskStatus = Literal["pending", "in-progress", "completed"]


class SubtaskInput(StrictInput):
    title: Title
    completed: bool = False


class SubtaskPatch(SubtaskInput):
    title: Title = "Untitled"


class TaskInput(StrictInput):
    title: Title
    description: str = Field(default="", max_length=4000)
    subject_id: Reference | None = None
    category_id: Reference | None = None
    priority: Priority = "medium"
    due_date: str | None = None
    estimated_minutes: int | None = Field(default=None, ge=1, le=60000)

    @field_validator("due_date")
    @classmethod
    def validate_due_date(cls, value):
        if value is not None and date.fromisoformat(value).isoformat() != value:
            raise ValueError("Use YYYY-MM-DD")
        return value


class TaskCreate(TaskInput):
    subtasks: list[SubtaskInput] = Field(default_factory=list, max_length=50)


class TaskPatch(TaskInput):
    title: Title = "Untitled"
    status: Literal["pending", "in-progress"] = "pending"
    expected_version: int | None = Field(default=None, ge=0)


class TaxonomyInput(StrictInput):
    name: Label
