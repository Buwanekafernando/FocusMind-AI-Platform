from datetime import date
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, HTTPException, Query

from app.database import get_collection
from app.routers.study import database_operation
from app.services.analytics_service import load_report
from app.services.jwt_dependency import get_account
from app.task_models import Reference

router = APIRouter(prefix="/api/analytics", tags=["Study Analytics"])


@router.get("/options")
def options(account=Depends(get_account)):
    owner = account["_id"]
    result = {}
    with database_operation():
        for response_key, collection, label in (("subjects", "subjects", "name"), ("tasks", "tasks", "title"),
                                                 ("plans", "study_plans", "versions")):
            rows = list(get_collection(collection).find({"owner_id": owner}, {label: 1})
                        .sort("_id", -1).limit(501))
            result[response_key] = [
                {"id": str(row["_id"]), "label": row[label][-1]["spec"]["title"] if label == "versions" else row[label]}
                for row in rows[:500]
            ]
            result[f"{response_key}_truncated"] = len(rows) > 500
    return result


@router.get("/{section}")
def analytics(
    section: Literal["report", "overview", "performance", "tasks", "planner", "wellbeing"],
    first: date, before: date, tz: str = Query("UTC", min_length=1, max_length=80),
    period: Literal["day", "week", "month", "custom"] = "custom",
    subject_id: Reference | None = None, task_id: Reference | None = None,
    plan_id: Reference | None = None, account=Depends(get_account),
):
    if first.year < 1970 or before.year >= 9999 or not 0 < (before - first).days <= 366:
        raise HTTPException(422, "Choose a report range between 1 and 366 days")
    try:
        zone = ZoneInfo(tz)
    except (ValueError, ZoneInfoNotFoundError):
        raise HTTPException(422, "Choose a valid IANA reporting time zone") from None
    with database_operation():
        report = load_report(account["_id"], first, before, period, zone, subject_id, task_id, plan_id)
    if section == "report":
        return report
    if section in ("overview", "performance"):
        return {key: report[key] for key in ("range", "study", "comparison", "insights")}
    if section == "wellbeing":
        fields = ("average_uninterrupted_seconds", "uninterrupted_sample_count", "long_intervals", "timed_break_count",
                  "timed_focus_seconds", "timed_break_seconds", "break_seconds")
        return {"range": report["range"], "activity": {field: report["study"][field] for field in fields}}
    return {"range": report["range"], section: report[section]}
