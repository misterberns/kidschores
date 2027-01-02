"""Authentication endpoints."""
import logging
import time
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import List, Optional

logger = logging.getLogger(__name__)

import httpx
import jwt  # PyJWT — used for Google id_token audience inspection
from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, EmailStr
from sqlalchemy.orm import Session

from ..config import settings
from ..database import get_db
from ..deps import get_current_user, require_auth
from ..models import User, Parent, Kid, Passkey, PasswordResetToken, ParentInvitation, RevokedToken
from ..schemas import (
    PasswordResetRequest,
    PasswordResetVerify,
    PasswordResetResponse,
    PasswordResetTokenStatus,
    ParentInvitationAccept,
    ParentInvitationTokenStatus,
)
import hashlib
from ..security import (
    create_access_token,
    create_refresh_token,
    decode_token,
    hash_password,
    verify_password,
    hash_pin,
    verify_pin,
    needs_rehash,
    generate_reset_token,
    verify_reset_token,
)
from ..services.email_service import email_service


# --- Rate Limiting ---
# Simple in-memory rate limiter: {ip: [(timestamp, ...)]
_login_attempts: dict[str, list[float]] = defaultdict(list)
_RATE_LIMIT_MAX = 5  # max attempts
_RATE_LIMIT_WINDOW = 300  # 5 minutes

# Per-account (email) failed-login limiter. The IP limiter above is defeated when a
# reverse proxy forwards a spoofable X-Forwarded-For, so this account-scoped limiter is
# the real protection against brute-forcing a specific account.
_failed_logins_by_email: dict[str, list[float]] = defaultdict(list)
_EMAIL_RATE_LIMIT_MAX = 10  # max FAILED attempts per account
_EMAIL_RATE_LIMIT_WINDOW = 900  # 15 minutes


def _check_rate_limit(client_ip: str) -> None:
    """Raise 429 if too many login attempts from this IP."""
    now = time.time()
    # Prune old entries
    _login_attempts[client_ip] = [
        t for t in _login_attempts[client_ip] if now - t < _RATE_LIMIT_WINDOW
    ]
    if len(_login_attempts[client_ip]) >= _RATE_LIMIT_MAX:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many login attempts. Please try again in a few minutes."
        )
    _login_attempts[client_ip].append(now)


def _check_email_rate_limit(email: str) -> None:
    """Raise 429 if too many recent FAILED logins for this account."""
    now = time.time()
    _failed_logins_by_email[email] = [
        t for t in _failed_logins_by_email[email] if now - t < _EMAIL_RATE_LIMIT_WINDOW
    ]
    if len(_failed_logins_by_email[email]) >= _EMAIL_RATE_LIMIT_MAX:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many failed attempts for this account. Please try again later."
        )


def _record_email_failure(email: str) -> None:
    _failed_logins_by_email[email].append(time.time())


def _clear_email_failures(email: str) -> None:
    _failed_logins_by_email.pop(email, None)

router = APIRouter()


# --- Request/Response Schemas ---

class RegisterRequest(BaseModel):
    email: EmailStr
    password: str
    display_name: str
    pin: Optional[str] = None  # Optional 4-digit PIN


class LoginRequest(BaseModel):
    email: EmailStr
    password: str


class TokenResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"


class RefreshRequest(BaseModel):
    refresh_token: str


class GoogleAuthRequest(BaseModel):
    code: str  # Authorization code from Google


class UserResponse(BaseModel):
    id: str
    email: str
    display_name: str
    avatar_url: Optional[str]
    oauth_provider: Optional[str]
    is_active: bool
    created_at: datetime

    class Config:
        from_attributes = True


class KidSummary(BaseModel):
    id: str
    name: str
    points: float


class MeResponse(BaseModel):
    user: UserResponse
    parent: Optional[dict]  # Parent profile if exists
    kids: List[KidSummary]  # The whole family, or only itself for a kid session
    role: str = "parent"  # "parent" or "kid"
    kid_id: Optional[str] = None  # Set for kid sessions


class VerifyPinRequest(BaseModel):
    pin: str


class VerifyPinResponse(BaseModel):
    valid: bool


