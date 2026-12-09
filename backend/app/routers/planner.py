from datetime import date, timedelta
from math import ceil
from typing import Literal

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Header, Query
from pydantic import ValidationError
from pymongo.errors import DuplicateKeyError

from app.database import get_collection
from app.planner_models import PlanAction, PlanInput, PlanState, PlanUpdate, Replacement
from app.routers.study import database_operation
from app.services.jwt_dependency import get_account
from app.services.planner_service import (
    fetch_occurrence, local_day, materialize, materialize_replacement, occurrence_fields, progress,
    refresh_future_slots, utc_ms, validate_plan_links,
)
from app.task_models import Reference

router = APIRouter(prefix="/api/planner", tags=["Study Planner"])


def bounded_range(first, before):
    if first.year < 1970 or before.year >= 9999 or not 0 < (before - first).days <= 62:
        raise HTTPException(422, "Choose a date range between 1 and 62 days")


def plan_query(owner, plan_id):
    return {"owner_id": owner, "_id": ObjectId(plan_id)}


def require_plan(owner, plan_id):
    plan = get_collection("study_plans").find_one(plan_query(owner, plan_id))
    if not plan:
        raise HTTPException(404, "Study plan unavailable")
    return plan


def public_plan(plan):
    return {"id": str(plan["_id"]), "revision": plan["revision"], "cancel_from": plan.get("cancel_from"),
            "versions": plan["versions"]}


def update_plan(owner, plan_id, expected, changes):
    plan = get_collection("study_plans").find_one_and_update(
        {**plan_query(owner, plan_id), "revision": expected},
        {"$set": changes, "$inc": {"revision": 1}}, return_document=True,
    )
    if not plan:
        raise HTTPException(409, "Study plan changed. Reload and try again.")
    return plan


def require_occurrence(owner, occurrence_id):
    item = fetch_occurrence(owner, occurrence_id)
    if not item:
        raise HTTPException(404, "Study plan occurrence unavailable")
    return item


def update_occurrence(owner, item, expected, changes, link_changed=False):
    increments = {"revision": 1}
    if link_changed:
        increments["link_revision"] = 1
    updated = get_collection("study_plan_occurrences").find_one_and_update(
        {"owner_id": owner, "_id": item["_id"], "revision": expected},
        {"$set": changes, "$inc": increments}, return_document=True,
    )
    if not updated:
        raise HTTPException(409, "Study plan occurrence changed. Reload and try again.")
    return updated


def range_data(owner, first, before, now):
    lower, upper = first.isoformat(), before.isoformat()
    materialize(owner, first - timedelta(days=2), before + timedelta(days=2), now)
    documents = list(get_collection("study_plan_occurrences").find({
        "owner_id": owner, "local_date": {"$gte": lower, "$lt": upper},
    }).sort([("local_date", 1), ("start_ms", 1), ("_id", 1)]))
    existing_windows = list(get_collection("study_plan_occurrences").find({
        "owner_id": owner, "local_date": {"$gte": (first - timedelta(days=2)).isoformat(),
                                         "$lt": (before + timedelta(days=2)).isoformat()},
        "cancelled_at": None, "spec.kind": "scheduled",
    }, {"start_ms": 1, "end_ms": 1}).sort([("start_ms", 1), ("end_ms", 1)]))
    overlapping = set()
    furthest = None
    for window in existing_windows:
        if furthest and window["start_ms"] < furthest["end_ms"]:
            overlapping.update((window["_id"], furthest["_id"]))
        if not furthest or window["end_ms"] > furthest["end_ms"]:
            furthest = window
    rows = progress(owner, documents, now)
    for row in rows:
        row["overlap"] = ObjectId(row["id"]) in overlapping
    return rows


def deadlines(owner, first, before):
    return [{"id": str(task["_id"]), "title": task["title"], "date": task["due_date"], "status": task["status"]}
            for task in get_collection("tasks").find({
                "owner_id": owner, "deleted_at": None, "due_date": {"$gte": first.isoformat(), "$lt": before.isoformat()},
            }, {"title": 1, "due_date": 1, "status": 1}).sort([("due_date", 1), ("_id", 1)])]


@router.get("/plans")
def list_plans(page: int = Query(1, ge=1, le=10000), limit: int = Query(20, ge=1, le=100), account=Depends(get_account)):
    with database_operation():
        items = list(get_collection("study_plans").find({"owner_id": account["_id"]})
                     .sort([("first_date", -1), ("_id", -1)]).skip((page - 1) * limit).limit(limit + 1))
        return {"items": [public_plan(item) for item in items[:limit]], "page": page, "has_more": len(items) > limit}


