from copy import deepcopy
import re
from types import SimpleNamespace

from bson import ObjectId
from pymongo.errors import AutoReconnect, DuplicateKeyError
import pytest

from app import database
from app.routers import study
from app.services import jwt_dependency
from app.services.auth_service import create_access_token


def get_value(record, dotted):
    result = record
    for key in dotted.split("."):
        if not isinstance(result, dict):
            return None
        result = result.get(key)
    return result


def matches(record, query):
    for field, expected in query.items():
        if field == "$or":
            if not any(matches(record, clause) for clause in expected):
                return False
            continue
        actual = get_value(record, field)
        if isinstance(expected, dict):
            if "$exists" in expected and (actual is not None) != expected["$exists"]:
                return False
            if "$regex" in expected and not re.search(expected["$regex"], actual or "", re.I):
                return False
            if "$gte" in expected and (actual is None or actual < expected["$gte"]):
                return False
            if "$lt" in expected and (actual is None or actual >= expected["$lt"]):
                return False
        elif actual != expected:
            return False
    return True


class Cursor:
    def __init__(self, records):
        self.records = records

    def sort(self, fields):
        for field, order in reversed(fields):
            self.records.sort(key=lambda item: get_value(item, field), reverse=order < 0)
        return self

    def skip(self, count):
        self.records = self.records[count:]
        return self

    def limit(self, count):
        self.records = self.records[:count]
        return self.records


class Collection:
    def __init__(self):
        self.records = []
        self.fail_after_write = False
        self.duplicate_after_write = False

    def find_one(self, query, *_):
        return next((deepcopy(row) for row in self.records if matches(row, query)), None)

    def find(self, query, *_):
        return Cursor([deepcopy(row) for row in self.records if matches(row, query)])

    def update_one(self, query, update, upsert=False):
        record = next((row for row in self.records if matches(row, query)), None)
        if record is None and upsert:
            record = {**query, **deepcopy(update.get("$setOnInsert", {}))}
            self.records.append(record)
        if record is None:
            return None
        for key, value in update.get("$set", {}).items():
            fields = key.split(".")
            target = record
            for field in fields[:-1]:
                target = target.setdefault(field, {})
            target[fields[-1]] = deepcopy(value)
        for key in update.get("$unset", {}):
            record.pop(key, None)
        return deepcopy(record)

    def find_one_and_update(self, query, update, upsert, return_document):
        assert return_document
        result = self.update_one(query, update, upsert)
        if self.fail_after_write:
            self.fail_after_write = False
            raise AutoReconnect("connection lost after upsert")
        if self.duplicate_after_write:
            self.duplicate_after_write = False
            raise DuplicateKeyError("another writer won")
        return result

    def delete_many(self, query):
        self.records = [row for row in self.records if not matches(row, query)]


@pytest.fixture
def storage(monkeypatch):
    names = ["users", "study_sessions", "study_settings", "study_history_consents", "face_emotions", "study_monitoring_history"]
    collections = {name: Collection() for name in names}
    headers = []
    for email in ("one@example.com", "two@example.com"):
        identifier = ObjectId()
        collections["users"].records.append({"_id": identifier, "email": email})
        token = create_access_token({"sub": str(identifier), "email": email})
        headers.append({"Authorization": f"Bearer {token}"})
    monkeypatch.setattr(study, "get_collection", collections.__getitem__)
    monkeypatch.setattr(database, "get_collection", collections.__getitem__)
    monkeypatch.setattr(jwt_dependency, "get_collection", collections.__getitem__)
    return SimpleNamespace(collections=collections, alice=headers[0], bob=headers[1])


def payload(**changes):
    return {
        "session_title": "Study", "session_mode": "stopwatch", "status": "completed",
        "created_at": 1000, "started_at": 1000, "ended_at": 3000, "active_focus_seconds": 2,
        "break_seconds": 0, "paused_seconds": 0, "unverified_focus_seconds": 0,
        "unverified_elapsed_seconds": 0, "elapsed_session_seconds": 2, "completed_focus_cycles": 0,
        "subject_label": "Math [study]",
        "focus_intervals": [{"interval_id": "focus-1", "started_at": 1000, "ended_at": 3000,
                             "active_seconds": 2, "status": "stopped"}],
        "daily_active_seconds": {"2026-01-01": 2}, **changes,
    }


def test_session_save_retry_is_owner_scoped_and_deletion_cannot_be_undone_by_retry(client, storage):
    url = "/api/study/sessions/session-1"
    collection = storage.collections["study_sessions"]
    collection.fail_after_write = True
    assert client.put(url, json=payload(), headers=storage.alice).status_code == 503
    assert client.put(url, json=payload(), headers=storage.alice).status_code == 200
    assert client.put(url, json=payload(session_title="changed"), headers=storage.alice).status_code == 409
    assert len(collection.records) == 1
    assert client.get("/api/study/sessions", headers=storage.bob).json()["items"] == []
    assert client.delete(url, headers=storage.bob).status_code == 204
    assert len(client.get("/api/study/sessions", headers=storage.alice).json()["items"]) == 1
    collection.duplicate_after_write = True
    assert client.put(url, json=payload(status="cancelled"), headers=storage.bob).status_code == 200
    assert client.delete(url, headers=storage.alice).status_code == 204
    assert client.put(url, json=payload(), headers=storage.alice).status_code == 410
    assert "data" not in collection.records[0]
    assert client.get("/api/study/sessions", headers=storage.bob).json()["items"][0]["status"] == "cancelled"