def _token_payload(user: User, role: Optional[str] = None, kid_id: Optional[str] = None) -> dict:
    """Base claims for a token pair.

    Always carries `tv` (the user's current token_version) so a later bump —
    password reset, "log out everywhere" — instantly invalidates the tokens.
    """
    data: dict = {"sub": user.id, "tv": user.token_version or 0}
    if role:
        data["role"] = role
    if kid_id:
        data["kid_id"] = kid_id
    return data


# --- Endpoints ---

def _signup_open(db: Session) -> bool:
    return settings.allow_signup or db.query(User).first() is None


def _check_signup_open(db: Session) -> None:
    if not _signup_open(db):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="New accounts are by invitation only. Ask a parent in your family to invite you.",
        )


@router.get("/signup")
def signup(db: Session = Depends(get_db)):
    """Whether the sign-in page should offer "Sign up"."""
    return {"open": _signup_open(db)}


@router.post("/register", response_model=TokenResponse)
async def register(request: RegisterRequest, db: Session = Depends(get_db)):
    """Register a new user account."""
    _check_signup_open(db)

    # Validate password strength
    if len(request.password) < 8:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Password must be at least 8 characters"
        )

    # Check if email already exists
    existing = db.query(User).filter(User.email == request.email.lower()).first()
    if existing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Email already registered"
        )

    # First registered user is automatically admin
    is_first_user = db.query(User).count() == 0

    # Create user
    user = User(
        email=request.email.lower(),
        password_hash=hash_password(request.password),
        display_name=request.display_name,
        is_admin=is_first_user,
    )
    db.add(user)
    db.flush()  # Get the ID

    # Create associated parent profile
    parent = Parent(
        name=request.display_name,
        user_id=user.id,
        pin_hash=hash_pin(request.pin) if request.pin else None,
    )
    db.add(parent)
    db.commit()

    # Generate tokens
    access_token = create_access_token(_token_payload(user))
    refresh_token = create_refresh_token(_token_payload(user))

    return TokenResponse(
        access_token=access_token,
        refresh_token=refresh_token,
    )


@router.post("/login", response_model=TokenResponse)
async def login(request: LoginRequest, req: Request, db: Session = Depends(get_db)):
    """Login with email and password."""
    client_ip = req.client.host if req.client else "unknown"
    _check_rate_limit(client_ip)
    email = request.email.lower()
    _check_email_rate_limit(email)

    user = db.query(User).filter(User.email == email).first()

    if not user or not user.password_hash:
        _record_email_failure(email)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password"
        )

    if not verify_password(request.password, user.password_hash):
        _record_email_failure(email)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password"
        )

    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account is disabled"
        )

    # Successful auth — clear the account's failed-attempt counter.
    _clear_email_failures(email)

    # Transparent rehash: upgrade SHA256 -> bcrypt on successful login
    if needs_rehash(user.password_hash):
        user.password_hash = hash_password(request.password)

    # Update last login
    user.last_login = datetime.now(timezone.utc)
    db.commit()

    # Generate tokens
    access_token = create_access_token(_token_payload(user))
    refresh_token = create_refresh_token(_token_payload(user))

    return TokenResponse(
        access_token=access_token,
        refresh_token=refresh_token,
    )


@router.post("/refresh", response_model=TokenResponse)
async def refresh(request: RefreshRequest, db: Session = Depends(get_db)):
    """Refresh access token using refresh token."""
    payload = decode_token(request.refresh_token)

    if not payload or payload.get("type") != "refresh":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid refresh token"
        )

    user_id = payload.get("sub")
    user = db.query(User).filter(User.id == user_id).first()

    if not user or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User not found or inactive"
        )

    # Session-revocation epoch: a token_version bump (password reset,
    # "log out everywhere") invalidates every outstanding token, refresh
    # included. Missing claim ≡ 0 keeps pre-v0.15.0 tokens working.
    if payload.get("tv", 0) != (user.token_version or 0):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token has been revoked"
        )

    # Per-device logout: POST /auth/logout denylists the refresh token's jti.
    # Legacy (pre-v0.15.0) tokens have no jti — accepted, and the rotation
    # below hands back a jti-carrying replacement. Deliberately NO
    # reuse-theft punishment: multi-tab clients share localStorage and a
    # simultaneous double-refresh race must not mass-logout the family.
    jti = payload.get("jti")
    if jti:
        revoked = db.query(RevokedToken).filter(RevokedToken.jti == jti).first()
        if revoked:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Token has been revoked"
            )
    else:
        logger.info("Rotating legacy jti-less refresh token for user %s", user.id)

    # Preserve role and kid_id claims from original token
    role = payload.get("role", "parent")
    kid_id = payload.get("kid_id")
    token_data = _token_payload(user, role=role, kid_id=kid_id)

    # Generate new tokens
    access_token = create_access_token(token_data)
    refresh_token = create_refresh_token(token_data)

    return TokenResponse(
        access_token=access_token,
        refresh_token=refresh_token,
    )


