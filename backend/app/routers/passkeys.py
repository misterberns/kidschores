"""Passkeys: sign in with a fingerprint, a face or the device's screen lock.

A passkey belongs to ONE web address, so it is switched on by naming that address in
PASSKEY_ORIGIN. Passwords and Google sign-in keep working next to it.

- Adding one asks who you are again. Otherwise anyone holding an unlocked phone (a
  child, say) could add their own finger to a parent's account.
- The browser is asked for a passkey it can find by itself, so signing in needs no
  email address and the server never says which accounts exist.
- Every challenge works once, for five minutes, and only for what it was made for.
"""
import json
import logging
import secrets
import threading
import time
from datetime import datetime, timezone
from typing import List, Optional
from urllib.parse import urlsplit

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, Field
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from webauthn import (
    generate_authentication_options,
    generate_registration_options,
    options_to_json,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url
from webauthn.helpers.exceptions import WebAuthnException
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from ..config import settings
from ..database import get_db
from ..deps import bearer_scheme, get_user_kid, require_auth
from ..models import Parent, Passkey, User
from ..security import create_access_token, create_refresh_token, decode_token, verify_password, verify_pin
from ..services.email_service import email_service
from .auth import (
    TokenResponse,
    _check_email_rate_limit,
    _check_rate_limit,
    _clear_email_failures,
    _login_attempts,
    _record_email_failure,
    _token_payload,
)

logger = logging.getLogger(__name__)
router = APIRouter()

MAX_PER_USER = 10
RECENT_GOOGLE_SECONDS = 5 * 60
CHALLENGE_SECONDS = 5 * 60
MAX_CHALLENGES = 1000
MAX_CHALLENGES_EACH = 20  # per visitor, so one cannot push out everybody else's

# challenge -> (purpose, user id or None, expires, who asked). One server process, so
# memory is enough; a restart only means tapping the button again.
_challenges: dict[str, tuple[str, Optional[str], float, str]] = {}
_challenges_lock = threading.Lock()


def _new_challenge(purpose: str, user_id: Optional[str] = None, asker: str = "") -> bytes:
    now = time.time()
    asker = user_id or asker
    challenge = secrets.token_bytes(32)
    with _challenges_lock:
        for key in [k for k, v in _challenges.items() if v[2] < now]:
            del _challenges[key]
        theirs = [k for k, v in _challenges.items() if v[3] == asker]
        for key in theirs[: max(0, len(theirs) - MAX_CHALLENGES_EACH + 1)]:  # oldest first
            del _challenges[key]
        # Adding a device needed a password, so only anonymous ones ever make room.
        anonymous = [k for k, v in _challenges.items() if v[0] == "login"]
        for key in anonymous[: max(0, len(_challenges) - MAX_CHALLENGES + 1)]:
            del _challenges[key]
        _challenges[bytes_to_base64url(challenge)] = (purpose, user_id, now + CHALLENGE_SECONDS, asker)
    return challenge


def _take_challenge(credential: dict, purpose: str, user_id: Optional[str] = None) -> bytes:
    """The challenge this answer belongs to. Using it, rightly or wrongly, ends it."""
    try:
        client_data = json.loads(base64url_to_bytes(credential["response"]["clientDataJSON"]))
        key = client_data["challenge"]
        with _challenges_lock:
            known = _challenges.pop(key, None)
    except (KeyError, TypeError, ValueError):
        known = None
    if known is None or known[0] != purpose or known[1] != user_id or known[2] < time.time():
        raise HTTPException(status_code=400, detail="That took too long. Please try again.")
    return base64url_to_bytes(key)


def _origin() -> str:
    """The configured address, or "" when passkeys are off."""
    origin = (settings.passkey_origin or "").strip().rstrip("/")
    parts = urlsplit(origin)
    secure = parts.scheme == "https" or (parts.scheme == "http" and parts.hostname == "localhost")
    return origin if secure and parts.hostname and not parts.path else ""


def _require_on() -> tuple[str, str]:
    origin = _origin()
    if not origin:
        raise HTTPException(status_code=404, detail="Passkeys are not set up on this server")
    return origin, urlsplit(origin).hostname or ""


async def require_session(
    user: User = Depends(require_auth),
    credentials: HTTPAuthorizationCredentials = Depends(bearer_scheme),
) -> User:
    """A person who signed in, not an API token: a token must not turn into a sign-in."""
    if (decode_token(credentials.credentials) or {}).get("type") != "access":
        raise HTTPException(status_code=403, detail="Sign in to manage passkeys")
    return user


def _needs(db: Session, user: User) -> str:
    """How this account proves it is them: password, or Google (with the PIN, if set)."""
    if user.password_hash:
        return "password"
    parent = db.query(Parent).filter(Parent.user_id == user.id).first()
    return "google_pin" if parent and (parent.pin_hash or parent.pin) else "google"


def _recent_google(token: str) -> bool:
    return time.time() - (decode_token(token) or {}).get("google_at", 0) <= RECENT_GOOGLE_SECONDS


def _confirm_identity(db: Session, user: User, token: str, secret: str) -> None:
    need = _needs(db, user)
    if need != "password":
        if not _recent_google(token):
            raise HTTPException(status_code=400, detail="Sign in with Google again first")
        if need == "google":
            return
    _check_email_rate_limit(user.email)
    if need == "password":
        ok = verify_password(secret, user.password_hash)
    else:
        parent = db.query(Parent).filter(Parent.user_id == user.id).first()
        # An older PIN may still be unhashed until its first use (routers/parents.py).
        ok = verify_pin(secret, parent.pin_hash) if parent.pin_hash else secrets.compare_digest(secret.encode(), parent.pin.encode())
    if not ok:
        _record_email_failure(user.email)
        raise HTTPException(status_code=400, detail="Wrong password" if need == "password" else "Wrong PIN")
    _clear_email_failures(user.email)


class PasskeyItem(BaseModel):
    id: str
    name: str
    created_at: datetime
    last_used: Optional[datetime] = None

    class Config:
        from_attributes = True


class PasskeyList(BaseModel):
    passkeys: List[PasskeyItem]
    needs: str  # "password", "google" or "google_pin"
    google_recent: bool  # signed in with Google just now, so no need to do it again


class RegisterOptionsRequest(BaseModel):
    secret: str = Field("", max_length=200)  # the password, or the PIN


class RegisterVerifyRequest(BaseModel):
    credential: dict
    name: str = Field("This device", min_length=1, max_length=60)


class LoginVerifyRequest(BaseModel):
    credential: dict


@router.get("/config")
def config():
    """Where passkeys work, so the sign-in page only offers them there."""
    return {"origin": _origin() or None}


@router.get("", response_model=PasskeyList)
def list_passkeys(
    db: Session = Depends(get_db),
    user: User = Depends(require_session),
    credentials: HTTPAuthorizationCredentials = Depends(bearer_scheme),
):
    rows = db.query(Passkey).filter(Passkey.user_id == user.id).order_by(Passkey.created_at).all()
    return PasskeyList(
        passkeys=[PasskeyItem.model_validate(r) for r in rows],
        needs=_needs(db, user),
        google_recent=_recent_google(credentials.credentials),
    )


@router.post("/register/options")
def register_options(
    request: RegisterOptionsRequest,
    db: Session = Depends(get_db),
    user: User = Depends(require_session),
    credentials: HTTPAuthorizationCredentials = Depends(bearer_scheme),
):
    _, rp_id = _require_on()
    _confirm_identity(db, user, credentials.credentials, request.secret)
    mine = db.query(Passkey).filter(Passkey.user_id == user.id).all()
    if len(mine) >= MAX_PER_USER:
        raise HTTPException(status_code=400, detail=f"You can have up to {MAX_PER_USER} devices. Remove one first.")
    options = generate_registration_options(
        rp_id=rp_id,
        rp_name="KidsChores",
        user_id=user.id.encode(),
        user_name=user.email,
        user_display_name=user.display_name,
        challenge=_new_challenge("register", user.id),
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.REQUIRED,
            user_verification=UserVerificationRequirement.REQUIRED,
        ),
        exclude_credentials=[PublicKeyCredentialDescriptor(id=base64url_to_bytes(p.credential_id)) for p in mine],
    )
    return json.loads(options_to_json(options))


