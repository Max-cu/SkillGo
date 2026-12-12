from __future__ import annotations

from collections.abc import Callable

import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from .database import get_db
from .models import Conversation, Endpoint, Role, User
from .security import decode_access_token, verify_endpoint_key


bearer = HTTPBearer(auto_error=False)


def current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
    db: Session = Depends(get_db),
) -> User:
    if credentials is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated")
    try:
        user_id = decode_access_token(credentials.credentials)
    except jwt.InvalidTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid access token"
        ) from exc
    user = db.get(User, user_id)
    if user is None or not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Account unavailable")
    return user


def require_roles(*allowed: Role) -> Callable:
    def dependency(user: User = Depends(current_user)) -> User:
        if user.role not in allowed:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Permission denied")
        return user

    return dependency


admin_user = require_roles(Role.ADMIN, Role.SUPER_ADMIN)
super_admin_user = require_roles(Role.SUPER_ADMIN)


def owned_conversation(db: Session, conversation_id: str, user: User) -> Conversation:
    conversation = db.scalar(
        select(Conversation).where(
            Conversation.id == conversation_id,
            Conversation.user_id == user.id,
        )
    )
    if conversation is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    return conversation


def active_endpoint(db: Session, endpoint_slug: str, endpoint_key: str | None) -> Endpoint:
    endpoint = db.scalar(
        select(Endpoint).where(
            Endpoint.slug == endpoint_slug, Endpoint.is_active.is_(True), Endpoint.deleted_at.is_(None),
        )
    )
    if endpoint is None:
        raise HTTPException(status_code=404, detail="Endpoint not found")
    if not endpoint_key or not verify_endpoint_key(endpoint_key, endpoint.api_key_hash):
        raise HTTPException(status_code=401, detail="Invalid endpoint key")
    return endpoint
