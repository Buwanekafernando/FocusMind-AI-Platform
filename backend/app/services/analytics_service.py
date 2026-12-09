from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from bson import ObjectId
from fastapi import HTTPException

from app.database import get_collection
from app.routers.planner import range_data
from app.services.planner_service import millis, resolve_wall, task_state, utc_ms


def wall_bounds(first, before, zone):
    return resolve_wall(first, "00:00", zone)[0], resolve_wall(before, "00:00", zone)[0]


def previous_range(first, before, period):
    if period == "month" and first.day == 1 and before.day == 1 and (before - first).days in (28, 29, 30, 31):
        return (first - timedelta(days=1)).replace(day=1), first
    return first - (before - first), first


def safe_filter(links, data, subject, task, ids):
    return ((not subject or subject == links.get("subject_id"))
            and (not task or task == links.get("task_id"))
            and (ids is None or links.get("occurrence_id") in ids))


def group_name(links, data, key):
    if key == "subject":
        return links.get("subject_id"), links.get("subject_name") or data.get("subject_label") or "No subject"
    return links.get(f"{key}_id"), links.get("task_title" if key == "task" else "category_name") or f"No {key}"


def group_rows(groups):
    totals = {}
    for (identifier, label), seconds in groups.items():
        key = identifier or label
        before = totals.get(key, {}).get("seconds", 0)
        totals[key] = {"id": identifier, "label": label, "seconds": before + seconds}
    return sorted(totals.values(), key=lambda row: (-row["seconds"], row["label"]))


def goal_at(history, day):
    latest = max((key for key in history if key <= day), default=None)
    if latest is None:
        return None, "unknown"
    target = history[latest]
    return target, "set" if target else "off"


def goal_row(day, seconds, history, available=True):
    target, status = goal_at(history, day)
    return {"date": day, "seconds": seconds, "target_minutes": target, "goal_status": status,
            "achieved": seconds >= target * 60 if target and available else None}