@router.post("/register/verify", response_model=PasskeyItem)
def register_verify(
    request: RegisterVerifyRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    user: User = Depends(require_session),
):
    origin, rp_id = _require_on()
    challenge = _take_challenge(request.credential, "register", user.id)
    try:
        done = verify_registration_response(
            credential=request.credential,
            expected_challenge=challenge,
            expected_rp_id=rp_id,
            expected_origin=origin,
            require_user_verification=True,
        )
    except (WebAuthnException, ValueError, KeyError, TypeError) as e:
        logger.warning("Passkey registration refused: %s", type(e).__name__)
        raise HTTPException(status_code=400, detail="This device's answer could not be checked. Please try again.")
    row = Passkey(
        user_id=user.id,
        credential_id=bytes_to_base64url(done.credential_id),
        public_key=bytes_to_base64url(done.credential_public_key),
        sign_count=done.sign_count,
        name=request.name.strip() or "This device",
    )
    db.add(row)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=400, detail="This device is already set up")
    background_tasks.add_task(email_service.send_passkey_added_email, user.email, user.display_name, row.name)
    return PasskeyItem.model_validate(row)


@router.delete("/{passkey_id}")
def remove_passkey(passkey_id: str, db: Session = Depends(get_db), user: User = Depends(require_session)):
    row = db.query(Passkey).filter(Passkey.id == passkey_id, Passkey.user_id == user.id).first()
    if not row:
        raise HTTPException(status_code=404, detail="Device not found")
    db.delete(row)
    db.commit()
    return {"message": "Device removed"}


