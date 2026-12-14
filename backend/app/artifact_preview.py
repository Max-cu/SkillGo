"""Short-lived capabilities for one immutable HTML artifact."""
import hashlib
import hmac
import re
from datetime import UTC, datetime, timedelta
from urllib.parse import quote, urlsplit

import jwt
from fastapi import HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, field_validator

from .config import settings
from .models import Artifact, Endpoint
from .storage import storage

PATH = "/artifact-preview"
MAX_LIFETIME = timedelta(days=15)
NO_STORE = {"Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer"}


class PreviewOptions(BaseModel):
    model_config = ConfigDict(extra="forbid")
    embed_origin: str | None = None

    @field_validator("embed_origin")
    @classmethod
    def exact_origin(cls, value: str | None) -> str | None:
        if value is None:
            return None
        if len(value) > 270 or not re.fullmatch(
            r"https?://[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*(?::[0-9]{1,5})?", value
        ):
            raise ValueError("Expected one HTTP(S) origin without path or wildcard")
        parts = urlsplit(value)
        if parts.port == 0:
            raise ValueError("Invalid port")
        return value.lower()


class PreviewLink(BaseModel):
    preview_url: str
    expires_at: datetime


def _key() -> bytes:
    return hmac.digest(settings.jwt_secret.encode(), b"skillgo/html-preview/v1", "sha256")


def _revision(endpoint: Endpoint | None) -> str:
    return hmac.new(_key(), endpoint.api_key_hash.encode(), "sha256").hexdigest() if endpoint else ""


def require_html(artifact: Artifact) -> None:
    if not artifact.filename.lower().endswith((".html", ".htm")):
        raise HTTPException(415, "Only HTML artifacts support inline preview")


def retention_deadline(finished_at: datetime | None, now: datetime) -> datetime:
    # SQLite returns naive UTC timestamps, PostgreSQL returns aware ones.
    start = finished_at or now
    if start.tzinfo is None:
        start = start.replace(tzinfo=UTC)
    cutoff = start + timedelta(days=settings.storage_retention_days)
    deadline = min(now + MAX_LIFETIME, cutoff).replace(microsecond=0)
    if deadline <= now:
        raise HTTPException(410, "Artifact retention period ended", headers=NO_STORE)
    return deadline


def issue(artifact: Artifact, endpoint: Endpoint | None, origin: str | None, *, finished_at: datetime | None) -> PreviewLink:
    require_html(artifact)
    allowed = settings.preview_origins
    if origin and (not endpoint or (allowed and origin not in allowed)):
        raise HTTPException(403, "Preview origin not allowed")
    now = datetime.now(UTC).replace(microsecond=0)
    expires = retention_deadline(finished_at, now)
    ticket = jwt.encode({
        "iss": "skillgo", "aud": "artifact-preview", "iat": now, "exp": expires,
        "sub": artifact.user_id, "job": artifact.job_id, "artifact": artifact.id,
        "digest": artifact.sha256, "endpoint": endpoint.id if endpoint else None,
        "revision": _revision(endpoint), "origin": origin,
    }, _key(), algorithm="HS256")
    return PreviewLink(preview_url=f"/api/v1{PATH}?ticket={ticket}", expires_at=expires)


def verify(ticket: str) -> dict:
    try:
        if not ticket or len(ticket) > 2048:
            raise jwt.InvalidTokenError()
        claims = jwt.decode(ticket, _key(), algorithms=["HS256"], audience="artifact-preview", issuer="skillgo",
                            options={"require": ["sub", "iat", "exp", "job", "artifact", "digest", "revision"]})
        origin = claims.get("origin")
        if origin and (not claims.get("endpoint") or (settings.preview_origins and origin not in settings.preview_origins)):
            raise jwt.InvalidTokenError()
        return claims
    except jwt.InvalidTokenError as exc:
        raise HTTPException(403, "Invalid or expired preview link", headers=NO_STORE) from exc


def render(artifact: Artifact, claims: dict, endpoint: Endpoint | None) -> Response:
    require_html(artifact)
    if claims["digest"] != artifact.sha256 or not hmac.compare_digest(claims["revision"], _revision(endpoint)):
        raise HTTPException(403, "Preview no longer available", headers=NO_STORE)
    try:
        data = storage.read(artifact.storage_path)
    except FileNotFoundError as exc:
        raise HTTPException(410, "Artifact no longer available", headers=NO_STORE) from exc
    if hashlib.sha256(data).hexdigest() != artifact.sha256:
        raise HTTPException(409, "Artifact changed", headers=NO_STORE)
    ancestor = claims.get("origin") or "'self'"
    policy = (f"frame-ancestors {ancestor}; sandbox allow-scripts; default-src 'none'; "
              "script-src 'unsafe-inline'; connect-src 'none'; worker-src 'none'; "
              "base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:")
    return Response(data, media_type="text/html", headers={
        **NO_STORE,
        "Content-Disposition": "inline; filename*=UTF-8''" + quote(artifact.filename, safe=""),
        "Content-Security-Policy": policy,
        "X-Content-Type-Options": "nosniff",
        "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    })
