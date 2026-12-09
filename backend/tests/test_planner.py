from datetime import date, datetime, timezone
from uuid import uuid4

import pytest

from app.routers import planner, tasks
from app.services import planner_service
from test_study import payload
from test_tasks import task_database, login, create


def ms(value):
    return int(datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() * 1000)


def spec(day="2026-12-07", **kwargs):
    return {"title": "Physics review", "date": day, "timezone": "UTC", "target_minutes": 30, **kwargs}


@pytest.fixture
def plan_env(client, task_database, monkeypatch):
    clock = [ms("2026-12-07T08:00:00Z")]
    monkeypatch.setattr(planner, "utc_ms", lambda: clock[0])
    monkeypatch.setattr(tasks, "utcnow", lambda: datetime.fromtimestamp(clock[0] / 1000, timezone.utc))
    for module in (planner, planner_service):
        monkeypatch.setattr(module, "get_collection", task_database.__getitem__)
    return clock, login(client, "planner@example.com", register=True), login(client, "other@example.com", register=True)


def create_plan(client, account, data, key=None):
    key = key or uuid4().hex[:24]
    response = client.post("/api/planner/plans", json=data, headers={**account, "Idempotency-Key": key})
    assert response.status_code == 201, response.text
    return response.json()


def calendar(client, account, first="2026-12-07", before="2026-12-08", **params):
    response = client.get("/api/planner/occurrences", params={"first": first, "before": before, **params}, headers=account)
    assert response.status_code == 200, response.text
    return response.json()


def item_url(item):
    return f"/api/planner/occurrences/{item['id']}"


def timed_session(item, *, duration=600, unverified=0, task_id=None, subject_id=None, started=None):
    start = started if started is not None else item["eligible_from_ms"] + 8 * 3_600_000
    end = start + duration * 1000
    return payload(created_at=start, started_at=start, ended_at=end, active_focus_seconds=duration,
                   elapsed_session_seconds=duration, unverified_focus_seconds=unverified, unverified_elapsed_seconds=unverified,
                   daily_active_seconds={item["date"]: duration - unverified},
                   focus_intervals=[{"interval_id": "interval", "started_at": start, "ended_at": end,
                                     "active_seconds": duration, "status": "stopped"}],
                   task_id=task_id, subject_id=subject_id, study_plan_occurrence_id=item["id"], study_plan_revision=item["link_revision"])


def test_dst_and_flexible_day_windows():
    flexible = spec(timezone="America/New_York", kind="flexible")
    spring = planner_service.window_for(flexible, date(2026, 3, 8))
    autumn = planner_service.window_for(flexible, date(2026, 11, 1))
    assert spring["end_ms"] - spring["start_ms"] == 23 * 3_600_000
    assert autumn["end_ms"] - autumn["start_ms"] == 25 * 3_600_000
    scheduled = {**flexible, "kind": "scheduled", "start_time": "02:30", "end_time": "04:00"}
    window = planner_service.window_for(scheduled, date(2026, 3, 8))
    assert window["dst_adjusted"] and window["start_ms"] == ms("2026-03-08T07:30:00Z")
    early = {**scheduled, "start_time": "01:30"}
    assert planner_service.window_for(early, date(2026, 11, 1))["start_ms"] == ms("2026-11-01T05:30:00Z")
    overnight = {**scheduled, "start_time": "23:00", "end_time": "01:00"}
    window = planner_service.window_for(overnight, date(2026, 12, 7))
    assert window["end_ms"] - window["start_ms"] == 2 * 3_600_000


