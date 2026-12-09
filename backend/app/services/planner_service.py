from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from bson import ObjectId
from fastapi import HTTPException
from pymongo.errors import DuplicateKeyError

from app.database import get_collection

def utc_ms():
    return int(datetime.now(timezone.utc).timestamp() * 1000)


def millis(value):
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return int(value.timestamp() * 1000)


def local_day(now, zone):
    return datetime.fromtimestamp(now / 1000, ZoneInfo(zone)).date()


def resolve_wall(day, clock, zone):
    naive = datetime.combine(day, time.fromisoformat(clock))
    candidates = [naive.replace(tzinfo=zone, fold=fold) for fold in (0, 1)]
    roundtrips = [item.astimezone(timezone.utc).astimezone(zone) for item in candidates]
    valid = [item for item in roundtrips if item.replace(tzinfo=None) == naive]
    if valid:
        return min(millis(item) for item in valid), False
    # A nonexistent wall time moves forward by the DST gap.
    return min(millis(item) for item in roundtrips if item.replace(tzinfo=None) > naive), True


def window_for(spec, day):
    zone = ZoneInfo(spec["timezone"])
    midnight, _ = resolve_wall(day, "00:00", zone)
    if spec["kind"] == "flexible":
        end, shifted = resolve_wall(day + timedelta(days=1), "00:00", zone)
        return {"eligible_from_ms": midnight, "start_ms": midnight, "end_ms": end, "dst_adjusted": shifted}
    start, shifted_start = resolve_wall(day, spec["start_time"], zone)
    end_day = day + timedelta(days=spec["end_time"] < spec["start_time"])
    end, shifted_end = resolve_wall(end_day, spec["end_time"], zone)
    if end <= start:
        # Preserve the intended duration when moving a start through a DST gap crosses the end.
        wall_start = datetime.combine(day, time.fromisoformat(spec["start_time"]))
        wall_end = datetime.combine(end_day, time.fromisoformat(spec["end_time"]))
        end = start + int((wall_end - wall_start).total_seconds() * 1000)
        shifted_end = True
    return {"eligible_from_ms": midnight, "start_ms": start, "end_ms": end, "dst_adjusted": shifted_start or shifted_end}


def owned_active(collection, owner, identifier):
    if not identifier or not ObjectId.is_valid(identifier):
        return None
    return get_collection(collection).find_one({"_id": ObjectId(identifier), "owner_id": owner, "deleted_at": None})


def validate_plan_links(owner, spec):
    subject = owned_active("subjects", owner, spec["subject_id"])
    if spec["subject_id"] and not subject:
        raise HTTPException(422, "Selected subject is unavailable")
    task_ids = spec["task_ids"]
    tasks = get_collection("tasks").find({"owner_id": owner, "deleted_at": None,
                                          "_id": {"$in": [ObjectId(identifier) for identifier in task_ids]}}) if task_ids else []
    names = {str(task["_id"]): task["title"] for task in tasks}
    if len(names) != len(task_ids):
        raise HTTPException(422, "One or more linked tasks are unavailable")
    return {**spec, "subject_name": subject["name"] if subject else None, "task_names": names}


def occurrence_key(owner, plan_id, slot):
    return {"owner_id": owner, "plan_id": plan_id, "slot_key": slot}


def occurrence_fields(spec, day):
    return {"local_date": day.isoformat(), "spec": spec, "target_seconds": spec["target_minutes"] * 60,
            **window_for(spec, day)}


def applies(spec, day):
    if not spec or spec["date"] > day.isoformat():
        return False
    return spec["recurrence"] == "daily" or (
        day.weekday() in spec["weekdays"] if spec["recurrence"] == "weekly" else spec["date"] == day.isoformat()
    )


