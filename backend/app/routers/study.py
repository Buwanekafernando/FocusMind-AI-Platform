from datetime import date, timedelta, datetime, timezone
from contextlib import contextmanager
import re

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pymongo.errors import DuplicateKeyError, PyMongoError

from app.database import get_collection
from app.services.jwt_dependency import get_account
from app.services.planner_service import session_occurrence
from app.services.monitoring_history import delete_session_data, change_consent, current as monitoring_consent
from app.study_models import Identifier, SessionData, SessionStatus, SettingsPatch, HistoryCategory, HistoryConsent

router = APIRouter(prefix="/api/study", tags=["Study"])


@contextmanager
def database_operation():
    try:
        yield
    except PyMongoError:
        raise HTTPException(503, "Study data is temporarily unavailable") from None


def session_filter(owner, session_id=None):
    query = {"owner_id": owner["_id"]}
    if session_id is not None:
        query["session_id"] = session_id
    return query


def verified_session_links(account, data):
    owner = {"owner_id": account["_id"], "deleted_at": None}

    def lookup(collection, identifier):
        if not identifier or not ObjectId.is_valid(identifier):
            return None
        return get_collection(collection).find_one({**owner, "_id": ObjectId(identifier)})

    occurrence = session_occurrence(account["_id"], data)
    task = lookup("tasks", data.task_id)
    subject = lookup("subjects", data.subject_id)
    expected_subject = lookup("subjects", task.get("subject_id")) if task else None
    expected_id = str(expected_subject["_id"]) if expected_subject else occurrence["spec"]["subject_id"] if occurrence else None
    if ((data.task_id and not task) or (data.subject_id and not subject)
            or (task and expected_id != data.subject_id)):
        raise HTTPException(409, {"code": "study_link_unavailable", "message": "The linked task or subject is unavailable."})
    category = lookup("categories", task.get("category_id")) if task else None
    return {
        "occurrence_id": str(occurrence["_id"]) if occurrence else None,
        "plan_title": occurrence["spec"]["title"] if occurrence else None,
        "task_id": data.task_id, "task_title": task["title"] if task else None,
        "subject_id": data.subject_id, "subject_name": subject["name"] if subject else None,
        "category_id": str(category["_id"]) if category else None, "category_name": category["name"] if category else None,
    }


def session_response(record):
    data = {key: value for key, value in record["data"].items() if key != "timer_spans"}
    links = record.get("verified_links", {})
    return {"session_id": record["session_id"], **data,
            "subject_label": links.get("subject_name") or data.get("subject_label"),
            "task_title": links.get("task_title"), "category_label": links.get("category_name"), "plan_title": links.get("plan_title")}


@router.put("/sessions/{session_id}")
def save_session(session_id: Identifier, data: SessionData, account=Depends(get_account)):
    sessions = get_collection("study_sessions")
    key = session_filter(account, session_id)
    value = data.model_dump()
    with database_operation():
        record = sessions.find_one(key)
        if record is None:
            links = verified_session_links(account, data)
            try:
                record = sessions.find_one_and_update(
                    key, {"$setOnInsert": {"data": value, "verified_links": links}}, upsert=True, return_document=True
                )
            except DuplicateKeyError:
                record = sessions.find_one(key)
                if record is None:
                    raise HTTPException(503, "Retry this session save") from None
        if "data" not in record:
            raise HTTPException(410, "This session was deleted")
        if {"study_plan_revision": None, "timer_spans": None, **record["data"]} != value:
            raise HTTPException(409, "This session identifier already has a different saved record")
    return session_response(record)


@router.get("/sessions")
def list_sessions(
    page: int = Query(1, ge=1, le=10000), limit: int = Query(20, ge=1, le=100),
    status: SessionStatus | None = None, subject: str | None = Query(None, max_length=80),
    from_ms: int | None = Query(None, ge=0, le=253402300799999),
    before_ms: int | None = Query(None, ge=0, le=253402300799999),
    task_id: Identifier | None = None, occurrence_id: Identifier | None = None, account=Depends(get_account),
):
    if from_ms is not None and before_ms is not None and from_ms >= before_ms:
        raise HTTPException(422, "Invalid session date range")
    where = {**session_filter(account), "data": {"$exists": True}}
    if occurrence_id:
        where["verified_links.occurrence_id"] = occurrence_id
    if task_id:
        where["verified_links.task_id"] = task_id
    if status:
        where["data.status"] = status
    if subject:
        term = {"$regex": re.escape(subject), "$options": "i"}
        where["$or"] = [
            {"verified_links.subject_name": term},
            {"verified_links.subject_name": None, "data.subject_label": term},
        ]
    dates = {}
    if from_ms is not None:
        dates["$gte"] = from_ms
    if before_ms is not None:
        dates["$lt"] = before_ms
    if dates:
        where["data.started_at"] = dates
    with database_operation():
        cursor = get_collection("study_sessions").find(where, {"session_id": 1, "data": 1, "verified_links": 1, "_id": 0})
        records = list(cursor.sort([("data.started_at", -1), ("session_id", -1)]).skip((page - 1) * limit).limit(limit + 1))
    return {"items": [session_response(item) for item in records[:limit]],
            "page": page, "has_more": len(records) > limit}