@router.post("/plans", status_code=201)
def create_plan(data: PlanInput, request_id: Reference = Header(alias="Idempotency-Key"), account=Depends(get_account)):
    owner = account["_id"]
    key = {"owner_id": owner, "request_id": request_id}
    plans = get_collection("study_plans")
    payload = data.model_dump()
    now = utc_ms()
    with database_operation():
        plan = plans.find_one(key)
        if not plan:
            if date.fromisoformat(data.date) < local_day(now, data.timezone):
                raise HTTPException(422, "New plans must start today or later")
            spec = validate_plan_links(owner, payload)
            try:
                plan = plans.find_one_and_update(key, {"$setOnInsert": {
                    "original_payload": payload, "first_date": data.date, "revision": 0, "created_at": now,
                    "versions": [{"revision": 0, "effective": data.date, "spec": spec}],
                }}, upsert=True, return_document=True)
            except DuplicateKeyError:
                plan = plans.find_one(key)
        if plan["original_payload"] != payload:
            raise HTTPException(409, "This request already created a different study plan")
        day = date.fromisoformat(data.date)
        materialize(owner, day, day + timedelta(days=7), now)
        return public_plan(plan)


@router.get("/plans/{plan_id}")
def read_plan(plan_id: Reference, account=Depends(get_account)):
    with database_operation():
        return public_plan(require_plan(account["_id"], plan_id))


@router.patch("/plans/{plan_id}")
def edit_plan(plan_id: Reference, data: PlanUpdate, account=Depends(get_account)):
    owner = account["_id"]
    now = utc_ms()
    with database_operation():
        original = require_plan(owner, plan_id)
        if original.get("cancel_from"):
            raise HTTPException(409, "This series is cancelled")
        last = original["versions"][-1]
        if data.timezone != last["spec"]["timezone"]:
            raise HTTPException(422, "Create a new series to change the series time zone")
        if date.fromisoformat(data.date) <= local_day(now, data.timezone) or data.date < original["first_date"]:
            raise HTTPException(422, "Series changes apply from a future date on or after the first occurrence")
        spec = validate_plan_links(owner, data.model_dump(exclude={"expected_revision"}))
        versions = [version for version in original["versions"] if version["effective"] < data.date]
        versions.append({"revision": data.expected_revision + 1, "effective": data.date, "spec": spec})
        plan = update_plan(owner, plan_id, data.expected_revision, {"versions": versions})
        refresh_future_slots(plan, data.date, now)
        day = date.fromisoformat(data.date)
        materialize(owner, day, day + timedelta(days=7), now)
        return public_plan(plan)


@router.post("/plans/{plan_id}/cancel")
def cancel_plan(plan_id: Reference, data: PlanAction, account=Depends(get_account)):
    owner = account["_id"]
    now = utc_ms()
    with database_operation():
        plan = require_plan(owner, plan_id)
        if plan.get("cancel_from"):
            return public_plan(plan)
        tomorrow = local_day(now, plan["versions"][-1]["spec"]["timezone"]) + timedelta(days=1)
        updated = update_plan(owner, plan_id, data.expected_revision, {"cancel_from": tomorrow.isoformat()})
        get_collection("study_plan_occurrences").update_many({
            "owner_id": owner, "plan_id": plan["_id"], "local_date": {"$gte": tomorrow.isoformat()},
            "cancelled_at": None, "replacement_of": None,
        }, {"$set": {"cancelled_at": now, "cancel_reason": "series"}, "$inc": {"revision": 1}})
        return public_plan(updated)


@router.get("/occurrences")
def list_occurrences(
    first: date, before: date, status: PlanState | None = None, subject_id: Reference | None = None,
    task_id: Reference | None = None, page: int = Query(1, ge=1, le=10000), limit: int = Query(100, ge=1, le=100),
    account=Depends(get_account),
):
    bounded_range(first, before)
    owner = account["_id"]
    with database_operation():
        items = [row for row in range_data(owner, first, before, utc_ms())
                 if (not status or row["status"] == status) and (not subject_id or row["subject_id"] == subject_id)
                 and (not task_id or any(task["id"] == task_id for task in row["tasks"]))]
        offset = (page - 1) * limit
        return {"items": items[offset:offset + limit], "page": page, "has_more": len(items) > offset + limit,
                "deadlines": deadlines(owner, first, before) if page == 1 else []}


