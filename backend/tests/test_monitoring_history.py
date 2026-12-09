from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import os
from threading import Barrier
from uuid import uuid4
from zoneinfo import ZoneInfo

from pymongo import MongoClient
from pydantic import ValidationError
import pytest

from app import database
from app.monitoring_models import MonitoringHistory
from app.routers import auth, monitoring, study
from app.services import jwt_dependency, monitoring_history
from test_study import payload
from test_tasks import login


@pytest.fixture(params=["standalone", "replica"])
def deployment(request, monkeypatch):
    replica = request.param == "replica"
    if os.environ.get("FOCUSMIND_TEST_REAL_MONGO") != "1":
        pytest.skip("Set FOCUSMIND_TEST_REAL_MONGO=1")
    if replica and os.environ.get("FOCUSMIND_TEST_REPLICA") != "1":
        pytest.skip("Set FOCUSMIND_TEST_REPLICA=1")
    url = "mongodb://127.0.0.1:27018/?replicaSet=focusmindPhase102" if replica else "mongodb://127.0.0.1:27017"
    with MongoClient(url, serverSelectionTimeoutMS=2500) as mongo:
        name = f"focusmind_phase102_test_{uuid4().hex}"
        db = mongo[name]
        try:
            database.ensure_study_indexes(db)
            capable = database.verify_monitoring_transactions(mongo, db)
            assert capable == replica
            monkeypatch.setattr(database, "db", db)
            monkeypatch.setattr(database, "monitoring_transactions", capable)
            for module in (auth, study, jwt_dependency, monitoring):
                monkeypatch.setattr(module, "get_collection", db.__getitem__)
            yield db, replica
        finally:
            mongo.drop_database(name)


def measurement(generation, start, event=True):
    return {"generation": generation, "version": 1, "eye_model": "mediapipe-face-landmarker-v1",
            "expression_model": "face-api-expression-worker-v1",
            "buckets": [{"minute_ms": start // 60000 * 60000, "eligible_ms": 8000, "camera_ms": 6500,
                         "face_ms": 6500, "eyes_ms": 6000, "expression_ms": 1000,
                         "camera_samples": 30, "eye_samples": 29, "expressions": {"neutral": 2}}],
            "events": [{"kind": "closure", "start_ms": start, "end_ms": start + 5500,
                        "reason": "reopened", "alarm_at_ms": start + 5000}] if event else []}


def save_study(client, auth_headers, start, count=0):
    end = start + 9000
    day = datetime.fromtimestamp(start / 1000, timezone.utc).date().isoformat()
    data = payload(created_at=start, started_at=start, ended_at=end, active_focus_seconds=9,
                   elapsed_session_seconds=9, daily_active_seconds={day: 9},
                   focus_intervals=[{"interval_id": "focus", "started_at": start, "ended_at": end,
                                     "active_seconds": 9, "status": "stopped"}],
                   timer_spans={"version": 1, "spans": [{"kind": "focus", "start_ms": start, "end_ms": end, "seconds": 9}],
                                "unplaced_focus_seconds": 0, "unplaced_break_seconds": 0})
    key = f"monitor-session-{count}"
    response = client.put(f"/api/study/sessions/{key}", headers=auth_headers, json=data)
    assert response.status_code == 200, response.text
    return key


