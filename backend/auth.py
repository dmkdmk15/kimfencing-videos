from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import secrets
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Optional
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import RedirectResponse

from backend.config import Settings
from backend.db.repository import FencingRepositoryProtocol
from backend.services.http_client import HttpTransportProtocol

logger = logging.getLogger(__name__)

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"

OAUTH_SCOPES = [
    "openid",
    "email",
    "profile",
    "https://www.googleapis.com/auth/photospicker.mediaitems.readonly",
    "https://www.googleapis.com/auth/gmail.send",
    "https://www.googleapis.com/auth/documents.readonly",
]

SESSION_COOKIE_NAME = "kf_session"
OAUTH_STATE_COOKIE_NAME = "kf_oauth_state"
FORBIDDEN_EMAIL_COOKIE_NAME = "kf_forbidden_email"


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    pad = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + pad)


def sign_cookie_payload(payload: dict[str, Any], secret: str) -> str:
    body = dict(payload)
    body["iat"] = int(time.time())
    raw = json.dumps(body, separators=(",", ":"), sort_keys=True).encode("utf-8")
    encoded = _b64url_encode(raw)
    sig = hmac.new(secret.encode("utf-8"), encoded.encode("ascii"), hashlib.sha256).digest()
    return f"{encoded}.{_b64url_encode(sig)}"


def verify_cookie_payload(token: Optional[str], secret: str, max_age_seconds: int) -> Optional[dict[str, Any]]:
    if not token or "." not in token:
        return None
    try:
        encoded, sig_part = token.split(".", 1)
        expected_sig = hmac.new(secret.encode("utf-8"), encoded.encode("ascii"), hashlib.sha256).digest()
        actual_sig = _b64url_decode(sig_part)
        if not hmac.compare_digest(expected_sig, actual_sig):
            return None
        payload = json.loads(_b64url_decode(encoded).decode("utf-8"))
        iat = int(payload.get("iat", 0))
        if max_age_seconds > 0 and (int(time.time()) - iat) > max_age_seconds:
            return None
        return payload
    except Exception:
        return None


def resolve_redirect_uri(request: Request, settings: Settings) -> str:
    if settings.google_redirect_uri:
        return settings.google_redirect_uri
    forwarded_proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip()
    scheme = forwarded_proto or request.url.scheme or "http"
    forwarded_host = request.headers.get("x-forwarded-host", "").split(",")[0].strip()
    host = forwarded_host or request.headers.get("host", "") or request.url.netloc
    return f"{scheme}://{host}/api/auth/callback"


def is_https_request(request: Request, settings: Settings) -> bool:
    if settings.cookie_secure_override is not None:
        return settings.cookie_secure_override
    proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    return (proto or request.url.scheme.lower()) == "https"


def _parse_iso_dt(value: Optional[str]) -> Optional[datetime]:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except ValueError:
        return None


async def ensure_fresh_access_token(
    *,
    repo: FencingRepositoryProtocol,
    user_session: dict[str, Any],
    settings: Settings,
    http_client: HttpTransportProtocol,
) -> str:
    expires_at = _parse_iso_dt(user_session.get("token_expires_at"))
    now = datetime.now(timezone.utc)
    if expires_at and expires_at > (now + timedelta(minutes=5)):
        return user_session["access_token"]

    refresh_token = user_session.get("refresh_token")
    if not refresh_token or not settings.google_client_id or not settings.google_client_secret:
        return user_session["access_token"]

    resp = await http_client.request(
        "POST",
        GOOGLE_TOKEN_URL,
        form_data={
            "client_id": settings.google_client_id,
            "client_secret": settings.google_client_secret,
            "refresh_token": refresh_token,
            "grant_type": "refresh_token",
        },
        timeout=20.0,
    )
    if resp.status >= 400:
        return user_session["access_token"]

    token_data = resp.json()
    new_access_token = token_data.get("access_token")
    if not new_access_token:
        return user_session["access_token"]

    expires_in = int(token_data.get("expires_in", 3600))
    new_expiry = (now + timedelta(seconds=expires_in)).replace(microsecond=0).isoformat()
    new_refresh = token_data.get("refresh_token")
    repo.update_user_session_tokens(
        user_session["id"],
        access_token=new_access_token,
        token_expires_at=new_expiry,
        refresh_token=new_refresh,
    )
    user_session["access_token"] = new_access_token
    user_session["token_expires_at"] = new_expiry
    return new_access_token


def get_settings(request: Request) -> Settings:
    return request.app.state.settings


def get_repo(request: Request) -> FencingRepositoryProtocol:
    return request.app.state.repo


def get_http_client(request: Request) -> HttpTransportProtocol:
    return request.app.state.http_client