@router.get("/summary")
def summary(day: date, account=Depends(get_account)):
    if day.year < 1970 or day.year >= 9999:
        raise HTTPException(422, "Choose a supported calendar date")
    owner = account["_id"]
    with database_operation():
        before = day + timedelta(days=8)
        items = range_data(owner, day, before, utc_ms())
        today = [item for item in items if item["date"] == day.isoformat()]
        eligible = [item for item in today if item["status"] != "cancelled"]
        required = {}
        for item in eligible:
            for task in item["tasks"]:
                if task["required"]:
                    required[task["id"]] = required.get(task["id"], True) and task["completed"]
        daily = list(get_collection("study_sessions").aggregate([
            {"$match": {"owner_id": owner, "data": {"$exists": True}}},
            {"$group": {"_id": None, "seconds": {"$sum": f"$data.daily_active_seconds.{day.isoformat()}"}}},
        ]))
        settings = get_collection("study_settings").find_one({"_id": owner}) or {}
        goal_history = settings.get("goal_history", {}).get("dailyGoalMinutes", {})
        latest_goal_day = max((key for key in goal_history if key <= day.isoformat()), default=None)
        daily_goal = goal_history[latest_goal_day] if latest_goal_day else None if goal_history else settings.get("dailyGoalMinutes")
        return {
            "day": day.isoformat(), "planned_seconds": sum(item["target_seconds"] for item in eligible),
            "recorded_seconds": sum(item["recorded_seconds"] for item in today),
            "remaining_seconds": sum(item["remaining_seconds"] for item in eligible),
            "completed": sum(item["status"] == "completed" for item in eligible),
            "scheduled": len(eligible), "required_tasks": len(required), "completed_tasks": sum(required.values()),
            "missed": sum(item["status"] == "missed" for item in eligible),
            "partial": sum(item["status"] == "partial" for item in eligible),
            "daily_focus_seconds": daily[0]["seconds"] if daily else 0, "daily_goal_minutes": daily_goal,
            "today": today, "upcoming": [item for item in items if item["date"] != day.isoformat()
                                         and item["status"] in ("scheduled", "in-progress")][:8],
            "deadlines": deadlines(owner, day, before),
        }


@router.get("/occurrences/{occurrence_id}")
def read_occurrence(occurrence_id: Reference, account=Depends(get_account)):
    owner = account["_id"]
    with database_operation():
        item = require_occurrence(owner, occurrence_id)
        now = utc_ms()
        if item["eligible_from_ms"] > now and not item.get("changed_by_user"):
            day = date.fromisoformat(item["local_date"])
            materialize(owner, day, day + timedelta(days=1), now)
            item = require_occurrence(owner, occurrence_id)
        return progress(owner, [item], now)[0]


@router.patch("/occurrences/{occurrence_id}")
def edit_occurrence(occurrence_id: Reference, data: PlanUpdate, account=Depends(get_account)):
    owner = account["_id"]
    now = utc_ms()
    with database_operation():
        item = require_occurrence(owner, occurrence_id)
        current = progress(owner, [item], now)[0]
        if item.get("cancelled_at") or now >= item["end_ms"] or current["status"] == "completed" or current["recorded_seconds"] > 0:
            raise HTTPException(409, "This occurrence has history. Use Carry Forward or Reschedule.")
        if data.date != item["local_date"] or data.timezone != item["spec"]["timezone"]:
            raise HTTPException(422, "Use Reschedule to change the date")
        spec = validate_plan_links(owner, data.model_dump(exclude={"expected_revision"}))
        fields = occurrence_fields(spec, date.fromisoformat(data.date))
        if item.get("replacement_of") and data.target_minutes == max(1, ceil(item["target_seconds"] / 60)):
            fields["target_seconds"] = item["target_seconds"]
        updated = update_occurrence(owner, item, data.expected_revision, {
            **fields, "changed_by_user": True,
        }, link_changed=True)
        return progress(owner, [updated], now)[0]