@router.post("/login/options")
def login_options(req: Request):
    _, rp_id = _require_on()
    options = generate_authentication_options(
        rp_id=rp_id,
        challenge=_new_challenge("login", asker=req.client.host if req.client else "unknown"),
        user_verification=UserVerificationRequirement.REQUIRED,
    )
    return json.loads(options_to_json(options))


@router.post("/login/verify", response_model=TokenResponse)
def login_verify(request: LoginVerifyRequest, req: Request, db: Session = Depends(get_db)):
    origin, rp_id = _require_on()
    # Its own counter: mistyped passwords must not block a passkey, or the reverse.
    counter = f"passkey:{req.client.host if req.client else 'unknown'}"
    _check_rate_limit(counter)
    challenge = _take_challenge(request.credential, "login")

    row = db.query(Passkey).filter(Passkey.credential_id == str(request.credential.get("id"))).first()
    user = db.query(User).filter(User.id == row.user_id).first() if row else None
    if not row or not user:
        raise HTTPException(status_code=401, detail="This device is no longer set up. Use your password.")
    try:
        handle = request.credential["response"].get("userHandle")
        if handle and base64url_to_bytes(handle) != user.id.encode():
            raise ValueError("user handle")
        done = verify_authentication_response(
            credential=request.credential,
            expected_challenge=challenge,
            expected_rp_id=rp_id,
            expected_origin=origin,
            credential_public_key=base64url_to_bytes(row.public_key),
            credential_current_sign_count=row.sign_count,
            require_user_verification=True,
        )
    except (WebAuthnException, ValueError, KeyError, TypeError) as e:
        logger.warning("Passkey sign-in refused: %s", type(e).__name__)
        raise HTTPException(status_code=401, detail="That did not work. Try again, or use your password.")
    if not user.is_active:
        raise HTTPException(status_code=403, detail="Account is disabled")

    _login_attempts.pop(counter, None)  # a whole family can share one address
    now = datetime.now(timezone.utc)
    row.sign_count = done.new_sign_count
    row.last_used = now
    user.last_login = now
    db.commit()

    kid = get_user_kid(db, user)
    claims = _token_payload(user, role="kid" if kid else "parent", kid_id=kid.id if kid else None)
    return TokenResponse(access_token=create_access_token(claims), refresh_token=create_refresh_token(claims))
