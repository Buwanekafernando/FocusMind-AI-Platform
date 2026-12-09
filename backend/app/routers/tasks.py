from datetime import date, datetime, timezone
import re

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pymongo.errors import DuplicateKeyError

from app.database import get_collection
from app.routers.study import database_operation
from app.services.jwt_dependency import get_account
from app.task_models import Reference, TaskCreate, TaskPatch, TaskStatus, Priority, SubtaskInput, SubtaskPatch, TaxonomyInput
from typing import Literal

router = APIRouter(prefix="/api/tasks", tags=["Tasks"])
TAXONOMIES = ("subjects", "categories")


def utcnow():
    return datetime.now(timezone.utc)


def scope(account):
    return {"owner_id": account["_id"], "deleted_at": None}


def task_query(account, task_id):
    return {**scope(account), "_id": ObjectId(task_id)}


def fetch_task(account, task_id):
    item = get_collection("tasks").find_one(task_query(account, task_id))
    if not item:
        raise HTTPException(404, "Task unavailable")
    return item


def taxonomy_item(collection, account, ref):
    if ref is None:
        return None
    if not ObjectId.is_valid(ref):
        return None
    return get_collection(collection).find_one({**scope(account), "_id": ObjectId(ref)})


def check_taxonomy(account, values):
    for collection, field in (("subjects", "subject_id"), ("categories", "category_id")):
        if values.get(field) is not None and not taxonomy_item(collection, account, values[field]):
            raise HTTPException(422, f"Selected {field.removesuffix('_id')} is unavailable")


def task_progress(account, ids):
    if not ids:
        return {}
    rows = get_collection("study_sessions").aggregate([
        {"$match": {"owner_id": account["_id"], "verified_links.task_id": {"$in": ids}, "data": {"$exists": True}}},
        {"$group": {
            "_id": "$verified_links.task_id",
            "seconds": {"$sum": {"$max": [0, {"$subtract": ["$data.active_focus_seconds", "$data.unverified_focus_seconds"]}]}},
            "count": {"$sum": 1},
        }},
    ])
    return {row["_id"]: row for row in rows}


def render_tasks(items, account, today):
    totals = task_progress(account, [str(item["_id"]) for item in items])
    names = {}
    for collection, field in (("subjects", "subject_id"), ("categories", "category_id")):
        ids = {ObjectId(item[field]) for item in items if item.get(field)}
        names[field] = {str(entry["_id"]): entry for entry in get_collection(collection).find(
            {"owner_id": account["_id"], "_id": {"$in": list(ids)}}
        )} if ids else {}
    result = []
    for item in items:
        key = str(item["_id"])
        total = totals.get(key, {})
        output = {name: value for name, value in item.items()
                  if name not in {"_id", "owner_id", "deleted_at", "completion_events", "title_key", "due_sort", "priority_rank"}}
        output.update(id=key, recorded_focus_seconds=total.get("seconds", 0),
                      linked_session_count=total.get("count", 0),
                      overdue=bool(item.get("due_date") and item["due_date"] < today and item["status"] != "completed"))
        for field, label in (("subject_id", "subject"), ("category_id", "category")):
            entry = names[field].get(item.get(field))
            output[label] = entry["name"] if entry else None
            if entry and entry.get("deleted_at"):
                output[field] = None
        result.append(output)
    return result


def task_response(account, item):
    return render_tasks([item], account, date.today().isoformat())[0]


@router.get("/summary")
def summary(today: date, account=Depends(get_account)):
    day = today.isoformat()
    where = scope(account)
    incomplete = {"status": {"$ne": "completed"}}
    with database_operation():
        tasks = get_collection("tasks")
        totals = {
            "total": tasks.count_documents(where),
            "pending": tasks.count_documents({**where, "status": "pending"}),
            "in_progress": tasks.count_documents({**where, "status": "in-progress"}),
            "completed": tasks.count_documents({**where, "status": "completed"}),
            "overdue": tasks.count_documents({**where, **incomplete, "due_date": {"$lt": day, "$type": "string"}}),
            "due_today": tasks.count_documents({**where, **incomplete, "due_date": day}),
        }
        next_items = list(tasks.find({**where, **incomplete, "due_date": {"$gte": day}})
                          .sort([("due_date", 1), ("_id", 1)]).limit(6))
        upcoming = render_tasks(next_items, account, day)
        fallback = [] if upcoming else list(tasks.find({**where, **incomplete}).sort([("updated_at", -1), ("_id", 1)]).limit(1))
        return {**totals, "upcoming": upcoming, "quick_start": next(iter(render_tasks(fallback, account, day)), None)}