def require_family_user(
    request: Request,
    settings: Settings = Depends(get_settings),
    repo: FencingRepositoryProtocol = Depends(get_repo),
) -> dict[str, Any]:
    forbidden_cookie = request.cookies.get(FORBIDDEN_EMAIL_COOKIE_NAME)
    if forbidden_cookie:
        forbidden_payload = verify_cookie_payload(
            forbidden_cookie,
            settings.session_secret_key,
            settings.oauth_state_ttl_seconds,
        )
        if forbidden_payload and forbidden_payload.get("email"):
            raise HTTPException(
                status_code=403,
                detail={
                    "code": "FORBIDDEN_EMAIL",
                    "message": "This Google account is not on the ALLOWED_EMAILS family allowlist.",
                    "email": forbidden_payload["email"],
                },
            )

    raw_session_cookie = request.cookies.get(SESSION_COOKIE_NAME)
    cookie_data = verify_cookie_payload(
        raw_session_cookie,
        settings.session_secret_key,
        settings.session_ttl_seconds,
    )
    if not cookie_data or not cookie_data.get("sid"):
        if raw_session_cookie:
            logger.warning("Auth rejected: invalid or expired kf_session cookie signature.")
        raise HTTPException(status_code=401, detail="Authentication required.")

    user_session = repo.get_user_session(cookie_data["sid"])
    if not user_session:
        gcs_sync = getattr(request.app.state, "gcs_sync", None)
        if gcs_sync is not None:
            try:
                if gcs_sync.download_if_exists():
                    user_session = repo.get_user_session(cookie_data["sid"])
            except Exception as exc:
                logger.warning("GCS snapshot reload during session lookup failed: %s", exc)
    if not user_session:
        logger.warning("Auth rejected: validly signed session not found in DB.")
        raise HTTPException(status_code=401, detail="Session expired. Please sign in again.")

    expires_at = _parse_iso_dt(user_session.get("expires_at"))
    if expires_at and expires_at <= datetime.now(timezone.utc):
        repo.delete_user_session(user_session["id"])
        logger.warning("Auth rejected: session expired for %s.", user_session.get("email"))
        raise HTTPException(status_code=401, detail="Session expired. Please sign in again.")

    email = (user_session.get("email") or "").strip().lower()
    if not settings.allowed_emails or email not in settings.allowed_emails:
        repo.delete_user_session(user_session["id"])
        raise HTTPException(
            status_code=403,
            detail={
                "code": "FORBIDDEN_EMAIL",
                "message": "This Google account is not on the ALLOWED_EMAILS family allowlist.",
                "email": email,
            },
        )
    return user_session


router = APIRouter(prefix="/api/auth", tags=["auth"])


@router.get("/login")
async def auth_login(
    request: Request,
    settings: Settings = Depends(get_settings),
) -> RedirectResponse:
    if not settings.google_client_id or not settings.google_client_secret:
        raise HTTPException(
            status_code=500,
            detail="Google OAuth is not configured (missing GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).",
        )
    state_nonce = secrets.token_urlsafe(24)
    signed_state = sign_cookie_payload({"nonce": state_nonce}, settings.session_secret_key)
    redirect_uri = resolve_redirect_uri(request, settings)
    params = {
        "client_id": settings.google_client_id,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": " ".join(OAUTH_SCOPES),
        "access_type": "offline",
        "include_granted_scopes": "true",
        "prompt": "consent",
        "state": state_nonce,
    }
    target_url = f"{GOOGLE_AUTH_URL}?{urlencode(params)}"
    resp = RedirectResponse(url=target_url, status_code=302)
    secure = is_https_request(request, settings)
    resp.set_cookie(
        key=OAUTH_STATE_COOKIE_NAME,
        value=signed_state,
        max_age=settings.oauth_state_ttl_seconds,
        httponly=True,
        samesite="lax",
        secure=secure,
        path="/",
    )
    resp.delete_cookie(FORBIDDEN_EMAIL_COOKIE_NAME, path="/")
    return resp


