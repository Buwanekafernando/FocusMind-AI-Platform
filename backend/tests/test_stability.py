from datetime import datetime, timedelta, timezone

from bson import ObjectId
from fastapi import HTTPException
from jose import jwt
import pytest
from pydantic import ValidationError

from app.config import Settings, get_settings
from app.services.auth_service import create_access_token
from app.services.jwt_dependency import get_current_user


def valid_settings(**overrides):
    values = {
        "MONGODB_URL": "mongodb://localhost:27017",
        "DATABASE_NAME": "mental_health_db",
        "SECRET_KEY": "test_secret_key_at_least_32_characters_long",
        "ALGORITHM": "HS256",
        "ACCESS_TOKEN_EXPIRE_MINUTES": "60",
        "ALLOWED_ORIGINS": "http://localhost:5173",
    }
    values.update(overrides)
    return Settings.model_validate(values)


def test_configuration_rejects_short_secret():
    with pytest.raises(ValidationError):
        valid_settings(SECRET_KEY="too-short")


def test_configuration_rejects_invalid_token_lifetime():
    with pytest.raises(ValidationError):
        valid_settings(ACCESS_TOKEN_EXPIRE_MINUTES="0")


def test_configuration_rejects_cors_origin_with_path_or_wildcard():
    with pytest.raises(ValidationError):
        valid_settings(ALLOWED_ORIGINS="http://localhost:5173/path")
    with pytest.raises(ValidationError):
        valid_settings(ALLOWED_ORIGINS="*")


def test_configuration_reports_missing_required_values():
    with pytest.raises(ValidationError):
        Settings.model_validate({"DATABASE_NAME": "mental_health_db"})


def test_health_reports_database_readiness(client):
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "healthy", "database": "connected"}


def test_health_reports_unavailable_database(client, monkeypatch):
    from app import main

    monkeypatch.setattr(main, "database_is_connected", lambda: False)
    response = client.get("/api/health")
    assert response.status_code == 503
    assert response.json()["detail"]["database"] == "disconnected"


def test_cors_allows_configured_frontend_origin(client):
    response = client.options(
        "/api/health",
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "http://localhost:5173"


def test_registration_validates_email_and_password(client):
    response = client.post("/api/auth/register", json={"email": "not-an-email", "password": "short"})
    assert response.status_code == 422


def test_registration_and_login_normalize_email(client):
    registered = client.post(
        "/api/auth/register",
        json={"email": " Student@Example.com ", "password": "a-long-test-password"},
    )
    assert registered.status_code == 200
    login = client.post(
        "/api/auth/login",
        json={"email": "student@example.com", "password": "a-long-test-password"},
    )
    assert login.status_code == 200
    assert login.json()["token_type"] == "bearer"
    second_login = client.post("/api/auth/login", json={"email": "student@example.com", "password": "a-long-test-password"})
    subject = get_current_user(login.json()["access_token"])
    assert ObjectId.is_valid(subject)
    assert get_current_user(second_login.json()["access_token"]) == subject


def test_duplicate_registration_is_rejected(client):
    payload = {"email": "student@example.com", "password": "a-long-test-password"}
    assert client.post("/api/auth/register", json=payload).status_code == 200
    assert client.post("/api/auth/register", json=payload).status_code == 400


def test_duplicate_key_race_is_reported_as_duplicate(client, monkeypatch):
    from pymongo.errors import DuplicateKeyError
    from app.routers import auth

    class ConcurrentUsers:
        def find_one(self, query):
            return None

        def insert_one(self, record):
            raise DuplicateKeyError("duplicate key")

    monkeypatch.setattr(auth, "get_collection", lambda name: ConcurrentUsers())
    response = client.post(
        "/api/auth/register",
        json={"email": "student@example.com", "password": "a-long-test-password"},
    )
    assert response.status_code == 400
    assert response.json()["detail"] == "User already exists"


def test_login_rejects_invalid_credentials(client):
    response = client.post(
        "/api/auth/login",
        json={"email": "missing@example.com", "password": "not-the-password"},
    )
    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid credentials"


def test_token_accepts_valid_subject():
    token = create_access_token({"sub": "user@example.com"})
    assert get_current_user(token) == "user@example.com"


def test_token_rejects_expired_token():
    settings = get_settings()
    token = jwt.encode(
        {"sub": "user@example.com", "exp": datetime.now(timezone.utc) - timedelta(minutes=1)},
        settings.secret_key.get_secret_value(),
        algorithm=settings.algorithm,
    )
    with pytest.raises(HTTPException) as error:
        get_current_user(token)
    assert error.value.status_code == 401


def test_token_rejects_invalid_token():
    with pytest.raises(HTTPException) as error:
        get_current_user("invalid")
    assert error.value.status_code == 401


def test_missing_token_is_rejected(client):
    assert client.get("/api/study/sessions").status_code == 401


def test_retired_facial_observation_route_cannot_write(client):
    token = create_access_token({"sub": "owner@example.com"})
    for headers in ({}, {"Authorization": f"Bearer {token}"}):
        response = client.post("/api/observations/face-expression", json={"emotion": "happy"}, headers=headers)
        assert response.status_code == 410


def test_retired_chat_and_chat_analytics_routes_are_not_registered(client):
    assert client.post("/api/chat/analyze", json={"message": "hello"}).status_code == 404
    assert client.get("/analytics/multimodal-trends").status_code == 404
    assert client.get("/analytics/emotion-agreement").status_code == 404


def test_backend_import_does_not_load_gemini_sdk():
    import sys
    import app.main

    assert "google.generativeai" not in sys.modules
