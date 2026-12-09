from datetime import datetime, timedelta, timezone

from fastapi import HTTPException
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError
from pymongo.read_concern import ReadConcern
from pymongo.write_concern import WriteConcern

from app import database


def utcnow():
    return datetime.now(timezone.utc)


def milliseconds(value):
    return int(value.replace(tzinfo=timezone.utc).timestamp() * 1000)


def transaction(operation):
    with database.get_database().client.start_session() as tx:
        return tx.with_transaction(operation, read_concern=ReadConcern("snapshot"), write_concern=WriteConcern("majority"))


def current(owner):
    record = database.get_collection("study_history_consents").find_one({"_id": owner}) or {}
    return record.get("monitoring_v2", {})


def consent_status(owner):
    record = current(owner)
    capable = database.monitoring_transactions
    return {"available": capable, "enabled": capable and record.get("enabled", False),
            "generation": record.get("generation", 0), "effective_ms": record.get("effective_ms"),
            "retention_days": record.get("retention_days", 30), "retained": record.get("retained", False)}


def change_consent(account, enabled=False, retention=30, *, erase=False):
    owner = account["_id"]
    consents = database.get_collection("study_history_consents")
    history = database.get_collection("study_monitoring_history")
    if not database.monitoring_transactions:
        if enabled:
            raise HTTPException(503, "Monitoring history needs verified database transactions")
        if current(owner):
            raise HTTPException(503, "Restore database transactions to manage saved monitoring history")
        if erase:
            database.get_collection("face_emotions").delete_many({"user_id": account["email"]})
        consents.update_one({"_id": owner}, {"$set": {"monitoring.granted": False}}, upsert=True)
        return consent_status(owner)

    try:
        consents.update_one({"_id": owner}, {"$setOnInsert": {"monitoring_v2": {}}}, upsert=True)
    except DuplicateKeyError:
        # A concurrent first consent mutation created the fence.
        pass

    def modify(tx):
        now = utcnow()
        previous = (consents.find_one({"_id": owner}, session=tx) or {}).get("monitoring_v2", {})
        rotate = erase or enabled != previous.get("enabled", False)
        if not enabled and not erase:
            days = previous.get("retention_days", 30)
        else:
            days = retention
        next_value = {
            "generation": previous.get("generation", 0) + int(rotate),
            "enabled": enabled, "retention_days": days,
            "effective_ms": milliseconds(now) if rotate and enabled else previous.get("effective_ms") if enabled else None,
            "retained": False if erase else previous.get("retained", False),
        }
        consents.update_one({"_id": owner}, {"$set": {"monitoring_v2": next_value, "monitoring.granted": False}}, session=tx)
        if erase:
            history.delete_many({"owner_id": owner}, session=tx)
            database.get_collection("face_emotions").delete_many({"user_id": account["email"]}, session=tx)
        elif days < previous.get("retention_days", 30):
            # Shorten existing deadlines without resurrecting expired history.
            history.update_many({"owner_id": owner}, [{"$set": {"expires_at": {"$min": [
                "$expires_at", {"$add": ["$recorded_at", days * 86400000]},
            ]}}}], session=tx)
    transaction(modify)
    return consent_status(owner)