def replace_occurrence(owner, occurrence_id, data, kind):
    now = utc_ms()
    item = require_occurrence(owner, occurrence_id)
    request = {"kind": kind, **data.model_dump(exclude={"expected_revision"})}
    previous = item.get("replacement")
    if previous:
        if previous.get("replacement_request") != request:
            raise HTTPException(409, "This occurrence already has a replacement")
        return progress(owner, [materialize_replacement(item)], now)[0]
    public = progress(owner, [item], now)[0]
    if public["status"] in ("completed", "cancelled") or (kind == "carry-forward" and public["status"] not in ("missed", "partial")):
        raise HTTPException(409, "This occurrence cannot be moved with that action")
    day = date.fromisoformat(data.date)
    if day < local_day(now, item["spec"]["timezone"]) or (kind == "carry-forward" and data.date <= item["local_date"]):
        raise HTTPException(422, "Select a later available date")
    source = item["spec"]
    try:
        payload = PlanInput.model_validate({**{key: source[key] for key in PlanInput.model_fields}, "date": data.date,
                                            "start_time": data.start_time, "end_time": data.end_time, "recurrence": "once", "weekdays": []})
    except ValidationError:
        raise HTTPException(422, "Check the replacement date and times") from None
    identifier = ObjectId()
    fields = occurrence_fields({**payload.model_dump(), "subject_name": source["subject_name"], "task_names": source["task_names"]}, day)
    if fields["end_ms"] <= now:
        raise HTTPException(422, "Choose a replacement that has not ended")
    replacement = {
        "_id": identifier, "plan_id": item["plan_id"], "slot_key": f"replacement:{item['_id']}",
        **fields, "target_seconds": ceil(public["remaining_seconds"]), "created_at": now, "revision": 0,
        "link_revision": 0, "changed_by_user": True, "cancelled_at": None, "replacement_of": occurrence_id,
        "replacement_request": request,
    }
    changes = {"replacement": replacement, "changed_by_user": True}
    if kind == "reschedule" and now < item["end_ms"]:
        changes.update(cancelled_at=now, cancel_reason="rescheduled")
    updated = update_occurrence(owner, item, data.expected_revision, changes)
    return progress(owner, [materialize_replacement(updated)], now)[0]


@router.post("/occurrences/{occurrence_id}/reschedule")
def reschedule(occurrence_id: Reference, data: Replacement, account=Depends(get_account)):
    with database_operation():
        return replace_occurrence(account["_id"], occurrence_id, data, "reschedule")


@router.post("/occurrences/{occurrence_id}/carry-forward")
def carry_forward(occurrence_id: Reference, data: Replacement, account=Depends(get_account)):
    with database_operation():
        return replace_occurrence(account["_id"], occurrence_id, data, "carry-forward")


@router.post("/occurrences/{occurrence_id}/claim-reminder")
def claim_reminder(occurrence_id: Reference, account=Depends(get_account)):
    owner = account["_id"]
    now = utc_ms()
    with database_operation():
        item = require_occurrence(owner, occurrence_id)
        settings = get_collection("study_settings").find_one({"_id": owner}) or {}
        settings = settings.get("notifications", {})
        if not settings.get("enabled", True) or not settings.get("planReminders", False):
            return {"claimed": False}
        if (item["spec"]["kind"] != "scheduled" or item.get("cancelled_at") is not None
                or not 0 < item["start_ms"] - now <= 15 * 60_000
                or progress(owner, [item], now)[0]["status"] != "scheduled"):
            return {"claimed": False}
        key = f"{item['start_ms']}:{item['link_revision']}"
        updated = get_collection("study_plan_occurrences").find_one_and_update(
            {"owner_id": owner, "_id": item["_id"], "revision": item["revision"], "reminder_key": {"$ne": key}},
            {"$set": {"reminder_key": key}}, return_document=True,
        )
        return {"claimed": bool(updated), "key": key}


@router.post("/occurrences/{occurrence_id}/{action}")
def occurrence_action(occurrence_id: Reference, action: Literal["cancel", "complete", "reopen"], data: PlanAction, account=Depends(get_account)):
    owner = account["_id"]
    now = utc_ms()
    with database_operation():
        item = require_occurrence(owner, occurrence_id)
        public = progress(owner, [item], now)[0]
        if action == "cancel":
            if item.get("cancelled_at"):
                return public
            if public["status"] == "completed" or now >= item["end_ms"]:
                raise HTTPException(409, "This occurrence is already closed")
            changes = {"cancelled_at": now, "cancel_reason": "manual"}
        else:
            if item.get("cancelled_at") or item["spec"]["completion_method"] != "manual":
                raise HTTPException(409, "Manual completion applies only to uncancelled manual plans")
            if bool(item.get("manual_completed_at")) == (action == "complete"):
                return public
            changes = {"manual_completed_at": now if action == "complete" else None}
        updated = update_occurrence(owner, item, data.expected_revision, {**changes, "changed_by_user": True})
        return progress(owner, [updated], now)[0]