@router.get("/callback")
async def auth_callback(
    request: Request,
    code: Optional[str] = None,
    state: Optional[str] = None,
    error: Optional[str] = None,
    settings: Settings = Depends(get_settings),
    repo: FencingRepositoryProtocol = Depends(get_repo),
    http_client: HttpTransportProtocol = Depends(get_http_client),
) -> RedirectResponse:
    if error:
        resp = RedirectResponse(url=f"/?auth_error={error}", status_code=302)
        resp.delete_cookie(OAUTH_STATE_COOKIE_NAME, path="/")
        return resp

    if not code or not state:
        raise HTTPException(status_code=400, detail="Missing OAuth code or state.")

    state_cookie = request.cookies.get(OAUTH_STATE_COOKIE_NAME)
    parsed_state = verify_cookie_payload(
        state_cookie,
        settings.session_secret_key,
        settings.oauth_state_ttl_seconds,
    )
    if not parsed_state or not secrets.compare_digest(str(parsed_state.get("nonce", "")), state):
        raise HTTPException(status_code=400, detail="Invalid or expired OAuth state.")

    redirect_uri = resolve_redirect_uri(request, settings)
    token_resp = await http_client.request(
        "POST",
        GOOGLE_TOKEN_URL,
        form_data={
            "code": code,
            "client_id": settings.google_client_id,
            "client_secret": settings.google_client_secret,
            "redirect_uri": redirect_uri,
            "grant_type": "authorization_code",
        },
        timeout=20.0,
    )
    if token_resp.status >= 400:
        raise HTTPException(status_code=502, detail="Failed to exchange Google OAuth authorization code.")

    token_data = token_resp.json()
    access_token = token_data.get("access_token")
    if not access_token:
        raise HTTPException(status_code=502, detail="Google OAuth token response missing access_token.")

    userinfo_resp = await http_client.request(
        "GET",
        GOOGLE_USERINFO_URL,
        headers={"Authorization": f"Bearer {access_token}"},
        timeout=15.0,
    )
    if userinfo_resp.status >= 400:
        raise HTTPException(status_code=502, detail="Failed to fetch Google user profile.")

    userinfo = userinfo_resp.json()
    email = (userinfo.get("email") or "").strip().lower()
    verified = userinfo.get("email_verified", True)
    name = (userinfo.get("name") or email or "Family Member").strip()
    picture = (userinfo.get("picture") or "").strip()

    secure = is_https_request(request, settings)

    # Strict ALLOWED_EMAILS enforcement (fail closed if empty or not listed)
    if not email or not verified or not settings.allowed_emails or email not in settings.allowed_emails:
        resp = RedirectResponse(url="/forbidden", status_code=302)
        resp.delete_cookie(SESSION_COOKIE_NAME, path="/")
        resp.delete_cookie(OAUTH_STATE_COOKIE_NAME, path="/")
        forbidden_token = sign_cookie_payload({"email": email or "unknown"}, settings.session_secret_key)
        resp.set_cookie(
            key=FORBIDDEN_EMAIL_COOKIE_NAME,
            value=forbidden_token,
            max_age=settings.oauth_state_ttl_seconds,
            httponly=True,
            samesite="lax",
            secure=secure,
            path="/",
        )
        return resp

    now = datetime.now(timezone.utc)
    expires_in = int(token_data.get("expires_in", 3600))
    token_expires_at = (now + timedelta(seconds=expires_in)).replace(microsecond=0).isoformat()
    session_expires_at = (now + timedelta(seconds=settings.session_ttl_seconds)).replace(microsecond=0).isoformat()
    session_id = secrets.token_urlsafe(32)

    repo.create_user_session(
        session_id=session_id,
        email=email,
        name=name,
        picture=picture,
        access_token=access_token,
        refresh_token=token_data.get("refresh_token"),
        token_expires_at=token_expires_at,
        scopes=token_data.get("scope", " ".join(OAUTH_SCOPES)),
        expires_at=session_expires_at,
    )
    gcs_sync = getattr(request.app.state, "gcs_sync", None)
    if gcs_sync is not None:
        gcs_sync.flush(force=True)

    signed_session = sign_cookie_payload({"sid": session_id}, settings.session_secret_key)
    resp = RedirectResponse(url="/", status_code=302)
    resp.delete_cookie(OAUTH_STATE_COOKIE_NAME, path="/")
    resp.delete_cookie(FORBIDDEN_EMAIL_COOKIE_NAME, path="/")
    resp.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=signed_session,
        max_age=settings.session_ttl_seconds,
        httponly=True,
        samesite="lax",
        secure=secure,
        path="/",
    )
    return resp


@router.get("/me")
async def auth_me(
    user_session: dict[str, Any] = Depends(require_family_user),
) -> dict[str, Any]:
    scopes = user_session.get("scopes", "")
    return {
        "email": user_session["email"],
        "name": user_session["name"],
        "picture": user_session.get("picture", ""),
        "has_picker_scope": "photospicker.mediaitems.readonly" in scopes,
        "has_docs_scope": "documents.readonly" in scopes,
    }


@router.post("/logout")
async def auth_logout(
    request: Request,
    settings: Settings = Depends(get_settings),
    repo: FencingRepositoryProtocol = Depends(get_repo),
) -> dict[str, bool]:
    raw_cookie = request.cookies.get(SESSION_COOKIE_NAME)
    cookie_data = verify_cookie_payload(
        raw_cookie,
        settings.session_secret_key,
        settings.session_ttl_seconds,
    )
    if cookie_data and cookie_data.get("sid"):
        repo.delete_user_session(cookie_data["sid"])

    from fastapi.responses import JSONResponse

    response = JSONResponse({"ok": True})
    response.delete_cookie(SESSION_COOKIE_NAME, path="/")
    response.delete_cookie(OAUTH_STATE_COOKIE_NAME, path="/")
    response.delete_cookie(FORBIDDEN_EMAIL_COOKIE_NAME, path="/")
    return response  # type: ignore[return-value]