@router.post("/google", response_model=TokenResponse)
async def google_auth(request: GoogleAuthRequest, db: Session = Depends(get_db)):
    """Exchange Google authorization code for tokens."""
    if not settings.google_client_id or not settings.google_client_secret:
        raise HTTPException(
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            detail="Google OAuth not configured"
        )

    # Exchange code for Google tokens
    async with httpx.AsyncClient() as client:
        token_response = await client.post(
            "https://oauth2.googleapis.com/token",
            data={
                "code": request.code,
                "client_id": settings.google_client_id,
                "client_secret": settings.google_client_secret,
                "redirect_uri": settings.google_redirect_uri,
                "grant_type": "authorization_code",
            },
        )

    if token_response.status_code != 200:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Failed to exchange Google authorization code"
        )

    token_data = token_response.json()
    google_access_token = token_data.get("access_token")

    # Get user info from Google
    async with httpx.AsyncClient() as client:
        userinfo_response = await client.get(
            "https://www.googleapis.com/oauth2/v2/userinfo",
            headers={"Authorization": f"Bearer {google_access_token}"},
        )

    if userinfo_response.status_code != 200:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Failed to get user info from Google"
        )

    google_user = userinfo_response.json()

    # Hardening (2026-07): require a VERIFIED Google email, and when the token
    # response carries an id_token, enforce its audience. token_data came from
    # Google's token endpoint over TLS using OUR client_secret, so the id_token
    # is authentic without a signature check — but an authorization code minted
    # for a DIFFERENT client must not authenticate here.
    id_token = token_data.get("id_token")
    if id_token:
        try:
            id_claims = jwt.decode(id_token, options={"verify_signature": False})
        except jwt.PyJWTError:
            id_claims = {}
        if id_claims.get("aud") != settings.google_client_id:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Google token audience mismatch",
            )
    if google_user.get("verified_email") is not True:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Google account email is not verified",
        )

    google_id = google_user.get("id")
    email = google_user.get("email", "").lower()
    name = google_user.get("name", email.split("@")[0])
    picture = google_user.get("picture")

    # Check if this Google email belongs to a kid (kid sign-in flow)
    kid = db.query(Kid).filter(Kid.google_email == email).first()
    if kid:
        # Store Google ID on first sign-in
        kid.google_id = google_id

        # Find or create User for this kid
        if kid.user_id:
            user = db.query(User).filter(User.id == kid.user_id).first()
        else:
            user = User(
                email=email,
                display_name=kid.name,
                oauth_provider="google",
                oauth_id=google_id,
                avatar_url=picture,
            )
            db.add(user)
            db.flush()
            kid.user_id = user.id

        user.oauth_provider = "google"
        user.oauth_id = google_id
        user.avatar_url = picture
        user.last_login = datetime.now(timezone.utc)
        db.commit()

        # JWT with kid role
        access_token = create_access_token(_token_payload(user, role="kid", kid_id=kid.id) | {"google_at": int(time.time())})
        refresh_token = create_refresh_token(_token_payload(user, role="kid", kid_id=kid.id))
        return TokenResponse(access_token=access_token, refresh_token=refresh_token)

    # Parent sign-in flow: find or create user
    user = db.query(User).filter(
        (User.oauth_provider == "google") & (User.oauth_id == google_id)
    ).first()

    if not user:
        # Check if email exists (link accounts)
        user = db.query(User).filter(User.email == email).first()
        if user:
            # Link Google to existing account
            user.oauth_provider = "google"
            user.oauth_id = google_id
            user.avatar_url = picture
        else:
            _check_signup_open(db)
            # Create new user
            user = User(
                email=email,
                display_name=name,
                oauth_provider="google",
                oauth_id=google_id,
                avatar_url=picture,
            )
            db.add(user)
            db.flush()

            # Create parent profile
            parent = Parent(
                name=name,
                user_id=user.id,
            )
            db.add(parent)

    user.last_login = datetime.now(timezone.utc)
    db.commit()

    # Generate tokens with parent role
    # google_at: proof of a fresh Google sign-in, for adding a passkey. A refreshed
    # token does not carry it.
    access_token = create_access_token(_token_payload(user, role="parent") | {"google_at": int(time.time())})
    refresh_token = create_refresh_token(_token_payload(user, role="parent"))

    return TokenResponse(
        access_token=access_token,
        refresh_token=refresh_token,
    )


