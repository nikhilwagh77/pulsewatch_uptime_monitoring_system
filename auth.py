import base64
import hashlib
import hmac
import os
import secrets
import threading
import time
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode

import httpx
from fastapi import Depends, HTTPException, Request, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

import models
from database import get_db

SESSION_COOKIE_NAME = "pulsewatch_session"
OAUTH_STATE_COOKIE_NAME = "pulsewatch_oauth_state"
SESSION_TTL_DAYS = int(os.getenv("SESSION_TTL_DAYS", "30"))
COOKIE_SECURE = os.getenv("COOKIE_SECURE", "false").strip().lower() == "true"

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"

# Short-lived in-memory session cache to avoid redundant remote Postgres round-trips
# during rapid navigation (invalidated immediately on logout).
_SESSION_CACHE_TTL_SECONDS = 30.0
_session_cache: dict[str, tuple[float, datetime, int, str, datetime]] = {}
_session_cache_lock = threading.Lock()


def _cache_get(token_hash: str) -> models.User | None:
    now_mono = time.monotonic()
    with _session_cache_lock:
        entry = _session_cache.get(token_hash)
        if entry is None:
            return None
        cached_at, expires_at, user_id, email, created_at = entry
        if (now_mono - cached_at) > _SESSION_CACHE_TTL_SECONDS or expires_at <= datetime.now(timezone.utc):
            _session_cache.pop(token_hash, None)
            return None
    return models.User(id=user_id, email=email, created_at=created_at)


def _cache_put(token_hash: str, expires_at: datetime, user: models.User) -> None:
    with _session_cache_lock:
        if len(_session_cache) > 512:
            _session_cache.clear()
        _session_cache[token_hash] = (
            time.monotonic(),
            expires_at,
            user.id,
            user.email,
            user.created_at,
        )


def _cache_delete(token_hash: str) -> None:
    with _session_cache_lock:
        _session_cache.pop(token_hash, None)

# OWASP-aligned scrypt parameters (stdlib, fast enough for login, memory-hard).
_SCRYPT_N = 2**14
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 32


def normalize_email(email: str) -> str:
    return email.strip().lower()


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        dklen=_SCRYPT_DKLEN,
    )
    salt_b64 = base64.b64encode(salt).decode("ascii")
    hash_b64 = base64.b64encode(digest).decode("ascii")
    return f"scrypt${_SCRYPT_N}${_SCRYPT_R}${_SCRYPT_P}${salt_b64}${hash_b64}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        scheme, n_s, r_s, p_s, salt_b64, expected_b64 = stored_hash.split("$", 5)
        if scheme != "scrypt":
            return False
        salt = base64.b64decode(salt_b64)
        expected = base64.b64decode(expected_b64)
        actual = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=int(n_s),
            r=int(r_s),
            p=int(p_s),
            dklen=len(expected),
        )
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def hash_session_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def create_session(db: Session, user_id: int) -> tuple[str, datetime]:
    raw_token = secrets.token_urlsafe(32)
    expires_at = datetime.now(timezone.utc) + timedelta(days=SESSION_TTL_DAYS)
    session = models.UserSession(
        user_id=user_id,
        token_hash=hash_session_token(raw_token),
        expires_at=expires_at,
    )
    db.add(session)
    db.commit()
    return raw_token, expires_at


def delete_session(db: Session, raw_token: str | None) -> None:
    if not raw_token:
        return
    token_hash = hash_session_token(raw_token)
    _cache_delete(token_hash)
    session = db.scalar(
        select(models.UserSession).where(models.UserSession.token_hash == token_hash)
    )
    if session is not None:
        db.delete(session)
        db.commit()


def set_session_cookie(response: Response, raw_token: str, expires_at: datetime) -> None:
    max_age = max(0, int((expires_at - datetime.now(timezone.utc)).total_seconds()))
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=raw_token,
        max_age=max_age,
        httponly=True,
        samesite="lax",
        secure=COOKIE_SECURE,
        path="/",
    )


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/", samesite="lax")


def extract_token(request: Request) -> str | None:
    auth_header = request.headers.get("Authorization", "")
    if auth_header.startswith("Bearer "):
        token = auth_header[7:].strip()
        if token:
            return token
    cookie_token = request.cookies.get(SESSION_COOKIE_NAME)
    return cookie_token or None


