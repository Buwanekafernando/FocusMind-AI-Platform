from typing import Literal

from pydantic import Field, model_validator

from app.study_models import StrictInput, Timestamp


Expression = Literal["neutral", "happy", "sad", "angry", "fearful", "disgusted", "surprised"]
Termination = Literal["reopened", "invalid", "gap", "suspended", "session-ended"]
Retention = Literal[7, 30, 90]


class ConsentChange(StrictInput):
    enabled: bool
    retention_days: Retention = 30


class CoverageBucket(StrictInput):
    minute_ms: Timestamp
    eligible_ms: int = Field(ge=0, le=60000)
    camera_ms: int = Field(ge=0, le=60000)
    face_ms: int = Field(ge=0, le=60000)
    eyes_ms: int = Field(ge=0, le=60000)
    camera_samples: int = Field(ge=0, le=1200)
    eye_samples: int = Field(ge=0, le=1200)
    expression_ms: int = Field(ge=0, le=60000)
    expressions: dict[Expression, int] = Field(max_length=7)

    @model_validator(mode="after")
    def validate_coverage(self):
        if self.minute_ms % 60000 or not 0 <= self.eyes_ms <= self.face_ms <= self.camera_ms <= self.eligible_ms:
            raise ValueError("Invalid minute or monitoring duration hierarchy")
        if self.expression_ms > self.face_ms or self.eye_samples > self.camera_samples:
            raise ValueError("Invalid sampling coverage")
        if any(not 1 <= count <= 120 for count in self.expressions.values()) or sum(self.expressions.values()) > 120:
            raise ValueError("Invalid expression counts")
        return self


class MonitoringEvent(StrictInput):
    kind: Literal["closure", "interruption"]
    start_ms: Timestamp
    end_ms: Timestamp
    reason: Termination
    alarm_at_ms: Timestamp | None = None

    @model_validator(mode="after")
    def validate_event(self):
        if self.end_ms <= self.start_ms:
            raise ValueError("Invalid event bounds")
        if self.kind == "closure":
            if self.alarm_at_ms is None or not self.start_ms + 5000 <= self.alarm_at_ms <= self.end_ms:
                raise ValueError("A closure requires at least five validated seconds before its warning")
        elif self.alarm_at_ms is not None or self.reason == "reopened":
            raise ValueError("Invalid interruption fields")
        return self


class MonitoringHistory(StrictInput):
    generation: int = Field(ge=1, le=2**53-1)
    version: Literal[1]
    eye_model: Literal["mediapipe-face-landmarker-v1"]
    expression_model: Literal["face-api-expression-worker-v1"]
    buckets: list[CoverageBucket] = Field(min_length=1, max_length=1441)
    events: list[MonitoringEvent] = Field(max_length=500)

    @model_validator(mode="after")
    def validate_order(self):
        minutes = [row.minute_ms for row in self.buckets]
        if minutes != sorted(set(minutes)):
            raise ValueError("Coverage minute records must be ordered and unique")
        cursor = 0
        for event in self.events:
            if event.start_ms < cursor:
                raise ValueError("Monitoring events must be ordered and non-overlapping")
            cursor = event.end_ms
        if sum(event.end_ms - event.start_ms for event in self.events if event.kind == "closure") > sum(row.eyes_ms for row in self.buckets):
            raise ValueError("Closure duration exceeds validated eye coverage")
        return self