@router.get("")
def list_tasks(
    today: date, page: int = Query(1, ge=1, le=10000), limit: int = Query(20, ge=1, le=100),
    q: str = Query("", max_length=120), view: Literal["all", "today", "upcoming", "completed"] = "all",
    status: TaskStatus | None = None, priority: Priority | None = None,
    subject_id: Reference | None = None, category_id: Reference | None = None,
    due_date: date | None = None, overdue: bool = False,
    sort: Literal["due", "recent", "title", "priority"] = "recent", account=Depends(get_account),
):
    day = today.isoformat()
    where = scope(account)
    for key, value in (("status", status), ("priority", priority), ("subject_id", subject_id), ("category_id", category_id)):
        if value:
            where[key] = value
    if (view == "completed" and (overdue or status not in (None, "completed"))) or (
        (overdue or view in ("today", "upcoming")) and status == "completed"
    ):
        return {"items": [], "page": page, "has_more": False}
    if view == "completed":
        where["status"] = "completed"
    elif (overdue or view in ("today", "upcoming")) and not status:
        where["status"] = {"$ne": "completed"}
    due = due_date.isoformat() if due_date else None
    if (overdue and (view in ("today", "upcoming") or (due and due >= day))
            or (due and ((view == "today" and due != day) or (view == "upcoming" and due <= day)))):
        return {"items": [], "page": page, "has_more": False}
    if due:
        where["due_date"] = due
    elif overdue:
        where["due_date"] = {"$lt": day, "$type": "string"}
    elif view in ("today", "upcoming"):
        where["due_date"] = day if view == "today" else {"$gt": day}
    if q.strip():
        term = {"$regex": re.escape(q.strip()), "$options": "i"}
        where["$or"] = [{"title": term}, {"description": term}]
    orders = {"recent": [("updated_at", -1)], "title": [("title_key", 1)],
              "due": [("due_sort", 1)], "priority": [("priority_rank", -1), ("due_sort", 1)]}
    with database_operation():
        items = list(get_collection("tasks").find(where).sort([*orders[sort], ("_id", 1)])
                     .skip((page - 1) * limit).limit(limit + 1))
        return {"items": render_tasks(items[:limit], account, day), "page": page, "has_more": len(items) > limit}


def task_fields(values):
    if "title" in values:
        values["title_key"] = values["title"].casefold()
    if "due_date" in values:
        values["due_sort"] = values["due_date"] or "~"
    if "priority" in values:
        values["priority_rank"] = {"low": 1, "medium": 2, "high": 3}[values["priority"]]
    return values


@router.post("", status_code=201)
def create_task(data: TaskCreate, account=Depends(get_account)):
    values = task_fields(data.model_dump())
    now = utcnow()
    values["subtasks"] = [{"id": str(ObjectId()), **item} for item in values["subtasks"]]
    values.update(owner_id=account["_id"], status="pending", completed_at=None,
                  created_at=now, updated_at=now, deleted_at=None, version=0, completion_events=[])
    with database_operation():
        check_taxonomy(account, values)
        values["_id"] = get_collection("tasks").insert_one(values).inserted_id
        return task_response(account, values)


@router.get("/{task_id}")
def read_task(task_id: Reference, account=Depends(get_account)):
    with database_operation():
        return task_response(account, fetch_task(account, task_id))


def change_task(account, task_id, original, changes, completion_action=None):
    now = utcnow()
    update = {"$set": {**changes, "updated_at": now}, "$inc": {"version": 1}}
    if completion_action:
        update["$push"] = {"completion_events": {"$each": [{"action": completion_action, "at": now}], "$slice": -1000}}
    result = get_collection("tasks").find_one_and_update(
        {**task_query(account, task_id), "version": original["version"]},
        update, return_document=True,
    )
    if not result:
        raise HTTPException(409, "Task changed. Reload and try again.")
    return result


@router.patch("/{task_id}")
def update_task(task_id: Reference, data: TaskPatch, account=Depends(get_account)):
    changes = task_fields(data.model_dump(exclude_unset=True))
    expected = changes.pop("expected_version", None)
    with database_operation():
        item = fetch_task(account, task_id)
        if expected is not None and expected != item["version"]:
            raise HTTPException(409, "Task changed. Reopen the editor and try again.")
        check_taxonomy(account, changes)
        if "status" in changes and item["status"] == "completed":
            raise HTTPException(409, "Reopen this task before changing its status")
        return task_response(account, change_task(account, task_id, item, changes) if changes else item)


