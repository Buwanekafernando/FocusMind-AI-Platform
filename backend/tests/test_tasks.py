import os
from uuid import uuid4

from bson import ObjectId
from pymongo import MongoClient
from pydantic import ValidationError
import pytest

from app import database
from app.database import ensure_study_indexes
from app.routers import auth, study, tasks
from app.services import jwt_dependency
from app.task_models import TaskCreate
from test_study import payload


@pytest.fixture
def task_database(monkeypatch):
    if os.environ.get("FOCUSMIND_TEST_REAL_MONGO") != "1":
        pytest.skip("Enable live local MongoDB tests with FOCUSMIND_TEST_REAL_MONGO=1")
    mongo = MongoClient("mongodb://127.0.0.1:27017", serverSelectionTimeoutMS=2000)
    mongo.admin.command("ping")
    name = f"focusmind_phase8_test_{uuid4().hex}"
    db = mongo[name]
    try:
        ensure_study_indexes(db)
        for module in (auth, study, tasks, jwt_dependency, database):
            monkeypatch.setattr(module, "get_collection", db.__getitem__)
        yield db
    finally:
        mongo.drop_database(name)
        mongo.close()


def login(client, email, register=False):
    credentials = {"email": email, "password": "test-password-long"}
    if register:
        assert client.post("/api/auth/register", json=credentials).status_code == 200
    response = client.post("/api/auth/login", json=credentials)
    assert response.status_code == 200
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def create(client, url, data, headers):
    response = client.post(url, json=data, headers=headers)
    assert response.status_code == 201, response.text
    return response.json()


@pytest.mark.parametrize("invalid", [
    {"title": "  "}, {"title": "Valid", "estimated_minutes": 0},
    {"title": "Valid", "due_date": "2026-02-30"}, {"title": "Valid", "owner_id": "foreign"},
    {"title": "Valid", "priority": "urgent"}, {"title": "Valid", "status": "completed"},
])
def test_task_validation(invalid):
    with pytest.raises(ValidationError):
        TaskCreate.model_validate(invalid)


def test_task_access_requires_an_account(client):
    assert client.get("/api/tasks", params={"today": "2026-01-01"}).status_code == 401


def test_task_lifecycle_taxonomy_summary_and_isolation(client, task_database):
    alice = login(client, "one@example.com", register=True)
    bob = login(client, "two@example.com", register=True)
    subject = create(client, "/api/subjects", {"name": "Mathematics"}, alice)
    category = create(client, "/api/categories", {"name": "Revision"}, alice)
    assert client.post("/api/subjects", json={"name": "MATHEMATICS"}, headers=alice).status_code == 409
    assert create(client, "/api/subjects", {"name": "MATHEMATICS"}, bob)
    quick = create(client, "/api/tasks", {"title": "Quick task"}, alice)
    assert quick["subtasks"] == [] and quick["estimated_minutes"] is None
    other = create(client, "/api/tasks", {"title": "Next week", "due_date": "2026-01-08"}, alice)
    route = f"/api/tasks/{quick['id']}"
    assert client.get(route, headers=bob).status_code == 404
    assert client.patch(route, json={"title": "Other title"}, headers=bob).status_code == 404
    assert client.post(f"{route}/complete", headers=bob).status_code == 404
    assert client.delete(route, headers=bob).status_code == 204
    assert client.post("/api/tasks", json={"title": "Bad", "subject_id": subject["id"]}, headers=bob).status_code == 422
    response = client.patch(route, json={"description": "Chapters 1â€“3", "subject_id": subject["id"],
                                        "category_id": category["id"], "due_date": "2026-01-01",
                                        "priority": "high", "estimated_minutes": 30, "status": "in-progress"}, headers=alice)
    assert response.status_code == 200, response.text
    assert response.json()["subject"] == "Mathematics"
    stale = client.patch(route, json={"title": "Stale edit", "expected_version": quick["version"]}, headers=alice)
    assert stale.status_code == 409
    updated = create(client, f"{route}/subtasks", {"title": "Chapter 1"}, alice)
    sid = updated["subtasks"][0]["id"]
    subroute = f"{route}/subtasks/{sid}"
    changed = client.patch(subroute, json={"title": "Chapter 1 review", "completed": True}, headers=alice)
    assert changed.status_code == 200, changed.text
    assert changed.json()["status"] == "in-progress"
    assert changed.json()["subtasks"][0]["completed"]
    assert client.delete(subroute, headers=alice).json()["subtasks"] == []
    completed = client.post(f"{route}/complete", headers=alice).json()
    assert completed["status"] == "completed"
    assert completed["completed_at"] == client.post(f"{route}/complete", headers=alice).json()["completed_at"]
    assert client.post(f"{route}/reopen", headers=alice).json()["status"] == "pending"
    events = task_database.tasks.find_one({"_id": ObjectId(quick["id"])})["completion_events"]
    assert [event["action"] for event in events] == ["completed", "reopened"]
    alice = login(client, "one@example.com")
    query = {"today": "2026-01-01"}
    summary = client.get("/api/tasks/summary", params=query, headers=alice).json()
    assert (summary["total"], summary["due_today"], summary["pending"], summary["overdue"]) == (2, 1, 2, 0)
    assert client.get("/api/tasks/summary", params={**query, "today": "2026-01-02"}, headers=alice).json()["overdue"] == 1
    first = client.get("/api/tasks", params={**query, "limit": 1, "sort": "due"}, headers=alice).json()
    assert first["items"][0]["id"] == quick["id"] and first["has_more"]
    second = client.get("/api/tasks", params={**query, "limit": 1, "sort": "due", "page": 2}, headers=alice).json()
    assert second["items"][0]["id"] == other["id"]
    query.update(view="today", q="chapters", priority="high", category_id=category["id"])
    assert [item["id"] for item in client.get("/api/tasks", params=query, headers=alice).json()["items"]] == [quick["id"]]
    assert client.delete(f"/api/categories/{category['id']}", headers=alice).status_code == 204
    assert client.get(route, headers=alice).json()["category_id"] is None
    assert client.delete(route, headers=alice).status_code == 204
    assert client.get(route, headers=alice).status_code == 404