def sync_slot(collection, plan, day, current, now):
    slot = day.isoformat()
    version = next((entry for entry in reversed(plan["versions"]) if entry["effective"] <= slot), None)
    spec = version["spec"] if version else None
    key = occurrence_key(plan["owner_id"], plan["_id"], slot)
    if current and (current["eligible_from_ms"] <= now or current.get("changed_by_user")):
        return
    if not applies(spec, day) or (plan.get("cancel_from") and plan["cancel_from"] <= slot):
        if current and not current.get("cancelled_at"):
            collection.update_one({**key, "revision": current["revision"]}, {
                "$set": {"cancelled_at": now, "cancel_reason": "series", "series_revision": plan["revision"]},
                "$inc": {"revision": 1},
            })
        return
    if current and current.get("series_revision") == version["revision"]:
        return
    fields = {**occurrence_fields(spec, day), "series_revision": version["revision"], "cancelled_at": None}
    try:
        if current:
            collection.update_one({**key, "revision": current["revision"]},
                                  {"$set": fields, "$inc": {"revision": 1, "link_revision": 1}})
        else:
            collection.update_one(key, {"$setOnInsert": {**fields, "revision": 0, "link_revision": 0, "created_at": now}}, upsert=True)
    except DuplicateKeyError:
        # Another calendar request already materialized this slot.
        return


def materialize(owner, first, before, now):
    occurrences = get_collection("study_plan_occurrences")
    existing = {(item["plan_id"], item["slot_key"]): item for item in occurrences.find({
        "owner_id": owner, "local_date": {"$gte": first.isoformat(), "$lt": before.isoformat()},
        "replacement_of": None,
    })}
    plans = get_collection("study_plans").find({"owner_id": owner, "first_date": {"$lt": before.isoformat()}})
    for plan in plans:
        for offset in range((before - first).days):
            day = first + timedelta(days=offset)
            sync_slot(occurrences, plan, day, existing.get((plan["_id"], day.isoformat())), now)
    materialize_replacements(owner, first, before)


def refresh_future_slots(plan, effective, now):
    collection = get_collection("study_plan_occurrences")
    for item in collection.find({
        "owner_id": plan["owner_id"], "plan_id": plan["_id"], "local_date": {"$gte": effective},
        "replacement_of": None, "changed_by_user": {"$ne": True}, "eligible_from_ms": {"$gt": now},
    }):
        sync_slot(collection, plan, date.fromisoformat(item["local_date"]), item, now)


def materialize_replacement(source):
    replacement = source["replacement"]
    collection = get_collection("study_plan_occurrences")
    key = {"owner_id": source["owner_id"], "_id": replacement["_id"]}
    fields = {name: value for name, value in replacement.items() if name != "_id"}
    try:
        return collection.find_one_and_update(key, {"$setOnInsert": fields}, upsert=True, return_document=True)
    except DuplicateKeyError:
        return collection.find_one(key)


def materialize_replacements(owner, first, before):
    items = get_collection("study_plan_occurrences").find({
        "owner_id": owner, "replacement.local_date": {"$gte": first.isoformat(), "$lt": before.isoformat()},
    })
    for item in items:
        materialize_replacement(item)


def fetch_occurrence(owner, identifier):
    if not ObjectId.is_valid(identifier):
        return None
    return get_collection("study_plan_occurrences").find_one({"owner_id": owner, "_id": ObjectId(identifier)})


def task_state(task, cutoff):
    if not task:
        return {"completed": False, "completed_at": None}
    if cutoff is None:
        at = task.get("completed_at")
        return {"completed": task["status"] == "completed", "completed_at": millis(at) if at else None}
    events = [event for event in task.get("completion_events", []) if millis(event["at"]) < cutoff]
    if events:
        last = events[-1]
        complete = last["action"] == "completed"
        return {"completed": complete, "completed_at": millis(last["at"]) if complete else None}
    # Phase 9 retains every new transition. Unknown pre-existing outcomes are conservatively incomplete.
    return {"completed": False, "completed_at": None}


