"""MongoDB lifecycle and shared collection access."""

from typing import Optional

from pymongo import MongoClient

from app.config import Settings


client: Optional[MongoClient] = None
db = None
face_emotion_collection = None
users_collection = None


def ensure_study_indexes(database):
    sessions = database["study_sessions"]
    sessions.create_index([("owner_id", 1), ("session_id", 1)], unique=True, name="study_owner_session")
    sessions.create_index([("owner_id", 1), ("data.ended_at", 1), ("data.started_at", 1)], name="study_owner_report_window")
    sessions.create_index([("owner_id", 1), ("data.started_at", -1), ("session_id", -1)], name="study_owner_started")
    sessions.create_index([("owner_id", 1), ("data.status", 1), ("data.started_at", -1), ("session_id", -1)], name="study_owner_status_started")

    sessions.create_index([("owner_id", 1), ("verified_links.task_id", 1), ("data.started_at", -1), ("session_id", -1)], name="study_owner_task_started")
    tasks = database["tasks"]
    for name, fields in (
        ("tasks_owner_updated", [("updated_at", -1), ("_id", 1)]),
        ("tasks_owner_status_due", [("status", 1), ("due_date", 1)]),
        ("tasks_owner_subject", [("subject_id", 1)]),
        ("tasks_owner_category", [("category_id", 1)]),
    ):
        tasks.create_index([("owner_id", 1), ("deleted_at", 1), *fields], name=name)
    for collection in ("subjects", "categories"):
        database[collection].create_index(
            [("owner_id", 1), ("name_key", 1)], unique=True,
            partialFilterExpression={"deleted_at": {"$type": "null"}}, name=f"{collection}_owner_active_name",
        )

    sessions.create_index([("owner_id", 1), ("verified_links.occurrence_id", 1), ("data.started_at", -1)], name="study_owner_occurrence_started")
    plans = database["study_plans"]
    plans.create_index([("owner_id", 1), ("request_id", 1)], unique=True, name="planner_owner_request")
    plans.create_index([("owner_id", 1), ("first_date", -1)], name="planner_owner_first")
    occurrences = database["study_plan_occurrences"]
    occurrences.create_index([("owner_id", 1), ("plan_id", 1), ("slot_key", 1)], unique=True, name="occurrence_owner_slot")
    occurrences.create_index([("owner_id", 1), ("local_date", 1), ("start_ms", 1)], name="occurrence_owner_date")
    occurrences.create_index([("owner_id", 1), ("spec.task_ids", 1), ("local_date", 1)], name="occurrence_owner_task_date")
    occurrences.create_index([("owner_id", 1), ("replacement.local_date", 1)], name="occurrence_owner_replacement_date")


def connect_database(settings: Settings) -> None:
    global client, db, face_emotion_collection, users_collection
    if client is not None:
        return
    try:
        candidate = MongoClient(
            settings.mongodb_url,
            serverSelectionTimeoutMS=5000,
            connectTimeoutMS=5000,
            socketTimeoutMS=10000,
        )
    except Exception:
        raise RuntimeError("Unable to initialize MongoDB client. Check MONGODB_URL format.") from None
    try:
        candidate.admin.command("ping")
    except Exception:
        candidate.close()
        raise RuntimeError("Unable to connect to MongoDB. Check database availability and MONGODB_URL.") from None
    database = candidate[settings.database_name]
    try:
        ensure_study_indexes(database)
    except Exception:
        candidate.close()
        raise RuntimeError("Unable to initialize study session indexes.") from None
    client = candidate
    db = database
    face_emotion_collection = db["face_emotions"]
    users_collection = db["users"]


def close_database() -> None:
    global client, db, face_emotion_collection, users_collection
    active_client = client
    client = db = face_emotion_collection = users_collection = None
    if active_client is not None:
        active_client.close()


def database_is_connected() -> bool:
    if client is None:
        return False
    try:
        client.admin.command("ping")
        return True
    except Exception:
        return False


def get_database():
    if db is None:
        raise RuntimeError("Database is not initialized")
    return db


def get_collection(name: str):
    return get_database()[name]


def __getattr__(name: str):
    """Keep legacy collection imports working while lifecycle owns initialization."""
    if name in {"face_emotion_collection", "users_collection"}:
        if db is None:
            raise RuntimeError("Database is not initialized")
        return db[name]
    raise AttributeError(name)