def upload(owner, session_id, payload):
    if not database.monitoring_transactions:
        raise HTTPException(503, "Monitoring history needs verified database transactions")
    consents = database.get_collection("study_history_consents")
    sessions = database.get_collection("study_sessions")
    history = database.get_collection("study_monitoring_history")
    key = {"owner_id": owner, "session_id": session_id}
    value = payload.model_dump(mode="json")

    def save(tx):
        # Every upload writes the consent fence and the ordinary session document.
        # Concurrent privacy updates and session deletes force a fresh transaction snapshot.
        consent = consents.find_one_and_update({
            "_id": owner, "monitoring_v2.enabled": True, "monitoring_v2.generation": payload.generation,
        }, {"$set": {"monitoring_v2.retained": True}, "$inc": {"monitoring_write_sequence": 1}},
            return_document=ReturnDocument.AFTER, session=tx)
        if not consent:
            raise HTTPException(409, "Monitoring consent changed")
        session = sessions.find_one_and_update({**key, "data": {"$exists": True}},
                                               {"$inc": {"monitoring_write_sequence": 1}}, session=tx)
        if not session:
            raise HTTPException(404, "Saved study session unavailable")
        data = session["data"]
        grant = consent["monitoring_v2"]
        start = max(data["started_at"], grant["effective_ms"])
        end = data["ended_at"]
        now = utcnow()
        if end > milliseconds(now) + 5000:
            raise HTTPException(422, "Session end is ahead of the server clock")
        focus = [span for span in (data.get("timer_spans") or {}).get("spans", []) if span["kind"] == "focus"]
        cursor = 0
        for row in payload.buckets:
            available = max(0, min(end, row.minute_ms + 60000) - max(start, row.minute_ms))
            while cursor < len(focus) and focus[cursor]["end_ms"] <= row.minute_ms:
                cursor += 1
            placed = 0
            for index in range(cursor, len(focus)):
                span = focus[index]
                if span["start_ms"] >= row.minute_ms + 60000:
                    break
                placed += max(0, min(end, row.minute_ms + 60000, span["end_ms"]) -
                              max(start, row.minute_ms, span["start_ms"]))
            if not available or row.eligible_ms > min(available, placed):
                raise HTTPException(422, "Monitoring coverage lies outside the consented session")
        verified_ranges = []
        for span in focus:
            if verified_ranges and verified_ranges[-1][1] == span["start_ms"]:
                verified_ranges[-1][1] = span["end_ms"]
            else:
                verified_ranges.append([span["start_ms"], span["end_ms"]])
        cursor = 0
        for event in payload.events:
            while cursor < len(verified_ranges) and verified_ranges[cursor][1] <= event.start_ms:
                cursor += 1
            if (not start <= event.start_ms < event.end_ms <= end or cursor == len(verified_ranges)
                    or not verified_ranges[cursor][0] <= event.start_ms < event.end_ms <= verified_ranges[cursor][1]):
                raise HTTPException(422, "Monitoring event lies outside consented and verified focus")
        if sum(row.eligible_ms for row in payload.buckets) > (data["active_focus_seconds"] - data["unverified_focus_seconds"]) * 1000 + 1000:
            raise HTTPException(422, "Monitoring coverage exceeds verified focus time")
        recorded_at = datetime.fromtimestamp(end / 1000, timezone.utc)
        expires_at = recorded_at + timedelta(days=grant["retention_days"])
        if expires_at <= now:
            raise HTTPException(410, "Monitoring retention has expired")
        previous = history.find_one(key, session=tx)
        if previous:
            if previous["expires_at"].replace(tzinfo=timezone.utc) <= now:
                raise HTTPException(410, "Monitoring retention has expired")
            if previous["payload"] != value:
                raise HTTPException(409, "This session already has different monitoring history")
            return
        if session.get("monitoring_saved"):
            raise HTTPException(410, "Monitoring history for this session is no longer available")
        history.insert_one({**key, "start_ms": start, "end_ms": end, "recorded_at": recorded_at,
                            "expires_at": expires_at, "payload": value}, session=tx)
        sessions.update_one(key, {"$set": {"monitoring_saved": True}}, session=tx)
    transaction(save)


def delete_session_data(key):
    sessions = database.get_collection("study_sessions")
    removal = {"$unset": {"data": "", "verified_links": ""}}
    if not database.monitoring_transactions:
        # A deployment with older saved sensitive data must fail closed for its deletion.
        if database.get_collection("study_monitoring_history").find_one(key, {"_id": 1}):
            raise HTTPException(503, "Restore database transactions to delete this monitored session")
        sessions.update_one(key, removal)
        return

    def remove(tx):
        sessions.update_one(key, {**removal, "$inc": {"monitoring_write_sequence": 1}}, session=tx)
        database.get_collection("study_monitoring_history").delete_one(key, session=tx)
    transaction(remove)


def active_history(owner):
    return {"owner_id": owner, "expires_at": {"$gt": utcnow()}}