def test_session_filtering_pagination_and_payload_validation(client, storage):
    for index, status in enumerate(("completed", "ended-early", "cancelled")):
        response = client.put(f"/api/study/sessions/session-{index}", json=payload(status=status), headers=storage.alice)
        assert response.status_code == 200, response.text
    listing = "/api/study/sessions"
    first = client.get(listing, params={"limit": 1, "subject": "[study]", "from_ms": 1000, "before_ms": 2000}, headers=storage.alice).json()
    second = client.get(listing, params={"limit": 1, "page": 2}, headers=storage.alice).json()
    assert first["has_more"] and first["items"][0]["session_id"] != second["items"][0]["session_id"]
    assert len(client.get(listing, params={"status": "ended-early"}, headers=storage.alice).json()["items"]) == 1
    for value in (payload(landmarks=[]), payload(owner_id="other"), payload(active_focus_seconds=1), payload(daily_active_seconds={"bad": 1})):
        assert client.put(f"{listing}/invalid", json=value, headers=storage.alice).status_code == 422


def test_settings_consent_and_legacy_deletion_are_separately_scoped(client, storage):
    url = "/api/study/settings"
    patch = {"dailyGoalMinutes": 30, "weeklyGoalMinutes": 180, "theme": "dark", "notifications": {"hydration": False}}
    assert client.patch(url, json=patch, headers=storage.alice).json() == patch
    assert client.patch(url, json={"notifications": {"breakReminders": False}}, headers=storage.alice).json()["notifications"] == {
        "hydration": False, "breakReminders": False,
    }
    assert client.get(url, headers=storage.bob).json() == {}
    assert client.patch(url, json={"notifications": {"hydrationIntervalMinutes": 0}}, headers=storage.alice).status_code == 422
    assert client.get("/api/study/history-consents", headers=storage.alice).json() == {"monitoring": False, "wellbeing": False}
    assert client.put("/api/study/history-consents/monitoring", json={"granted": True}, headers=storage.alice).json() == {
        "monitoring": True, "wellbeing": False,
    }
    legacy = storage.collections["face_emotions"]
    legacy.records = [{"user_id": "one@example.com"}, {"user_id": "two@example.com"}]
    assert client.delete("/api/study/sensitive-history/monitoring", headers=storage.alice).status_code == 204
    assert legacy.records == [{"user_id": "two@example.com"}]
    assert client.get("/api/study/history-consents", headers=storage.alice).json()["monitoring"] is False


def test_legacy_and_unknown_account_tokens_cannot_access_persistence(client, storage):
    for subject in ("one@example.com", str(ObjectId())):
        token = create_access_token({"sub": subject})
        assert client.get("/api/study/settings", headers={"Authorization": f"Bearer {token}"}).status_code == 401


def test_summary_scopes_aggregation_by_owner_and_calendar_day(client, storage, monkeypatch):
    def aggregate(pipeline):
        assert pipeline[0]["$match"]["owner_id"] == storage.collections["users"].records[0]["_id"]
        group = pipeline[1]["$group"]
        assert group["today_seconds"] == {"$sum": "$data.daily_active_seconds.2026-01-01"}
        assert len(group["week_seconds"]["$sum"]["$add"]) == 4
        return [{"today_seconds": 5, "week_seconds": 9, "completed": 1, "cycles": 2}]

    monkeypatch.setattr(storage.collections["study_sessions"], "aggregate", aggregate, raising=False)
    response = client.get("/api/study/summary", params={"today": "2026-01-01"}, headers=storage.alice)
    assert response.status_code == 200
    assert response.json()["week_seconds"] == 9


def test_real_mongo_indexes_and_round_trip(client, monkeypatch):
    """Optional integration against a disposable database on local MongoDB."""
    import os
    from uuid import uuid4
    from pymongo import MongoClient
    from app.database import ensure_study_indexes

    if os.environ.get("FOCUSMIND_TEST_REAL_MONGO") != "1":
        pytest.skip("Enable live local MongoDB test with FOCUSMIND_TEST_REAL_MONGO=1")
    mongo = MongoClient("mongodb://127.0.0.1:27017", serverSelectionTimeoutMS=2000)
    mongo.admin.command("ping")
    name = f"focusmind_phase7_test_{uuid4().hex}"
    from app import database as database_module
    database = mongo[name]
    try:
        ensure_study_indexes(database)
        monkeypatch.setattr(database_module, "get_collection", database.__getitem__)
        assert database.study_sessions.index_information()["study_owner_session"]["unique"]
        monkeypatch.setattr(study, "get_collection", database.__getitem__)
        monkeypatch.setattr(jwt_dependency, "get_collection", database.__getitem__)
        owner = database.users.insert_one({"email": "phase7@example.com"}).inserted_id
        token = create_access_token({"sub": str(owner), "email": "phase7@example.com"})
        headers = {"Authorization": f"Bearer {token}"}
        route = "/api/study/sessions/integration"
        for _ in range(2):
            response = client.put(route, json=payload(), headers=headers)
            assert response.status_code == 200, response.text
        response = client.get("/api/study/summary", params={"today": "2026-01-01"}, headers=headers)
        assert response.json() == {"today_seconds": 2.0, "week_seconds": 2.0, "completed": 1, "cycles": 0}
        assert client.patch("/api/study/settings", json={"dailyGoalMinutes": 30}, headers=headers).json() == {"dailyGoalMinutes": 30}
        assert database.study_sessions.count_documents({"owner_id": owner}) == 1
        assert client.delete(route, headers=headers).status_code == 204
        assert client.get("/api/study/sessions", headers=headers).json()["items"] == []
        assert client.put(route, json=payload(), headers=headers).status_code == 410
    finally:
        mongo.drop_database(name)
        mongo.close()