def test_series_edits_keep_original_occurrences_and_flag_overlaps(client, plan_env):
    clock, alice, bob = plan_env
    key = uuid4().hex[:24]
    request = spec(kind="scheduled", start_time="09:00", end_time="10:00", recurrence="weekly", weekdays=[0, 2])
    original = create_plan(client, alice, request, key)
    assert create_plan(client, alice, request, key)["id"] == original["id"]
    create_plan(client, alice, spec(title="Overlapping review", kind="scheduled", start_time="09:30", end_time="10:30"))
    create(client, "/api/tasks", {"title": "Submit assignment", "due_date": "2026-12-07"}, alice)
    listed = calendar(client, alice, before="2026-12-17")
    weekly = [item for item in listed["items"] if item["plan_id"] == original["id"]]
    assert [item["date"] for item in weekly] == ["2026-12-07", "2026-12-09", "2026-12-14", "2026-12-16"]
    assert sum(item["overlap"] for item in listed["items"]) == 2
    assert listed["deadlines"][0]["title"] == "Submit assignment"
    assert calendar(client, bob)["items"] == []
    assert client.get(item_url(weekly[0]), headers=bob).status_code == 404
    series_url = f"/api/planner/plans/{original['id']}"
    edited = client.patch(series_url, headers=alice, json={
        **request, "date": "2026-12-08", "title": "Updated weekly plan", "weekdays": [1], "expected_revision": 0,
    })
    assert edited.status_code == 200, edited.text
    assert client.get(item_url(weekly[0]), headers=alice).json()["title"] == "Physics review"
    assert client.get(item_url(weekly[-1]), headers=alice).json()["status"] == "cancelled"
    after = calendar(client, alice, before="2026-12-17")["items"]
    assert any(item["date"] == "2026-12-15" and item["title"] == "Updated weekly plan" for item in after)
    assert calendar(client, alice, limit=1)["has_more"]
    response = client.post(series_url + "/cancel", headers=alice, json={"expected_revision": 1})
    assert response.status_code == 200
    assert client.get(item_url(weekly[0]), headers=alice).json()["status"] != "cancelled"
    assert not any(item["status"] == "scheduled" and item["plan_id"] == original["id"]
                   for item in calendar(client, alice, "2026-12-08", "2026-12-17")["items"])


def test_completion_history_attribution_and_carry_forward(client, plan_env):
    clock, alice, bob = plan_env
    subject = create(client, "/api/subjects", {"name": "Physics"}, alice)
    task = create(client, "/api/tasks", {"title": "Vectors", "subject_id": subject["id"]}, alice)
    other = create(client, "/api/tasks", {"title": "Momentum", "subject_id": subject["id"]}, alice)
    foreign = create(client, "/api/tasks", {"title": "Another account"}, bob)
    for invalid in (spec(completion_method="tasks"), spec(task_ids=[foreign["id"]]), spec(required_task_ids=[task["id"]])):
        response = client.post("/api/planner/plans", json=invalid, headers={**alice, "Idempotency-Key": uuid4().hex[:24]})
        assert response.status_code == 422
    for method in ("duration", "tasks", "both", "manual"):
        create_plan(client, alice, spec(title=method, target_minutes=10, completion_method=method, subject_id=subject["id"],
                                       task_ids=[task["id"], other["id"]], required_task_ids=[task["id"], other["id"]]))
    by_title = {item["title"]: item for item in calendar(client, alice)["items"]}
    duration, task_plan, both, manual = (by_title[key] for key in ("duration", "tasks", "both", "manual"))
    linked = timed_session(both, task_id=task["id"], subject_id=subject["id"])
    duration_data = timed_session(duration, duration=660, unverified=60, subject_id=subject["id"])
    assert client.put("/api/study/sessions/linked", headers=bob, json=linked).status_code == 409
    assert client.put("/api/study/sessions/wrong-task", headers=alice, json={**linked, "task_id": foreign["id"]}).status_code == 409
    assert client.put("/api/study/sessions/wrong-subject", headers=alice, json={**linked, "subject_id": None}).status_code == 409
    for _ in range(2):
        response = client.put("/api/study/sessions/linked", headers=alice, json=linked)
        assert response.status_code == 200, response.text
        assert response.json()["plan_title"] == "both"
    assert client.put("/api/study/sessions/duration", headers=alice, json=duration_data).status_code == 200
    assert client.get(item_url(duration), headers=alice).json()["status"] == "completed"
    assert client.get(item_url(both), headers=alice).json()["status"] == "in-progress"
    assert client.get(f"/api/tasks/{task['id']}", headers=alice).json()["status"] == "pending"
    assert client.post(item_url(manual) + "/complete", json={"expected_revision": manual["revision"]}, headers=alice).json()["status"] == "completed"
    assert client.post(item_url(manual) + "/reopen", json={"expected_revision": manual["revision"] + 1}, headers=alice).json()["status"] == "scheduled"
    clock[0] += 1200_000
    for goal_day, goal in (("2026-12-06", 45), ("2026-12-08", 60)):
        assert client.patch("/api/study/settings", params={"goal_day": goal_day}, headers=alice, json={"dailyGoalMinutes": goal}).status_code == 200
    for linked_task in (task, other):
        assert client.post(f"/api/tasks/{linked_task['id']}/complete", headers=alice).status_code == 200
    totals = client.get("/api/planner/summary", params={"day": "2026-12-07"}, headers=alice).json()
    assert totals["required_tasks"] == 2 and totals["completed_tasks"] == 2
    assert totals["recorded_seconds"] == 1200 and totals["daily_focus_seconds"] == 1200
    assert totals["completed"] == 3 and totals["scheduled"] == 4 and totals["daily_goal_minutes"] == 45
    create_plan(client, alice, spec(title="Untouched manual", completion_method="manual"))
    clock[0] = ms("2026-12-08T08:00:00Z")
    assert client.post(f"/api/tasks/{task['id']}/reopen", headers=alice).status_code == 200
    assert client.get(item_url(task_plan), headers=alice).json()["status"] == "completed"
    assert client.delete("/api/study/sessions/linked", headers=alice).status_code == 204
    assert client.get(item_url(both), headers=alice).json()["status"] == "partial"
    replacement = {"date": "2026-12-08", "expected_revision": both["revision"]}
    for _ in range(2):
        response = client.post(item_url(both) + "/carry-forward", headers=alice, json=replacement)
        assert response.status_code == 200, response.text
        assert response.json()["recorded_seconds"] == 0 and response.json()["target_seconds"] == 600
    assert len(calendar(client, alice, "2026-12-08", "2026-12-09")["items"]) == 1
    assert client.put("/api/study/sessions/late", headers=alice, json=linked).status_code == 200
    assert client.get(item_url(both), headers=alice).json()["status"] == "completed"
    assert client.get(item_url(response.json()), headers=alice).json()["recorded_seconds"] == 0
    assert client.get(item_url(manual), headers=alice).json()["status"] == "partial"
    assert any(item["title"] == "Untouched manual" for item in calendar(client, alice, status="missed")["items"])