@router.get("/me", response_model=MeResponse)
async def get_me(user: User = Depends(require_auth), db: Session = Depends(get_db)):
    """Get current user profile with parent and kids."""
    # Check if this user is linked to a kid (kid session)
    kid = db.query(Kid).filter(Kid.user_id == user.id).first()
    if kid:
        return MeResponse(
            user=UserResponse.model_validate(user),
            parent=None,
            kids=[KidSummary(id=kid.id, name=kid.name, points=kid.points)],
            role="kid",
            kid_id=kid.id,
        )

    # Parent session: get parent profile
    parent = db.query(Parent).filter(Parent.user_id == user.id).first()

    # Every parent sees the whole family, the same as GET /api/kids. This used to
    # list only associated_kids, which nothing fills in for a parent who signed up,
    # so the "Who's using KidsChores?" screen said there were no kids.
    kids = [
        KidSummary(id=k.id, name=k.name, points=k.points or 0)
        for k in db.query(Kid).order_by(Kid.created_at.asc()).all()
    ]

    return MeResponse(
        user=UserResponse.model_validate(user),
        parent={
            "id": parent.id,
            "name": parent.name,
            "has_pin": bool(parent.pin_hash or parent.pin),
            "associated_kids": parent.associated_kids or [],
        } if parent else None,
        kids=kids,
        role="parent",
    )


@router.post("/verify-pin", response_model=VerifyPinResponse)
async def verify_pin_endpoint(
    request: VerifyPinRequest,
    user: User = Depends(require_auth),
    db: Session = Depends(get_db)
):
    """Verify parent PIN for protected actions."""
    parent = db.query(Parent).filter(Parent.user_id == user.id).first()

    if not parent:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Parent profile not found"
        )

    # Check hashed PIN first, fall back to legacy plaintext
    if parent.pin_hash:
        valid = verify_pin(request.pin, parent.pin_hash)
        # Rehash if using legacy SHA256
        if valid and needs_rehash(parent.pin_hash):
            parent.pin_hash = hash_pin(request.pin)
            db.commit()
    elif parent.pin:
        # Legacy plaintext comparison + migrate to hashed
        valid = request.pin == parent.pin
        if valid:
            parent.pin_hash = hash_pin(request.pin)
            parent.pin = None  # Remove plaintext
            db.commit()
    else:
        # No PIN set - always valid
        valid = True

    return VerifyPinResponse(valid=valid)


@router.post("/logout")
async def logout(request: RefreshRequest, db: Session = Depends(get_db)):
    """Log out this device: denylist the presented refresh token's jti.

    The refresh token itself is the credential (no access token required —
    the client may already have dropped it). Always returns success: logout
    is best-effort and must not leak token validity. The device's access
    token expires on its own short TTL.
    """
    payload = decode_token(request.refresh_token)
    if payload and payload.get("type") == "refresh":
        jti = payload.get("jti")
        exp = payload.get("exp")
        if jti and exp:
            already = db.query(RevokedToken).filter(RevokedToken.jti == jti).first()
            if not already:
                db.add(RevokedToken(
                    jti=jti,
                    user_id=payload.get("sub") or "",
                    expires_at=datetime.fromtimestamp(exp, tz=timezone.utc),
                ))
                db.commit()
    return {"message": "Logged out successfully"}


@router.post("/logout-all")
async def logout_all(db: Session = Depends(get_db), user: User = Depends(require_auth)):
    """Log out EVERYWHERE: bump the user's token_version.

    Every outstanding access + refresh token (all devices) carries the old
    `tv` claim and is rejected immediately — including the caller's own.
    """
    user.token_version = (user.token_version or 0) + 1
    db.commit()
    return {"message": "Logged out on all devices"}


