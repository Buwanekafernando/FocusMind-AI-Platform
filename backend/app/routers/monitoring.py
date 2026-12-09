from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import ValidationError

from app.database import get_collection
from app.monitoring_models import ConsentChange, MonitoringHistory
from app.routers.study import database_operation, session_response
from app.services.analytics_service import wall_bounds
from app.services.jwt_dependency import get_account
from app.services.monitoring_history import active_history, change_consent, consent_status, upload
from app.study_models import Identifier
from app.task_models import Reference


def no_cache(response: Response):
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(prefix="/api/monitoring", tags=["Monitoring history"], dependencies=[Depends(no_cache)])


@router.get("/consent")
def read_consent(account=Depends(get_account)):
    with database_operation():
        return consent_status(account["_id"])


@router.put("/consent")
def write_consent(change: ConsentChange, account=Depends(get_account)):
    with database_operation():
        return change_consent(account, change.enabled, change.retention_days)


@router.delete("/history")
def erase_history(account=Depends(get_account)):
    with database_operation():
        return change_consent(account, erase=True)


def persist(owner, session_id, payload):
    with database_operation():
        upload(owner, session_id, payload)


@router.put("/history/{session_id}", status_code=204)
async def save_history(session_id: Identifier, request: Request, account=Depends(get_account)):
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > 512_000:
            raise HTTPException(413, "Monitoring history payload is too large")
        body.extend(chunk)
    try:
        payload = MonitoringHistory.model_validate_json(body)
    except ValidationError:
        # Validation errors must not echo submitted sensitive values.
        raise HTTPException(422, "Invalid monitoring history payload") from None
    await run_in_threadpool(persist, account["_id"], session_id, payload)
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


@router.get("/sessions/{session_id}")
def session_detail(session_id: Identifier, account=Depends(get_account)):
    with database_operation():
        owner = account["_id"]
        record = get_collection("study_sessions").find_one({"owner_id": owner, "session_id": session_id,
                                                             "data": {"$exists": True}})
        if not record:
            raise HTTPException(404, "Saved study session unavailable")
        history = get_collection("study_monitoring_history").find_one({**active_history(owner), "session_id": session_id})
        return {"session": session_response(record), "timer_spans": record["data"].get("timer_spans"),
                "monitoring": history["payload"] if history else None, "expires_at": history["expires_at"] if history else None}


COVERAGE = ("eligible_ms", "camera_ms", "face_ms", "eyes_ms", "camera_samples", "eye_samples", "expression_ms")


def aggregate(rows, lower, upper, zone):
    days = defaultdict(Counter)
    expressions = defaultdict(Counter)
    events = []
    versions = set()
    sessions = []
    for index, row in enumerate(rows):
        if index == 500:
            raise HTTPException(422, "Narrow the date range to fewer monitored sessions")
        payload = row["payload"]
        matched = False
        for bucket in payload["buckets"]:
            at = bucket["minute_ms"]
            if at + 60000 <= lower or at >= upper:
                continue
            day = datetime.fromtimestamp(at / 1000, zone).date().isoformat()
            days[day].update({key: bucket[key] for key in COVERAGE})
            expressions[day].update(bucket["expressions"])
            matched = True
        for event in payload["events"]:
            if lower <= event["start_ms"] < upper:
                day = datetime.fromtimestamp(event["start_ms"] / 1000, zone).date().isoformat()
                kind = event["kind"]
                days[day][kind + "_count"] += 1
                days[day][kind + "_ms"] += event["end_ms"] - event["start_ms"]
                events.append(event)
                matched = True
        if matched:
            sessions.append(row["session_id"])
            versions.add((payload["version"], payload["eye_model"], payload["expression_model"]))
    totals = sum(days.values(), Counter())
    cursor = datetime.fromtimestamp(lower / 1000, zone).date()
    last = datetime.fromtimestamp((upper - 1) / 1000, zone).date()
    while cursor <= last:
        days[cursor.isoformat()]
        cursor += timedelta(days=1)
    duration = [event["end_ms"] - event["start_ms"] for event in events if event["kind"] == "closure"]
    observed = totals["eyes_ms"]
    return {"available": bool(sessions), "sessions": sessions, "versions": sorted(versions),
            "totals": {**{key: totals[key] for key in COVERAGE}, "events": totals["closure_count"] if observed else None,
                       "average_ms": sum(duration) / len(duration) if duration else None, "max_ms": max(duration, default=None),
                       "events_per_hour": totals["closure_count"] * 3600000 / observed if observed else None,
                       "interruptions": totals["interruption_count"], "interrupted_ms": totals["interruption_ms"]},
            "expressions": dict(sum(expressions.values(), Counter())),
            "days": [{"date": day, "events": counts["closure_count"] if counts["eyes_ms"] else None,
                      "closure_ms": counts["closure_ms"] if counts["eyes_ms"] else None,
                      "expressions": dict(expressions[day]), **{key: counts[key] for key in COVERAGE}}
                     for day, counts in sorted(days.items())]}


@router.get("/report")
def monitoring_report(first: date, before: date, tz: str = Query("UTC", max_length=80),
                      subject_id: Reference | None = None, task_id: Reference | None = None,
                      plan_id: Reference | None = None, account=Depends(get_account)):
    if first.year < 1970 or before.year >= 9999 or not 0 < (before - first).days <= 366:
        raise HTTPException(422, "Choose a report range between 1 and 366 days")
    try:
        zone = ZoneInfo(tz)
    except (ValueError, ZoneInfoNotFoundError):
        raise HTTPException(422, "Choose a valid IANA reporting time zone") from None
    lower, upper = wall_bounds(first, before, zone)
    owner = account["_id"]
    with database_operation():
        condition = {**active_history(owner), "end_ms": {"$gte": lower}, "start_ms": {"$lt": upper}}
        match = {"study.data": {"$exists": True}}
        for key, value in (("subject_id", subject_id), ("task_id", task_id)):
            if value:
                match[f"study.verified_links.{key}"] = value
        if plan_id:
            ids = list(get_collection("study_plan_occurrences").find({"owner_id": owner, "plan_id": ObjectId(plan_id)}, {"_id": 1}).limit(5001))
            if len(ids) > 5000:
                raise HTTPException(422, "Choose a plan with fewer occurrences")
            match["study.verified_links.occurrence_id"] = {"$in": [str(item["_id"]) for item in ids]}
        query = get_collection("study_monitoring_history").aggregate([
            {"$match": condition}, {"$sort": {"end_ms": -1}},
            {"$lookup": {"from": "study_sessions", "let": {"id": "$session_id"}, "pipeline": [
                {"$match": {"owner_id": owner, "$expr": {"$eq": ["$session_id", "$$id"]}}},
                {"$project": {"verified_links": 1, "data.started_at": 1}},
            ], "as": "study"}},
            {"$unwind": "$study"}, {"$match": match}, {"$limit": 501}, {"$project": {"study": 0}},
        ])
        with query:
            return aggregate(query, lower, upper, zone)