def test_future_reschedule_archive_and_reminder_deduplication(client, plan_env):
    clock, alice, _ = plan_env
    task = create(client, "/api/tasks", {"title": "Archive me"}, alice)
    create_plan(client, alice, spec(kind="scheduled", start_time="08:10", end_time="09:00",
                                   completion_method="tasks", task_ids=[task["id"]], required_task_ids=[task["id"]]))
    item = calendar(client, alice)["items"][0]
    url = item_url(item)
    assert client.post(url + "/claim-reminder", headers=alice).json()["claimed"] is False
    assert client.patch("/api/study/settings", headers=alice, json={"notifications": {"planReminders": True}}).status_code == 200
    assert client.post(url + "/claim-reminder", headers=alice).json()["claimed"] is True
    assert client.post(url + "/claim-reminder", headers=alice).json()["claimed"] is False
    assert client.delete(f"/api/tasks/{task['id']}", headers=alice).status_code == 204
    archived = client.get(url, headers=alice).json()
    assert archived["status"] == "scheduled" and archived["tasks"][0]["archived"]
    moved = client.post(url + "/reschedule", headers=alice, json={
        "date": "2026-12-08", "start_time": "09:30", "end_time": "10:00", "expected_revision": item["revision"],
    })
    assert moved.status_code == 200, moved.text
    assert moved.json()["replacement_of"] == item["id"]
    assert client.get(url, headers=alice).json()["status"] == "cancelled"
    assert client.post(url + "/claim-reminder", headers=alice).json()["claimed"] is False


def test_occurrence_edit_validates_revision_and_preserves_a_started_session_after_cancellation(client, plan_env):
    clock, alice, bob = plan_env
    initial = spec(title="Read a chapter", recurrence="daily")
    create_plan(client, alice, initial)
    item = calendar(client, alice)["items"][0]
    url = item_url(item)
    changed = {**initial, "title": "Read two chapters", "target_minutes": 40, "expected_revision": item["revision"]}
    assert client.patch(url, json=changed, headers=bob).status_code == 404
    response = client.patch(url, json=changed, headers=alice)
    assert response.status_code == 200, response.text
    edited = response.json()
    assert edited["link_revision"] == item["link_revision"] + 1
    assert client.patch(url, json=changed, headers=alice).status_code == 409
    old = timed_session(item)
    assert client.put("/api/study/sessions/old-link", headers=alice, json=old).status_code == 409
    clock[0] += 15 * 60 * 1000
    response = client.post(url + "/cancel", headers=alice, json={"expected_revision": edited["revision"]})
    assert response.status_code == 200 and response.json()["status"] == "cancelled"
    assert client.put("/api/study/sessions/valid-late", headers=alice, json=timed_session(edited)).status_code == 200
    assert client.get(url, headers=alice).json()["recorded_seconds"] == 600
    too_late = timed_session(edited, started=clock[0])
    assert client.put("/api/study/sessions/after-cancel", headers=alice, json=too_late).status_code == 409