@router.delete("/sessions/{session_id}", status_code=204)
def delete_session(session_id: Identifier, account=Depends(get_account)):
    with database_operation():
        delete_session_data(session_filter(account, session_id))
    return Response(status_code=204)


@router.get("/summary")
def session_summary(today: date, account=Depends(get_account)):
    monday = today - timedelta(days=today.weekday())
    dates = [(monday + timedelta(days=index)).isoformat() for index in range(today.weekday() + 1)]
    sums = [f"$data.daily_active_seconds.{day}" for day in dates]
    with database_operation():
        results = list(get_collection("study_sessions").aggregate([
            {"$match": {**session_filter(account), "data": {"$exists": True}}},
            {"$group": {"_id": None,
                        "today_seconds": {"$sum": f"$data.daily_active_seconds.{today.isoformat()}"},
                        "week_seconds": {"$sum": {"$add": [{"$ifNull": [value, 0]} for value in sums]}},
                        "completed": {"$sum": {"$cond": [{"$eq": ["$data.status", "completed"]}, 1, 0]}},
                        "cycles": {"$sum": "$data.completed_focus_cycles"}}},
            {"$project": {"_id": 0}},
        ]))
    return next(iter(results), {"today_seconds": 0, "week_seconds": 0, "completed": 0, "cycles": 0})


@router.get("/settings")
def get_settings(account=Depends(get_account)):
    with database_operation():
        record = get_collection("study_settings").find_one({"_id": account["_id"]}) or {}
    return {key: record[key] for key in SettingsPatch.model_fields if key in record}


@router.patch("/settings")
def update_settings(data: SettingsPatch, goal_day: date | None = None, account=Depends(get_account)):
    values = data.model_dump(exclude_unset=True)
    effective = (goal_day or date.today()).isoformat()
    for key in ("dailyGoalMinutes", "weeklyGoalMinutes"):
        if key in values:
            values[f"goal_history.{key}.{effective}"] = values[key]
    notifications = values.pop("notifications", {})
    values.update({f"notifications.{key}": value for key, value in notifications.items()})
    if values:
        with database_operation():
            get_collection("study_settings").update_one({"_id": account["_id"]}, {"$set": values}, upsert=True)
    return get_settings(account)


@router.get("/history-consents")
def list_consents(account=Depends(get_account)):
    with database_operation():
        record = get_collection("study_history_consents").find_one({"_id": account["_id"]}) or {}
    result = {category: bool(record.get(category, {}).get("granted")) for category in ("monitoring", "wellbeing")}
    if record.get("monitoring_v2"):
        result["monitoring"] = record["monitoring_v2"]["enabled"]
    return result


@router.put("/history-consents/{category}")
def set_consent(category: HistoryCategory, data: HistoryConsent, account=Depends(get_account)):
    with database_operation():
        if category == "monitoring" and monitoring_consent(account["_id"]):
            if data.granted:
                raise HTTPException(409, "Use the current monitoring history consent settings")
            change_consent(account)
            return list_consents(account)
        get_collection("study_history_consents").update_one(
            {"_id": account["_id"]},
            {"$set": {category: {"granted": data.granted, "updated_at": datetime.now(timezone.utc), "version": 1}}},
            upsert=True,
        )
    return list_consents(account)


@router.delete("/sensitive-history/{category}", status_code=204)
def delete_sensitive_history(category: HistoryCategory, account=Depends(get_account)):
    if category == "monitoring":
        with database_operation():
            change_consent(account, erase=True)
    else:
        set_consent(category, HistoryConsent(granted=False), account)
    return Response(status_code=204)