@router.delete("/{task_id}", status_code=204)
def delete_task(task_id: Reference, account=Depends(get_account)):
    with database_operation():
        get_collection("tasks").update_one(task_query(account, task_id), {"$set": {"deleted_at": utcnow(), "updated_at": utcnow()}})
    return Response(status_code=204)


@router.post("/{task_id}/complete")
def complete_task(task_id: Reference, account=Depends(get_account)):
    with database_operation():
        item = fetch_task(account, task_id)
        if item["status"] != "completed":
            item = change_task(account, task_id, item, {"status": "completed", "completed_at": utcnow()}, "completed")
        return task_response(account, item)


@router.post("/{task_id}/reopen")
def reopen_task(task_id: Reference, account=Depends(get_account)):
    with database_operation():
        item = fetch_task(account, task_id)
        if item["status"] == "completed":
            item = change_task(account, task_id, item, {"status": "pending", "completed_at": None}, "reopened")
        return task_response(account, item)


def modify_subtask(account, task_id, subtask_id, data):
    with database_operation():
        item = fetch_task(account, task_id)
        subtasks = item["subtasks"]
        if subtask_id is None:
            if len(subtasks) >= 50:
                raise HTTPException(422, "A task can have up to 50 subtasks")
            subtasks.append({"id": str(ObjectId()), **data.model_dump()})
        else:
            index = next((index for index, subtask in enumerate(subtasks) if subtask["id"] == subtask_id), None)
            if index is None:
                raise HTTPException(404, "Subtask unavailable")
            if data is None:
                subtasks.pop(index)
            else:
                subtasks[index] = {**subtasks[index], **data.model_dump(exclude_unset=True)}
        return task_response(account, change_task(account, task_id, item, {"subtasks": subtasks}))


@router.post("/{task_id}/subtasks", status_code=201)
def add_subtask(task_id: Reference, data: SubtaskInput, account=Depends(get_account)):
    return modify_subtask(account, task_id, None, data)


@router.patch("/{task_id}/subtasks/{subtask_id}")
def edit_subtask(task_id: Reference, subtask_id: Reference, data: SubtaskPatch, account=Depends(get_account)):
    return modify_subtask(account, task_id, subtask_id, data)


@router.delete("/{task_id}/subtasks/{subtask_id}")
def delete_subtask(task_id: Reference, subtask_id: Reference, account=Depends(get_account)):
    return modify_subtask(account, task_id, subtask_id, None)


def taxonomy_router(collection):
    routes = APIRouter(prefix=f"/api/{collection}", tags=[collection.title()])

    def render(item):
        return {"id": str(item["_id"]), "name": item["name"]}

    @routes.get("")
    def list_items(page: int = Query(1, ge=1, le=10000), limit: int = Query(100, ge=1, le=100), account=Depends(get_account)):
        with database_operation():
            items = list(get_collection(collection).find(scope(account)).sort([("name_key", 1), ("_id", 1)])
                         .skip((page - 1) * limit).limit(limit + 1))
            return {"items": [render(item) for item in items[:limit]], "page": page, "has_more": len(items) > limit}

    @routes.post("", status_code=201)
    def create_item(data: TaxonomyInput, account=Depends(get_account)):
        now = utcnow()
        item = {**scope(account), "name": data.name, "name_key": data.name.casefold(), "created_at": now, "updated_at": now}
        with database_operation():
            try:
                item["_id"] = get_collection(collection).insert_one(item).inserted_id
            except DuplicateKeyError:
                raise HTTPException(409, "That name is already in use") from None
            return render(item)

    @routes.patch("/{item_id}")
    def rename_item(item_id: Reference, data: TaxonomyInput, account=Depends(get_account)):
        with database_operation():
            try:
                item = get_collection(collection).find_one_and_update(
                    {**scope(account), "_id": ObjectId(item_id)},
                    {"$set": {"name": data.name, "name_key": data.name.casefold(), "updated_at": utcnow()}},
                    return_document=True,
                )
            except DuplicateKeyError:
                raise HTTPException(409, "That name is already in use") from None
            if not item:
                raise HTTPException(404, "Label unavailable")
            return render(item)

    @routes.delete("/{item_id}", status_code=204)
    def archive_item(item_id: Reference, account=Depends(get_account)):
        with database_operation():
            get_collection(collection).update_one(
                {**scope(account), "_id": ObjectId(item_id)}, {"$set": {"deleted_at": utcnow(), "updated_at": utcnow()}}
            )
        return Response(status_code=204)

    return routes
