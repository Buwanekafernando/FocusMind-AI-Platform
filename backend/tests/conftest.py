import os

os.environ["MONGODB_URL"] = "mongodb://localhost:27017"
os.environ["DATABASE_NAME"] = "mental_health_test"
os.environ["SECRET_KEY"] = "test_secret_key_at_least_32_characters_long"
os.environ["ALGORITHM"] = "HS256"
os.environ["ACCESS_TOKEN_EXPIRE_MINUTES"] = "60"
os.environ["ALLOWED_ORIGINS"] = "http://localhost:5173"

import pytest
from fastapi.testclient import TestClient

from app import database
from app import main
from app.routers import auth
from bson import ObjectId
from app.main import app


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(main, "connect_database", lambda settings: None)
    monkeypatch.setattr(main, "database_is_connected", lambda: True)
    class FakeUsers:
        def __init__(self):
            self.records = {}

        def find_one(self, query):
            return self.records.get(query["email"])

        def insert_one(self, record):
            record.setdefault("_id", ObjectId())
            self.records[record["email"]] = record

    fake_users = FakeUsers()
    monkeypatch.setattr(auth, "get_collection", lambda name: fake_users if name == "users" else None)
    with TestClient(app) as test_client:
        yield test_client