def test_session_credit_is_derived_and_history_survives_task_deletion(client, task_database):
    alice = login(client, "one@example.com", register=True)
    bob = login(client, "two@example.com", register=True)
    subject = create(client, "/api/subjects", {"name": "Physics"}, alice)
    another = create(client, "/api/subjects", {"name": "History"}, alice)
    task = create(client, "/api/tasks", {"title": "Mechanics", "subject_id": subject["id"], "estimated_minutes": 1}, alice)
    route = f"/api/tasks/{task['id']}"
    first = "/api/study/sessions/first"
    second = "/api/study/sessions/second"
    data = payload(task_id=task["id"], subject_id=subject["id"], subject_label="bogus client label",
                   active_focus_seconds=62, elapsed_session_seconds=62, ended_at=63000,
                   focus_intervals=[{**payload()["focus_intervals"][0], "ended_at": 63000, "active_seconds": 62}],
                   unverified_focus_seconds=1, unverified_elapsed_seconds=1, daily_active_seconds={"2026-01-01": 61})
    assert client.put(first, json=data, headers=bob).status_code == 409
    assert client.put(first, json={**data, "subject_id": another["id"]}, headers=alice).status_code == 409
    for _ in range(2):
        response = client.put(first, json=data, headers=alice)
        assert response.status_code == 200, response.text
        assert response.json()["subject_label"] == "Physics"
    assert client.put(second, json={**data, "status": "cancelled"}, headers=alice).status_code == 200
    task = client.get(route, headers=alice).json()
    assert task["recorded_focus_seconds"] == 122 and task["linked_session_count"] == 2
    assert task["status"] == "pending"
    assert client.delete(second, headers=alice).status_code == 204
    assert client.get(route, headers=alice).json()["recorded_focus_seconds"] == 61
    assert client.delete(route, headers=alice).status_code == 204
    assert client.put(first, json=data, headers=alice).status_code == 200
    blocked = client.put("/api/study/sessions/new", json=data, headers=alice)
    assert blocked.status_code == 409 and blocked.json()["detail"]["code"] == "study_link_unavailable"
    history = client.get("/api/study/sessions", params={"task_id": task["id"], "subject": "physics"}, headers=alice).json()["items"]
    assert len(history) == 1 and history[0]["task_title"] == "Mechanics" and history[0]["subject_label"] == "Physics"

