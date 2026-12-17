from datetime import datetime, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth.dependencies import CurrentUser, get_current_token
from app.auth.security import (
    DUMMY_PASSWORD_HASH, hash_password, hash_token, new_token_secret, signup_enabled,
    token_ttl, verify_password,
)
from app.db import get_db
from app.models import ApiToken, User
from app.schemas import LoginRequest, TokenRead, UserCreate, UserRead

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/register", response_model=UserRead, status_code=status.HTTP_201_CREATED)
def register(payload: UserCreate, db: Annotated[Session, Depends(get_db)]):
    if not signup_enabled():
        raise HTTPException(status_code=403, detail="Self-service signup is disabled")
    user = User(email=payload.email, password_hash=hash_password(payload.password))
    db.add(user)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="An account with this email already exists")
    db.refresh(user)
    return user


@router.post("/login", response_model=TokenRead)
def login(payload: LoginRequest, db: Annotated[Session, Depends(get_db)]):
    user = db.scalar(select(User).where(User.email == payload.email))
    password_ok = verify_password(
        payload.password, user.password_hash if user else DUMMY_PASSWORD_HASH
    )
    if user is None or not password_ok or not user.is_active:
        raise HTTPException(status_code=401, detail="Invalid email or password")
    secret = new_token_secret()
    expires_at = datetime.now(timezone.utc) + token_ttl()
    db.add(ApiToken(user_id=user.id, token_hash=hash_token(secret), expires_at=expires_at))
    db.commit()
    return TokenRead(access_token=secret, expires_at=expires_at)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(
    token: Annotated[ApiToken, Depends(get_current_token)],
    db: Annotated[Session, Depends(get_db)],
):
    token.revoked_at = datetime.now(timezone.utc)
    db.commit()


@router.get("/me", response_model=UserRead)
def me(user: CurrentUser):
    return user