def test_monitoring_privacy_and_transaction_races(client, deployment, monkeypatch):
    db, replica = deployment
    alice = login(client, "monitor-alice@example.com", register=True)
    bob = login(client, "monitor-bob@example.com", register=True)
    now = datetime.now(timezone.utc).replace(second=40, microsecond=0)
    minute = int(now.timestamp() // 60 * 60000)
    monkeypatch.setattr(monitoring_history, "utcnow", lambda: now)
    consent = "/api/monitoring/consent"
    history = "/api/monitoring/history"
    start = minute + 43000
    def put(path, data, auth=alice):
        return client.put(path, headers=auth, json=data)
    assert client.get(consent, headers=alice).json()["enabled"] is False
    key = save_study(client, alice, start)
    assert client.get(f"/api/monitoring/sessions/{key}", headers=bob).status_code == 404
    assert client.get(f"/api/monitoring/sessions/{key}", headers=alice).json()["monitoring"] is None
    assert put(f"{history}/{key}", measurement(1, start)).status_code == (409 if replica else 503)
    retention = {"enabled": True, "retention_days": 7}
    grant = put(consent, retention)
    if not replica:
        assert grant.status_code == 503
        assert client.delete(f"/api/study/sessions/{key}", headers=alice).status_code == 204
        return
    assert grant.status_code == 200, grant.text
    generation = grant.json()["generation"]
    invalid = measurement(generation, start)
    invalid["buckets"][0]["eyes_ms"] = 6501
    assert put(f"{history}/{key}", invalid).status_code == 422
    assert put(f"{history}/{key}", measurement(generation, minute + 39000)).status_code == 422
    # Move the clock past the saved session before permitting records.
    monkeypatch.setattr(monitoring_history, "utcnow", lambda: now + timedelta(seconds=20))
    value = measurement(generation, start)
    for _ in range(2):
        response = put(f"{history}/{key}", value)
        assert response.status_code == 204, response.text
    assert db.study_monitoring_history.count_documents({}) == 1
    detail = client.get(f"/api/monitoring/sessions/{key}", headers=alice)
    assert detail.headers["Cache-Control"] == "no-store"
    assert detail.json()["monitoring"]["events"] == value["events"]
    date = now.date()
    response = client.get("/api/monitoring/report", params={"first": date.isoformat(), "before": (date + timedelta(days=1)).isoformat()}, headers=alice)
    assert response.status_code == 200, response.text
    assert response.json()["totals"]["events_per_hour"] == 600
    assert db.study_monitoring_history.index_information()["monitoring_expiry"]["expireAfterSeconds"] == 0
    monkeypatch.setattr(monitoring_history, "utcnow", lambda: now + timedelta(days=8))
    assert client.get(f"/api/monitoring/sessions/{key}", headers=alice).json()["monitoring"] is None
    assert put(f"{history}/{key}", value).status_code == 410
    monkeypatch.setattr(monitoring_history, "utcnow", lambda: now + timedelta(seconds=20))

    def race(upload_key, action):
        gate = Barrier(2)
        def delayed(fn):
            gate.wait(timeout=5)
            return fn()
        with ThreadPoolExecutor(max_workers=2) as pool:
            attempted = pool.submit(delayed, lambda: put(f"{history}/{upload_key}", value))
            privacy = pool.submit(delayed, action)
            return attempted.result().status_code, privacy.result().status_code

    second = save_study(client, alice, start, 1)
    statuses = race(second, lambda: put(consent, {"enabled": False}))
    assert statuses[0] in (204, 409) and statuses[1] == 200
    assert put(f"{history}/{second}", value).status_code == 409
    assert client.get(f"/api/monitoring/sessions/{key}", headers=alice).json()["monitoring"] is not None
    # Refresh from the original clock so the synthetic study follows the renewed grant.
    monkeypatch.setattr(monitoring_history, "utcnow", lambda: now)
    generation = put(consent, retention).json()["generation"]
    monkeypatch.setattr(monitoring_history, "utcnow", lambda: now + timedelta(seconds=20))
    value = measurement(generation, start, event=False)
    third = save_study(client, alice, start, 2)
    statuses = race(third, lambda: client.delete(history, headers=alice))
    assert statuses[0] in (204, 409) and statuses[1] == 200
    assert db.study_monitoring_history.count_documents({}) == 0
    assert put(f"{history}/{third}", value).status_code == 409
    monkeypatch.setattr(monitoring_history, "utcnow", lambda: now)
    generation = put(consent, retention).json()["generation"]
    bob_generation = put(consent, retention, bob).json()["generation"]
    monkeypatch.setattr(monitoring_history, "utcnow", lambda: now + timedelta(seconds=20))
    value = measurement(generation, start, event=False)
    fourth = save_study(client, alice, start, 3)
    assert put(f"{history}/{fourth}", measurement(bob_generation, start), bob).status_code == 404
    statuses = race(fourth, lambda: client.delete(f"/api/study/sessions/{fourth}", headers=alice))
    assert statuses[0] in (204, 404) and statuses[1] == 204
    assert put(f"{history}/{fourth}", value).status_code == 404
    assert db.study_monitoring_history.count_documents({"session_id": fourth}) == 0


def test_monitoring_availability_and_invalid_duration():
    row = measurement(1, 60000, event=False)
    row["buckets"][0].update(eyes_ms=0, expression_ms=0, expressions={})
    result = monitoring.aggregate([{"session_id": "one", "payload": row}], 60000, 120000, ZoneInfo("UTC"))
    assert result["available"] and result["totals"]["events"] is None
    assert result["totals"]["events_per_hour"] is None and result["expressions"] == {}
    row["buckets"][0]["eyes_ms"] = 6000
    assert monitoring.aggregate([{"session_id": "one", "payload": row}], 60000, 120000, ZoneInfo("UTC"))["totals"]["events"] == 0
    invalid = measurement(1, 60000)
    invalid["events"][0]["alarm_at_ms"] = 61000
    with pytest.raises(ValidationError):
        MonitoringHistory.model_validate(invalid)