def timer_report(documents, first, before, zone, filters, goals):
    start, end = wall_bounds(first, before, zone)
    days = {(first + timedelta(days=offset)).isoformat(): {"date": (first + timedelta(days=offset)).isoformat(),
            "focus_seconds": 0., "break_seconds": 0., "legacy_seconds": 0.,
            "session_seconds": 0., "session_count": 0, "goal_coverage_partial": False}
            for offset in range((before - first).days)}
    hourly = defaultdict(float)
    groups = {key: defaultdict(float) for key in ("subject", "task", "category")}
    out = {key: 0 for key in ("verified_seconds", "break_seconds", "timed_focus_seconds", "timed_break_seconds",
                              "legacy_focus_seconds", "unplaced_focus_seconds", "unplaced_break_seconds",
                              "unverified_focus_seconds", "unverified_elapsed_seconds", "session_count",
                              "legacy_sessions", "timed_sessions", "sessions_touching_period", "completed_intervals", "long_intervals")}
    total_session = 0.
    interval_durations = []
    uninterrupted = []
    break_count = 0
    for doc in documents:
        data, links = doc["data"], doc.get("verified_links", {})
        if not safe_filter(links, data, *filters):
            continue
        started, ended = data["started_at"], data["ended_at"]
        in_cohort = start <= started < end
        full = start <= started and ended <= end
        if full:
            full = in_cohort
        touches = (started < end and ended > start) or in_cohort
        verified = max(0, data["active_focus_seconds"] - data["unverified_focus_seconds"])
        timer = data.get("timer_spans")
        credited = 0.
        if in_cohort:
            out["session_count"] += 1
            total_session += verified
            out["unverified_focus_seconds"] += data["unverified_focus_seconds"]
            out["unverified_elapsed_seconds"] += data["unverified_elapsed_seconds"]
            day = datetime.fromtimestamp(started / 1000, zone).date().isoformat()
            days[day]["session_seconds"] += verified
            days[day]["session_count"] += 1
        for interval in data.get("focus_intervals", []):
            if interval["status"] == "completed" and start <= interval["ended_at"] < end:
                out["completed_intervals"] += 1
            if start <= interval["ended_at"] < end and interval["active_seconds"] > 0:
                interval_durations.append(interval["active_seconds"])
        if timer:
            if touches:
                out["timed_sessions"] += 1
            previous_break_end = None
            previous_focus_end = None
            focus_run = 0.
            for span in timer["spans"]:
                left, right = max(start, span["start_ms"]), min(end, span["end_ms"])
                if span["kind"] == "break":
                    if left < right and previous_break_end != left:
                        break_count += 1
                    previous_break_end = right if left < right else None
                if left >= right:
                    continue
                rate = span["seconds"] / (span["end_ms"] - span["start_ms"])
                if span["kind"] == "focus":
                    if focus_run and previous_focus_end != left:
                        uninterrupted.append(focus_run)
                        focus_run = 0.
                    focus_run += (right - left) * rate
                    previous_focus_end = right
                elif focus_run:
                    uninterrupted.append(focus_run)
                    focus_run = 0.
                    previous_focus_end = None
                while left < right:
                    local = datetime.fromtimestamp(left / 1000, zone)
                    day = local.date().isoformat()
                    # Split at the next local minute. UTC progression keeps DST folds distinct in elapsed time.
                    next_minute = min(right, left + 60_000 - local.second * 1000 - local.microsecond // 1000)
                    amount = (next_minute - left) * rate
                    if day in days:
                        if span["kind"] == "focus":
                            days[day]["focus_seconds"] += amount
                            hourly[(local.weekday(), local.hour)] += amount
                            out["timed_focus_seconds"] += amount
                            credited += amount
                        else:
                            days[day]["break_seconds"] += amount
                            out["timed_break_seconds"] += amount
                            out["break_seconds"] += amount
                    left = next_minute
            if focus_run:
                uninterrupted.append(focus_run)
            if touches and timer["unplaced_focus_seconds"] > 0:
                for day in days.values():
                    day_start, day_end = wall_bounds(date.fromisoformat(day["date"]), date.fromisoformat(day["date"]) + timedelta(days=1), zone)
                    if started < day_end and ended > day_start:
                        day["goal_coverage_partial"] = True
                if full:
                    credited += timer["unplaced_focus_seconds"]
            if touches:
                out["unplaced_focus_seconds"] += timer["unplaced_focus_seconds"]
                out["unplaced_break_seconds"] += timer["unplaced_break_seconds"]
            if full:
                out["break_seconds"] += timer["unplaced_break_seconds"]
        else:
            for day, seconds in data.get("daily_active_seconds", {}).items():
                if day in days:
                    days[day]["legacy_seconds"] += seconds
                    credited += seconds
            out["legacy_focus_seconds"] += credited
            if touches or credited:
                out["legacy_sessions"] += 1
            if full:
                out["break_seconds"] += data["break_seconds"]
            if touches:
                out["unplaced_break_seconds"] += data["break_seconds"]
        if touches or credited:
            out["sessions_touching_period"] += 1
        out["verified_seconds"] += credited
        if credited:
            for key in groups:
                groups[key][group_name(links, data, key)] += credited

    history = goals.get("dailyGoalMinutes", {})
    daily = []
    for day, item in days.items():
        total = item["focus_seconds"] + item["legacy_seconds"]
        item["verified_seconds"] = total
        item["average_session_seconds"] = item["session_seconds"] / item["session_count"] if item["session_count"] else None
        # A day containing legacy civil-date totals is not a verified zone-specific goal result.
        daily.append(goal_row(day, total, history, not item["goal_coverage_partial"] and item["legacy_seconds"] == 0))
    weekly = []
    for index, day in enumerate(days):
        dateval = date.fromisoformat(day)
        if dateval.weekday() or dateval + timedelta(days=7) > before:
            continue
        week = list(days.values())[index:index + 7]
        weekly.append(goal_row(day, sum(item["verified_seconds"] for item in week), goals.get("weeklyGoalMinutes", {}),
                               not any(item["goal_coverage_partial"] or item["legacy_seconds"] for item in week)))
    out["long_intervals"] = sum(seconds >= 3600 for seconds in uninterrupted)
    out.update(active_days=sum(item["verified_seconds"] > 0 for item in days.values()),
               average_session_seconds=total_session / out["session_count"] if out["session_count"] else None,
               average_interval_seconds=sum(interval_durations) / len(interval_durations) if interval_durations else None,
               interval_sample_count=len(interval_durations), timed_break_count=break_count,
               uninterrupted_sample_count=len(uninterrupted),
               average_uninterrupted_seconds=sum(uninterrupted) / len(uninterrupted) if uninterrupted else None)
    for unit in ("weekly", "monthly"):
        items = defaultdict(float)
        for day, item in days.items():
            dayval = date.fromisoformat(day)
            bucket = (dayval - timedelta(days=dayval.weekday())).isoformat() if unit == "weekly" else day[:7] + "-01"
            items[bucket] += item["verified_seconds"]
        out[f"{unit}_trend"] = [{"date": key, "seconds": seconds} for key, seconds in items.items()]
    out.update(days=list(days.values()), daily_goals=daily, weekly_goals=weekly,
               hourly=[{"weekday": day, "hour": hour, "seconds": seconds} for (day, hour), seconds in sorted(hourly.items())],
               **{f"by_{key}": group_rows(value) for key, value in groups.items()})
    return out


def task_report(tasks, timer, first, before, zone, subject, task_id, plan_task_ids):
    start, end = wall_bounds(first, before, zone)
    last_day = before.isoformat()
    completion = defaultdict(int)
    actual = defaultdict(float)
    for row in timer["by_task"]:
        actual[row["id"]] += row["seconds"]
    counts = {"completed": 0, "pending": 0, "overdue": 0, "cohort_size": 0, "cohort_completed": 0, "completed_in_period": 0}
    estimates = []
    for task in tasks:
        key = str(task["_id"])
        if (subject and task.get("subject_id") != subject) or (task_id and key != task_id) or (plan_task_ids is not None and key not in plan_task_ids):
            continue
        transitions = [entry for entry in task.get("completion_events", []) if entry["action"] == "completed" and start <= millis(entry["at"]) < end]
        counts["completed_in_period"] += bool(transitions)
        for event in transitions:
            day = datetime.fromtimestamp(millis(event["at"]) / 1000, zone).date().isoformat()
            completion[day] += 1
        if millis(task["created_at"]) >= end or (task.get("deleted_at") and millis(task["deleted_at"]) < end):
            continue
        state = task_state(task, end)
        # Legacy task completion timestamps are evidence only before the cutoff.
        at = task.get("completed_at")
        complete = state["completed"] or (not task.get("completion_events") and bool(at and millis(at) < end))
        counts["completed" if complete else "pending"] += 1
        due = task.get("due_date")
        if due and due < last_day and not complete:
            counts["overdue"] += 1
        if due and first.isoformat() <= due < last_day:
            counts["cohort_size"] += 1
            counts["cohort_completed"] += int(complete)
        if actual[key] or (due and first.isoformat() <= due < last_day):
            estimates.append({"id": key, "label": task["title"], "estimate_minutes": task.get("estimated_minutes"),
                              "recorded_seconds": actual[key]})
    return {**counts, "completion_rate": counts["cohort_completed"] / counts["cohort_size"] if counts["cohort_size"] else None,
            "completion_trend": [{"date": day, "count": count} for day, count in sorted(completion.items())],
            "estimates": sorted(estimates, key=lambda item: (-item["recorded_seconds"], item["label"]))[:100]}


def plan_report(rows, first, before):
    days = defaultdict(lambda: {"planned_seconds": 0, "recorded_seconds": 0, "scheduled": 0, "completed": 0})
    weeks = defaultdict(lambda: {"planned_seconds": 0, "recorded_seconds": 0, "scheduled": 0, "completed": 0})
    counts = {status: 0 for status in ("scheduled", "in-progress", "completed", "partial", "missed", "cancelled")}
    required = {}
    rescheduled = carried = 0
    for row in rows:
        if not first.isoformat() <= row["date"] < before.isoformat():
            continue
        counts[row["status"]] += 1
        rescheduled += row.get("replacement_kind") == "reschedule"
        carried += row.get("replacement_kind") == "carry-forward"
        day = date.fromisoformat(row["date"])
        week = (day - timedelta(days=day.weekday())).isoformat()
        for group in (days[row["date"]], weeks[week]):
            group["recorded_seconds"] += row["recorded_seconds"]
            if row["status"] != "cancelled":
                group["planned_seconds"] += row["target_seconds"]
                group["scheduled"] += 1
                group["completed"] += row["status"] == "completed"
        if row["status"] != "cancelled":
            for task in row["tasks"]:
                if task["required"]:
                    required[task["id"]] = required.get(task["id"], True) and task["completed"]
    return {"counts": counts, "planned_seconds": sum(item["planned_seconds"] for item in days.values()),
            "recorded_seconds": sum(item["recorded_seconds"] for item in days.values()),
            "required_tasks": len(required), "completed_tasks": sum(required.values()), "rescheduled": rescheduled, "carried": carried,
            "days": [{"date": day, **item} for day, item in sorted(days.items())],
            "weeks": [{"date": day, **item} for day, item in sorted(weeks.items())]}


def analytics_insights(current, previous, tasks, plans):
    results = []
    if current["active_days"]:
        results.append(f"Verified study was recorded on {current['active_days']} days.")
    if current["verified_seconds"] > 0 and previous["verified_seconds"] > 0 and not (
        current["legacy_sessions"] or previous["legacy_sessions"] or current["unplaced_focus_seconds"] or previous["unplaced_focus_seconds"]
    ):
        change = round((current["verified_seconds"] / previous["verified_seconds"] - 1) * 100)
        if change:
            results.append(f"Verified study time was {abs(change)}% {'higher' if change > 0 else 'lower'} than the previous period.")
    subjects = [row for row in current["by_subject"] if row["id"] or row["label"] != "No subject"]
    if subjects:
        results.append(f"{subjects[0]['label']} had the most recorded study time among named subjects.")
    goals = [row for row in current["daily_goals"] if row["achieved"] is not None]
    if goals:
        results.append(f"The daily goal was reached on {sum(row['achieved'] for row in goals)} of {len(goals)} days with an assessable goal.")
    if tasks["cohort_size"]:
        results.append(f"{tasks['cohort_completed']} of {tasks['cohort_size']} tasks due in the period were complete at its end.")
    scheduled = sum(plans["counts"].values()) - plans["counts"]["cancelled"]
    if scheduled:
        results.append(f"{plans['counts']['completed']} of {scheduled} non-cancelled plan occurrences are complete.")
    if current["long_intervals"]:
        results.append(f"{current['long_intervals']} continuous verified focus spans reached at least 60 minutes within the report.")
    return results


def load_report(owner, first, before, period, zone, subject, task, plan):
    previous_first, previous_before = previous_range(first, before, period)
    lower, _ = wall_bounds(previous_first - timedelta(days=2), before, zone)
    _, upper = wall_bounds(first, before + timedelta(days=2), zone)
    # End-date overlap preserves sessions begun before the requested window.
    condition = {"owner_id": owner, "data.ended_at": {"$gte": lower}, "data.started_at": {"$lt": upper}}
    documents = list(get_collection("study_sessions").find(condition, {"data": 1, "verified_links": 1}).sort("data.started_at", 1).limit(5001))
    if len(documents) > 5000:
        raise HTTPException(422, "Narrow the report date range to fewer study sessions")
    _, end = wall_bounds(first, before, zone)
    candidates = list(get_collection("tasks").find({"owner_id": owner, "created_at": {"$lt": datetime.fromtimestamp(end / 1000, timezone.utc)}},
                                                   {"title": 1, "subject_id": 1, "created_at": 1, "deleted_at": 1,
                                                    "due_date": 1, "completion_events": 1, "completed_at": 1,
                                                    "estimated_minutes": 1}).limit(5001))
    if len(candidates) > 5000:
        raise HTTPException(422, "This account has too many tasks for an uncached report")
    # Bound recurrence expansion separately from session and task query sizes.
    series_count = get_collection("study_plans").count_documents({"owner_id": owner, "first_date": {"$lt": before.isoformat()}})
    if series_count * (before - previous_first).days > 30000:
        raise HTTPException(422, "Narrow the date range for this planner report")
    # Calendar materialization is the same bounded occurrence source as Study Planner.
    rows = []
    cursor = previous_first
    now = utc_ms()
    while series_count and cursor < before:
        next_day = min(before, cursor + timedelta(days=31))
        rows.extend(range_data(owner, cursor, next_day, now))
        cursor = next_day
    relevant = [row for row in rows if (not subject or row["subject_id"] == subject)
                and (not task or any(item["id"] == task for item in row["tasks"])) and (not plan or row["plan_id"] == plan)]
    if plan:
        # Fetch historical occurrence IDs outside this calendar range too. Sessions can cross its edge.
        all_ids = {str(item["_id"]) for item in get_collection("study_plan_occurrences").find(
            {"owner_id": owner, "plan_id": ObjectId(plan)}, {"_id": 1}).limit(5001)}
        if len(all_ids) > 5000:
            raise HTTPException(422, "This schedule has too many occurrences for an uncached report")
    else:
        all_ids = None
    settings = get_collection("study_settings").find_one({"_id": owner}, {"goal_history": 1}) or {}
    filters = (subject, task, all_ids)
    current = timer_report(documents, first, before, zone, filters, settings.get("goal_history", {}))
    previous = timer_report(documents, previous_first, previous_before, zone, filters, settings.get("goal_history", {}))
    if any(filters):
        account_goals = timer_report(documents, first, before, zone, (None, None, None), settings.get("goal_history", {}))
        current["daily_goals"] = account_goals["daily_goals"]
        current["weekly_goals"] = account_goals["weekly_goals"]

    cohort_tasks = {item["id"] for row in relevant if first.isoformat() <= row["date"] < before.isoformat() for item in row["tasks"]} if plan else None
    task_stats = task_report(candidates, current, first, before, zone, subject, task, cohort_tasks)
    planner = plan_report(relevant, first, before)
    # Percentages compare only when both periods have usable date attribution.
    comparable = not any(period_data[key] for period_data in (current, previous)
                         for key in ("legacy_sessions", "unplaced_focus_seconds"))
    comparison = {}
    for metric in ("verified_seconds", "session_count", "completed_intervals", "break_seconds"):
        old = previous[metric]
        measure_comparable = comparable if metric in ("verified_seconds", "break_seconds") else True
        if metric == "break_seconds":
            measure_comparable = measure_comparable and not any(item["unplaced_break_seconds"] for item in (current, previous))
        change = current[metric] - old
        comparison[metric] = {"absolute": change if measure_comparable else None,
                              "percent": change / old * 100 if measure_comparable and old else None}
    previous_tasks = {item["id"] for row in relevant if previous_first.isoformat() <= row["date"] < previous_before.isoformat()
                      for item in row["tasks"]} if plan else None
    previous_task_stats = task_report(candidates, previous, previous_first, previous_before, zone, subject, task, previous_tasks)
    previous_plan_stats = plan_report(relevant, previous_first, previous_before)
    for metric, result, baseline in (
        ("average_session_seconds", current["average_session_seconds"], previous["average_session_seconds"]),
        ("average_interval_seconds", current["average_interval_seconds"], previous["average_interval_seconds"]),
        ("completed_tasks", task_stats["completed_in_period"], previous_task_stats["completed_in_period"]),
        ("completed_plans", planner["counts"]["completed"], previous_plan_stats["counts"]["completed"]),
    ):
        change = result - baseline if result is not None and baseline is not None else None
        comparison[metric] = {"absolute": change, "percent": change / baseline * 100 if change is not None and baseline else None}
    return {"range": {"first": first.isoformat(), "before": before.isoformat(), "timezone": zone.key,
                      "previous_first": previous_first.isoformat(), "previous_before": previous_before.isoformat()},
            "study": current, "comparison": comparison, "tasks": task_stats, "planner": planner,
            "insights": analytics_insights(current, previous, task_stats, planner)}