# --- Password Reset Endpoints ---

@router.post("/forgot-password", response_model=PasswordResetResponse)
async def forgot_password(request: PasswordResetRequest, db: Session = Depends(get_db)):
    """
    Request a password reset email.

    Security measures:
    - Returns same response for valid/invalid emails (prevents enumeration)
    - Rate limited to 3 requests per email per hour
    - Invalidates previous reset tokens for the same user
    """
    email = request.email.lower().strip()

    # Always return success message (prevent user enumeration)
    success_message = "If an account with that email exists, you will receive a password reset link."

    # Look up user
    user = db.query(User).filter(User.email == email).first()

    if not user:
        # User doesn't exist - return success anyway to prevent enumeration
        return PasswordResetResponse(message=success_message)

    if not user.is_active:
        # Inactive account - return success anyway
        return PasswordResetResponse(message=success_message)

    # OAuth-only users can't reset password
    if not user.password_hash and user.oauth_provider:
        return PasswordResetResponse(message=success_message)

    # Check rate limiting: count recent tokens for this user
    one_hour_ago = datetime.now(timezone.utc) - timedelta(hours=1)
    recent_tokens = db.query(PasswordResetToken).filter(
        PasswordResetToken.user_id == user.id,
        PasswordResetToken.created_at > one_hour_ago,
    ).count()

    if recent_tokens >= settings.reset_rate_limit_per_hour:
        # Rate limited - still return success to prevent enumeration
        return PasswordResetResponse(message=success_message)

    # Invalidate any existing unused tokens for this user
    db.query(PasswordResetToken).filter(
        PasswordResetToken.user_id == user.id,
        PasswordResetToken.used_at.is_(None),
    ).delete()

    # Generate new reset token
    plain_token, token_hash = generate_reset_token()

    # Store hashed token in database
    reset_token = PasswordResetToken(
        user_id=user.id,
        token_hash=token_hash,
        expires_at=datetime.now(timezone.utc) + timedelta(minutes=settings.reset_token_expire_minutes),
    )
    db.add(reset_token)
    db.commit()

    # Build reset link using configured base URL
    reset_link = f"{settings.app_base_url}/reset-password?token={plain_token}"

    # Send email
    await email_service.send_password_reset_email(
        to_email=user.email,
        reset_link=reset_link,
        display_name=user.display_name,
    )

    return PasswordResetResponse(message=success_message)


@router.post("/reset-password", response_model=PasswordResetResponse)
async def reset_password(request: PasswordResetVerify, db: Session = Depends(get_db)):
    """
    Verify reset token and set new password.

    Security measures:
    - Token must be valid and not expired
    - Token is single-use (marked as used after successful reset)
    - Password must be at least 8 characters
    - User is NOT auto-logged in (must log in manually)
    - Confirmation email sent after successful reset
    """
    # Validate password length
    if len(request.new_password) < 8:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Password must be at least 8 characters"
        )

    # Find all unexpired, unused tokens
    now = datetime.now(timezone.utc)
    tokens = db.query(PasswordResetToken).filter(
        PasswordResetToken.expires_at > now,
        PasswordResetToken.used_at.is_(None),
    ).all()

    # Check each token (we store hash, so need to verify)
    valid_token = None
    for token in tokens:
        if verify_reset_token(request.token, token.token_hash):
            valid_token = token
            break

    if not valid_token:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or expired reset link. Please request a new password reset."
        )

    # Get the user
    user = db.query(User).filter(User.id == valid_token.user_id).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid reset link"
        )

    # Update password
    user.password_hash = hash_password(request.new_password)

    # Sign out ALL existing sessions (v0.15.0): a password reset must evict a
    # potentially-compromised session — every outstanding access + refresh
    # token carries the old `tv` claim and dies with this bump.
    user.token_version = (user.token_version or 0) + 1

    # A device somebody else added must not survive the reset either.
    db.query(Passkey).filter(Passkey.user_id == user.id).delete(synchronize_session=False)

    # Mark token as used
    valid_token.used_at = now

    db.commit()

    # Send confirmation email
    await email_service.send_password_changed_email(
        to_email=user.email,
        display_name=user.display_name,
    )

    return PasswordResetResponse(
        message="Password has been reset successfully. Please log in with your new password."
    )


