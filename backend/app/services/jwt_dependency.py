from bson import ObjectId
from fastapi import Depends, HTTPException
from fastapi.security import OAuth2PasswordBearer
from jose import jwt, JWTError
from pymongo.errors import PyMongoError

from app.config import get_settings
from app.database import get_collection

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/login", auto_error=False)


def get_current_user(token: str | None = Depends(oauth2_scheme)):
    try:
        if not token:
            raise JWTError("Missing token")
        settings = get_settings()
        payload = jwt.decode(token, settings.secret_key.get_secret_value(), algorithms=[settings.algorithm],
                             options={"require_exp": True, "require_sub": True})
        subject = payload.get("sub")
        if not isinstance(subject, str) or not subject:
            raise JWTError("Invalid subject")
        return subject
    except JWTError:
        raise HTTPException(status_code=401, detail="Invalid token") from None


def get_account(subject: str = Depends(get_current_user)):
    if not ObjectId.is_valid(subject):
        raise HTTPException(401, "Sign in again to access saved study data")
    try:
        account = get_collection("users").find_one({"_id": ObjectId(subject)}, {"email": 1})
    except PyMongoError:
        raise HTTPException(503, "Account service is temporarily unavailable") from None
    if not account:
        raise HTTPException(401, "Invalid account")
    return account
