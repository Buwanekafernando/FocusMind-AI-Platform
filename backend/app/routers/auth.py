from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, EmailStr, Field, field_validator
from datetime import datetime, timezone
from pymongo.errors import DuplicateKeyError, PyMongoError
from app.database import get_collection
from app.services.auth_service import (
    hash_password,
    verify_password,
    create_access_token
)

router = APIRouter()
class RegisterRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=10, max_length=72)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value):
        return str(value).strip().lower()

class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=72)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value):
        return str(value).strip().lower()

@router.post("/register")
def register(data: RegisterRequest):
    users = get_collection("users")
    try:
        if users.find_one({"email": data.email}):
            raise HTTPException(status_code=400, detail="User already exists")
        users.insert_one({
            "email": data.email,
            "hashed_password": hash_password(data.password),
            "created_at": datetime.now(timezone.utc)
        })
    except DuplicateKeyError:
        raise HTTPException(status_code=400, detail="User already exists") from None
    except PyMongoError:
        raise HTTPException(status_code=503, detail="Account service is temporarily unavailable") from None

    return {"message": "User registered successfully"}

@router.post("/login")
def login(data: LoginRequest):
    users = get_collection("users")
    try:
        user = users.find_one({"email": data.email})
    except PyMongoError:
        raise HTTPException(status_code=503, detail="Account service is temporarily unavailable") from None
    if not user or not verify_password(data.password, user.get("hashed_password", "")):
        raise HTTPException(status_code=401, detail="Invalid credentials")

    token = create_access_token({"sub": str(user["_id"]), "email": user["email"]})

    return {
        "access_token": token,
        "token_type": "bearer"
    }