@router.get("/verify-reset-token", response_model=PasswordResetTokenStatus)
async def verify_reset_token_endpoint(token: str, db: Session = Depends(get_db)):
    """
    Check if a password reset token is valid.

    Used by frontend to validate token before showing password form.
    """
    # Find all unexpired, unused tokens
    now = datetime.now(timezone.utc)
    tokens = db.query(PasswordResetToken).filter(
        PasswordResetToken.expires_at > now,
        PasswordResetToken.used_at.is_(None),
    ).all()

    # Check each token
    for reset_token in tokens:
        if verify_reset_token(token, reset_token.token_hash):
            # Get user email for display
            user = db.query(User).filter(User.id == reset_token.user_id).first()
            if user:
                # Mask email for privacy (show only first 2 chars and domain)
                email_parts = user.email.split("@")
                masked_email = email_parts[0][:2] + "***@" + email_parts[1]
                return PasswordResetTokenStatus(valid=True, email=masked_email)

    return PasswordResetTokenStatus(valid=False)


# --- Parent Invitation Endpoints ---

@router.get("/verify-invitation-token", response_model=ParentInvitationTokenStatus)
async def verify_invitation_token_endpoint(token: str, db: Session = Depends(get_db)):
    """
    Check if a parent invitation token is valid.

    Used by frontend to validate token before showing account setup form.
    """
    # Hash the provided token
    token_hash = hashlib.sha256(token.encode()).hexdigest()

    # Find matching invitation
    now = datetime.now(timezone.utc)
    invitation = db.query(ParentInvitation).filter(
        ParentInvitation.token_hash == token_hash,
        ParentInvitation.expires_at > now,
        ParentInvitation.is_consumed == False,
    ).first()

    if not invitation:
        return ParentInvitationTokenStatus(valid=False)

    # Get parent info
    parent = db.query(Parent).filter(Parent.id == invitation.parent_id).first()
    if not parent:
        return ParentInvitationTokenStatus(valid=False)

    return ParentInvitationTokenStatus(
        valid=True,
        email=invitation.email,
        parent_name=parent.name,
        expires_at=invitation.expires_at,
    )


@router.post("/accept-invitation", response_model=TokenResponse)
async def accept_invitation(
    request: ParentInvitationAccept,
    db: Session = Depends(get_db),
):
    """
    Accept a parent invitation and create user account.

    Security measures:
    - Token must be valid and not expired
    - Token is single-use (marked as consumed after successful acceptance)
    - Password must be at least 8 characters
    - Email from invitation is used (cannot be changed)
    - User is auto-logged in after successful account creation
    """
    # Validate password length
    if len(request.password) < 8:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Password must be at least 8 characters"
        )

    # Hash the provided token
    token_hash = hashlib.sha256(request.token.encode()).hexdigest()

    # Find matching invitation
    now = datetime.now(timezone.utc)
    invitation = db.query(ParentInvitation).filter(
        ParentInvitation.token_hash == token_hash,
        ParentInvitation.expires_at > now,
        ParentInvitation.is_consumed == False,
    ).first()

    if not invitation:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or expired invitation link. Please request a new invitation."
        )

    # Get the parent
    parent = db.query(Parent).filter(Parent.id == invitation.parent_id).first()
    if not parent:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid invitation link"
        )

    # Check if parent already has a linked user account
    if parent.user_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This parent already has an account"
        )

    # Check if email is already registered
    existing_user = db.query(User).filter(User.email == invitation.email.lower()).first()
    if existing_user:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="An account with this email already exists. Please log in instead."
        )

    # Create user account
    display_name = request.display_name if request.display_name else parent.name
    user = User(
        email=invitation.email.lower(),
        password_hash=hash_password(request.password),
        display_name=display_name,
    )
    db.add(user)
    db.flush()  # Get the user ID

    # Link user to parent
    parent.user_id = user.id

    # Mark invitation as consumed
    invitation.is_consumed = True
    invitation.consumed_at = now

    db.commit()

    # Generate tokens for auto-login
    access_token = create_access_token(_token_payload(user))
    refresh_token = create_refresh_token(_token_payload(user))

    return TokenResponse(
        access_token=access_token,
        refresh_token=refresh_token,
    )