def get_optional_user(
    request: Request, db: Session = Depends(get_db)
) -> models.User | None:
    raw_token = extract_token(request)
    if not raw_token:
        return None
    token_hash = hash_session_token(raw_token)

    cached_user = _cache_get(token_hash)
    if cached_user is not None:
        return cached_user

    # Single JOIN query instead of 2 sequential remote DB round-trips.
    row = db.execute(
        select(models.User, models.UserSession.expires_at, models.UserSession.id)
        .join(models.UserSession, models.UserSession.user_id == models.User.id)
        .where(models.UserSession.token_hash == token_hash)
    ).first()
    if row is None:
        return None

    user, expires_at, session_id = row
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    if expires_at <= datetime.now(timezone.utc):
        expired = db.get(models.UserSession, session_id)
        if expired is not None:
            db.delete(expired)
            db.commit()
        _cache_delete(token_hash)
        return None

    _cache_put(token_hash, expires_at, user)
    return user


def get_current_user(
    user: models.User | None = Depends(get_optional_user),
) -> models.User:
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required. Please sign in.",
        )
    return user


# --- Google OAuth 2.0 Helpers ---


def get_google_oauth_config() -> dict[str, str] | None:
    client_id = os.getenv("GOOGLE_CLIENT_ID", "").strip()
    client_secret = os.getenv("GOOGLE_CLIENT_SECRET", "").strip()
    redirect_uri = os.getenv("GOOGLE_REDIRECT_URI", "").strip()
    if not client_id or not client_secret:
        return None
    return {
        "client_id": client_id,
        "client_secret": client_secret,
        "redirect_uri": redirect_uri,
    }


def is_google_auth_configured() -> bool:
    return get_google_oauth_config() is not None


def resolve_google_redirect_uri(request: Request, config: dict[str, str]) -> str:
    if config.get("redirect_uri"):
        return config["redirect_uri"]
    return str(request.url_for("google_oauth_callback"))


def build_google_authorization_url(
    client_id: str, redirect_uri: str, state: str
) -> str:
    params = {
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": "openid email profile",
        "state": state,
        "access_type": "online",
        "prompt": "select_account",
    }
    return f"{GOOGLE_AUTH_URL}?{urlencode(params)}"


def set_oauth_state_cookie(response: Response, state: str) -> None:
    response.set_cookie(
        key=OAUTH_STATE_COOKIE_NAME,
        value=state,
        max_age=600,
        httponly=True,
        samesite="lax",
        secure=COOKIE_SECURE,
        path="/",
    )


def clear_oauth_state_cookie(response: Response) -> None:
    response.delete_cookie(key=OAUTH_STATE_COOKIE_NAME, path="/", samesite="lax")


async def exchange_google_code_for_email(
    code: str, redirect_uri: str, config: dict[str, str]
) -> str:
    """Exchange Google authorization code and return the verified email address."""
    async with httpx.AsyncClient(timeout=10) as client:
        token_resp = await client.post(
            GOOGLE_TOKEN_URL,
            data={
                "code": code,
                "client_id": config["client_id"],
                "client_secret": config["client_secret"],
                "redirect_uri": redirect_uri,
                "grant_type": "authorization_code",
            },
        )
        token_resp.raise_for_status()
        access_token = token_resp.json().get("access_token")
        if not access_token:
            raise ValueError("Google did not return an access token")

        userinfo_resp = await client.get(
            GOOGLE_USERINFO_URL,
            headers={"Authorization": f"Bearer {access_token}"},
        )
        userinfo_resp.raise_for_status()
        info = userinfo_resp.json()

    email = info.get("email")
    if not email or not info.get("email_verified"):
        raise ValueError("Google account email is missing or not verified")
    return normalize_email(email)


def get_or_create_oauth_user(db: Session, email: str) -> models.User:
    """Find an existing user by verified email or create a new passwordless OAuth account."""
    normalized = normalize_email(email)
    user = db.scalar(select(models.User).where(models.User.email == normalized))
    if user is not None:
        return user
    random_pw = secrets.token_urlsafe(32)
    user = models.User(email=normalized, password_hash=hash_password(random_pw))
    db.add(user)
    db.commit()
    db.refresh(user)
    return user
