from datetime import date, datetime, timezone
from uuid import uuid4
from zoneinfo import ZoneInfo

import pytest
from pydantic import ValidationError

from app.routers import planner, tasks
from app.services import analytics_service, planner_service
from app.study_models import SessionData
from test_planner import calendar, create_plan, ms, spec, timed_session
from test_study import payload
from test_tasks import create, login, task_database


def span(kind, start, end, seconds):
    return {"kind": kind, "start_ms": ms(start), "end_ms": ms(end), "seconds": seconds}


def test_spans_validate_totals_bounds_order_and_overlap():
    focus = {"kind": "focus", "start_ms": 1000, "end_ms": 3000, "seconds": 2}
    data = payload(timer_spans={"version": 1, "spans": [focus], "unplaced_focus_seconds": 0, "unplaced_break_seconds": 0})
    assert SessionData.model_validate(data).timer_spans.version == 1
    for invalid in ([focus, focus], [{**focus, "start_ms": 999}], [{**focus, "end_ms": 3001}],
                    [{**focus, "seconds": 1}], [{**focus, "start_ms": 3000, "end_ms": 1000}]):
        with pytest.raises(ValidationError):
            SessionData.model_validate({**data, "timer_spans": {**data["timer_spans"], "spans": invalid}})


def test_span_reporting_splits_midnight_and_dst_and_keeps_legacy_dates_separate():
    zone = ZoneInfo("America/New_York")
    newer = {
        "started_at": ms("2026-03-08T04:30:00Z"), "ended_at": ms("2026-03-08T07:30:00Z"),
        "active_focus_seconds": 7200, "break_seconds": 3600, "unverified_focus_seconds": 0, "unverified_elapsed_seconds": 0,
        "timer_spans": {"version": 1, "unplaced_focus_seconds": 0, "unplaced_break_seconds": 0, "spans": [
            span("focus", "2026-03-08T04:30:00Z", "2026-03-08T06:30:00Z", 7200),
            span("break", "2026-03-08T06:30:00Z", "2026-03-08T07:30:00Z", 3600),
        ]},
    }
    legacy = {
        "started_at": ms("2026-03-08T11:00:00Z"), "ended_at": ms("2026-03-08T11:30:00Z"),
        "active_focus_seconds": 900, "break_seconds": 900, "unverified_focus_seconds": 0, "unverified_elapsed_seconds": 0,
        "daily_active_seconds": {"2026-03-08": 900},
    }
    result = analytics_service.timer_report([{"data": newer}, {"data": legacy}], date(2026, 3, 7), date(2026, 3, 9),
                                            zone, (None, None, None), {"dailyGoalMinutes": {"2026-03-07": 25}})
    assert result["verified_seconds"] == pytest.approx(8100)
    assert result["break_seconds"] == pytest.approx(4500)
    assert [row["focus_seconds"] for row in result["days"]] == pytest.approx([1800, 5400])
    assert result["days"][1]["legacy_seconds"] == 900
    assert sum(row["seconds"] for row in result["hourly"]) == pytest.approx(7200)
    assert [row["achieved"] for row in result["daily_goals"]] == [True, None]
    start, end = analytics_service.wall_bounds(date(2026, 3, 8), date(2026, 3, 9), zone)
    assert end - start == 23 * 3600000
    fall = [{"data": {**newer, "started_at": ms("2026-11-01T05:00:00Z"), "ended_at": ms("2026-11-01T07:00:00Z"),
                      "break_seconds": 0, "timer_spans": {**newer["timer_spans"],
                           "spans": [span("focus", "2026-11-01T05:00:00Z", "2026-11-01T07:00:00Z", 7200)]}}}]
    result = analytics_service.timer_report(fall, date(2026, 11, 1), date(2026, 11, 2), zone, (None, None, None), {})
    assert result["hourly"] == [{"weekday": 6, "hour": 1, "seconds": pytest.approx(7200)}]
    assert result["daily_goals"][0]["goal_status"] == "unknown"
    assert analytics_service.previous_range(date(2026, 3, 1), date(2026, 4, 1), "month") == (date(2026, 2, 1), date(2026, 3, 1))


def test_live_analytics_match_linked_records_retries_and_deletion(client, task_database, monkeypatch):
    for module in (analytics_service, planner, planner_service):
        monkeypatch.setattr(module, "get_collection", task_database.__getitem__)
    clock = [ms("2026-12-07T08:00:00Z")]
    for module in (analytics_service, planner):
        monkeypatch.setattr(module, "utc_ms", lambda: clock[0])
    monkeypatch.setattr(tasks, "utcnow", lambda: datetime.fromtimestamp(clock[0] / 1000, timezone.utc))
    alice = login(client, "analytics@example.com", register=True)
    bob = login(client, "another@example.com", register=True)
    subject = create(client, "/api/subjects", {"name": "Physics"}, alice)
    task = create(client, "/api/tasks", {"title": "Vectors", "due_date": "2026-12-07", "subject_id": subject["id"], "estimated_minutes": 1}, alice)
    plan = create_plan(client, alice, spec(subject_id=subject["id"], task_ids=[task["id"]]))
    item = calendar(client, alice)["items"][0]
    doc = timed_session(item, duration=120, task_id=task["id"], subject_id=subject["id"])
    doc["timer_spans"] = {"version": 1, "unplaced_focus_seconds": 0, "unplaced_break_seconds": 0,
                         "spans": [{"kind": "focus", "start_ms": doc["started_at"], "end_ms": doc["ended_at"], "seconds": 120}]}
    route = f"/api/study/sessions/{uuid4().hex}"
    for _ in range(2):
        response = client.put(route, json=doc, headers=alice)
        assert response.status_code == 200, response.text
    clock[0] = ms("2026-12-07T10:00:00Z")
    assert client.post(f"/api/tasks/{task['id']}/complete", headers=alice).status_code == 200
    clock[0] = ms("2026-12-08T08:00:00Z")
    assert client.post(f"/api/tasks/{task['id']}/reopen", headers=alice).status_code == 200
    replacement = client.post(f"/api/planner/occurrences/{item['id']}/carry-forward",
                              headers=alice, json={"date": "2026-12-08", "expected_revision": item["revision"]})
    assert replacement.status_code == 200, replacement.text
    params = {"first": "2026-12-07", "before": "2026-12-09", "tz": "UTC", "plan_id": plan["id"]}
    url = "/api/analytics/report"
    response = client.get(url, params=params, headers=alice)
    assert response.status_code == 200, response.text
    report = response.json()
    assert report["study"]["verified_seconds"] == pytest.approx(120)
    assert report["planner"]["recorded_seconds"] == 120 and report["planner"]["carried"] == 1
    assert report["tasks"]["estimates"][0]["recorded_seconds"] == pytest.approx(120)
    assert report["tasks"]["cohort_size"] == 1 and report["tasks"]["cohort_completed"] == 0
    assert report["tasks"]["completed_in_period"] == 1
    assert report["comparison"]["verified_seconds"] == {"absolute": 120, "percent": None}
    assert client.get(url, params=params, headers=bob).json()["study"]["verified_seconds"] == 0
    assert client.get(url, params={**params, "tz": "No/Zone"}, headers=alice).status_code == 422
    assert client.delete(route, headers=alice).status_code == 204
    after = client.get(url, params=params, headers=alice).json()
    assert after["study"]["verified_seconds"] == 0 and after["planner"]["recorded_seconds"] == 0
    assert client.put(route, json=doc, headers=alice).status_code == 410