def progress(owner, occurrences, now):
    ids = [str(item["_id"]) for item in occurrences]
    tasks = {identifier for item in occurrences for identifier in item["spec"]["task_ids"]}
    task_map = {str(task["_id"]): task for task in get_collection("tasks").find({
        "owner_id": owner, "_id": {"$in": [ObjectId(identifier) for identifier in tasks]},
    }, {"title": 1, "subject_id": 1, "status": 1, "completed_at": 1, "completion_events": 1, "deleted_at": 1})} if tasks else {}
    sessions_by_id = {}
    if ids:
        cursor = get_collection("study_sessions").find({
            "owner_id": owner, "verified_links.occurrence_id": {"$in": ids}, "data": {"$exists": True},
        }, {"verified_links.occurrence_id": 1, "data.active_focus_seconds": 1,
            "data.unverified_focus_seconds": 1, "data.ended_at": 1})
        for entry in cursor:
            sessions_by_id.setdefault(entry["verified_links"]["occurrence_id"], []).append(entry["data"])
    return [render_occurrence(item, task_map, sessions_by_id.get(str(item["_id"]), []), now) for item in occurrences]


def render_occurrence(item, tasks, sessions, now):
    spec = item["spec"]
    cutoff = min(item["end_ms"], item["cancelled_at"]) if item.get("cancelled_at") else item["end_ms"]
    cutoff = cutoff if now >= cutoff else None
    rows = []
    for identifier in spec["task_ids"]:
        task = tasks.get(identifier)
        rows.append({"id": identifier, "title": task["title"] if task and cutoff is None else spec["task_names"][identifier],
                     "subject_id": task.get("subject_id") if task else None,
                     "archived": bool(not task or task.get("deleted_at")), "required": identifier in spec["required_task_ids"],
                     **task_state(task, cutoff)})
    required = [task for task in rows if task["required"]]
    all_done = bool(required) and all(task["completed"] for task in required)
    focus = 0
    duration_at = item["created_at"] if item["target_seconds"] == 0 else None
    for session in sorted(sessions, key=lambda value: value["ended_at"]):
        focus += max(0, session["active_focus_seconds"] - session["unverified_focus_seconds"])
        if duration_at is None and focus + 0.000001 >= item["target_seconds"]:
            duration_at = session["ended_at"]
    task_at = max((task["completed_at"] or 0 for task in required), default=0) if all_done else None
    method = spec["completion_method"]
    completion = {"manual": item.get("manual_completed_at"), "duration": duration_at, "tasks": task_at,
                  "both": max(duration_at, task_at) if duration_at is not None and task_at is not None else None}[method]
    has_progress = focus > 0 or any(task["completed"] for task in required)
    state = ("cancelled" if item.get("cancelled_at") else "completed" if completion is not None
             else ("partial" if has_progress else "missed") if now >= item["end_ms"]
             else "in-progress" if has_progress else "scheduled")
    return {**{key: value for key, value in spec.items() if key not in {"task_ids", "required_task_ids", "task_names", "date"}},
            "id": str(item["_id"]), "plan_id": str(item["plan_id"]), "date": item["local_date"],
            "start_ms": item["start_ms"], "end_ms": item["end_ms"], "eligible_from_ms": item["eligible_from_ms"],
            "created_at": item["created_at"], "cancelled_at": item.get("cancelled_at"), "replacement_of": item.get("replacement_of"),
            "replacement_id": str(item["replacement"]["_id"]) if item.get("replacement") else None,
            "replacement_kind": item.get("replacement_request", {}).get("kind"),
            "dst_adjusted": item["dst_adjusted"], "revision": item["revision"], "link_revision": item["link_revision"], "status": state, "completed_at": completion,
            "target_seconds": item["target_seconds"], "recorded_seconds": focus,
            "remaining_seconds": 0 if duration_at is not None else max(0, item["target_seconds"] - focus),
            "tasks": rows,
            "can_start": not item.get("cancelled_at") and completion is None and item["eligible_from_ms"] <= now < item["end_ms"]}


def session_occurrence(owner, data):
    identifier = data.study_plan_occurrence_id
    if not identifier:
        return None
    item = fetch_occurrence(owner, identifier)
    if (not item or not item["eligible_from_ms"] <= data.started_at < min(item["end_ms"], item.get("cancelled_at") or item["end_ms"])
            or (data.study_plan_revision != item["link_revision"])
            or (data.task_id and data.task_id not in item["spec"]["task_ids"])
            or (not data.task_id and item["spec"]["subject_id"] != data.subject_id)):
        raise HTTPException(409, {"code": "study_link_unavailable", "message": "The study plan link is no longer available."})
    return item
