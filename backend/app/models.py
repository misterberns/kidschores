"""SQLAlchemy models for KidsChores standalone app."""
from datetime import datetime, timezone
from typing import Optional
import uuid

from sqlalchemy import Boolean, Column, DateTime, Float, ForeignKey, Integer, String, Text, JSON
from sqlalchemy.ext.declarative import declarative_base
from sqlalchemy.orm import relationship

Base = declarative_base()


def generate_uuid():
    return str(uuid.uuid4())


class User(Base):
    """User account model for authentication."""
    __tablename__ = "users"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    email = Column(String(255), unique=True, nullable=False, index=True)
    password_hash = Column(String(255), nullable=True)  # Null for OAuth-only users
    display_name = Column(String(100), nullable=False)

    # OAuth fields
    oauth_provider = Column(String(50), nullable=True)  # 'google' or null
    oauth_id = Column(String(255), nullable=True)  # External provider user ID
    avatar_url = Column(String(500), nullable=True)

    # Account status
    is_active = Column(Boolean, default=True)
    is_admin = Column(Boolean, default=False)  # For future admin features

    # Session revocation epoch (v0.15.0): every JWT carries a `tv` claim minted
    # from this value; bumping it (password reset, "log out everywhere")
    # instantly invalidates ALL of the user's outstanding tokens. Checked for
    # free in get_current_user — the user row is already loaded per request.
    token_version = Column(Integer, nullable=False, default=0, server_default="0")

    # Timestamps
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    last_login = Column(DateTime, nullable=True)

    # Relationships
    parent = relationship("Parent", back_populates="user", uselist=False)
    api_tokens = relationship("ApiToken", back_populates="user")
    reset_tokens = relationship("PasswordResetToken", back_populates="user")


class RevokedToken(Base):
    """Denylisted refresh-token jti (v0.15.0 real logout).

    Rows are written by POST /auth/logout (per-device revocation) and checked
    ONLY at /auth/refresh — never on the per-request access path, so steady
    request cost is unchanged. `expires_at` mirrors the token's own exp so the
    daily purge job can drop rows that could no longer authenticate anyway.
    """
    __tablename__ = "revoked_tokens"

    jti = Column(String(36), primary_key=True)
    user_id = Column(String(36), ForeignKey("users.id"), nullable=False, index=True)
    revoked_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    expires_at = Column(DateTime, nullable=False, index=True)


class Passkey(Base):
    """A device that signs in with a fingerprint, a face or its screen lock.

    Only the public key is here; the secret half never leaves the device.
    """
    __tablename__ = "passkeys"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    user_id = Column(String(36), ForeignKey("users.id"), nullable=False, index=True)
    credential_id = Column(String(1400), nullable=False, unique=True)  # base64url
    public_key = Column(Text, nullable=False)  # base64url
    sign_count = Column(Integer, nullable=False, default=0)
    name = Column(String(60), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    last_used = Column(DateTime, nullable=True)


class PasswordResetToken(Base):
    """Password reset token for secure password recovery."""
    __tablename__ = "password_reset_tokens"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    user_id = Column(String(36), ForeignKey("users.id"), nullable=False)
    token_hash = Column(String(64), nullable=False)  # SHA256 hash of token
    expires_at = Column(DateTime, nullable=False)
    used_at = Column(DateTime, nullable=True)  # Set when token is used
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    # Relationships
    user = relationship("User", back_populates="reset_tokens")


class ParentInvitation(Base):
    """Parent invitation token for email-based onboarding."""
    __tablename__ = "parent_invitations"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    email = Column(String(255), nullable=False, index=True)
    token_hash = Column(String(64), nullable=False, unique=True)  # SHA256 hash of token
    parent_id = Column(String(36), ForeignKey("parents.id"), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    expires_at = Column(DateTime, nullable=False)
    is_consumed = Column(Boolean, default=False)
    consumed_at = Column(DateTime, nullable=True)

    # Relationships
    parent = relationship("Parent", back_populates="invitation")


class ApiToken(Base):
    """API token for external integrations (e.g., Home Assistant)."""
    __tablename__ = "api_tokens"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    user_id = Column(String(36), ForeignKey("users.id"), nullable=False)

    name = Column(String(100), nullable=False)  # e.g., "Home Assistant"
    token_hash = Column(String(255), nullable=False)  # bcrypt hash
    token_prefix = Column(String(12), nullable=False)  # For display (e.g., "kc_abc123...")

    # Scopes for fine-grained permissions (future use)
    scopes = Column(JSON, default=list)

    # Expiration (null = never expires)
    expires_at = Column(DateTime, nullable=True)
    last_used = Column(DateTime, nullable=True)

    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    # Relationships
    user = relationship("User", back_populates="api_tokens")


class KioskPairing(Base):
    """One-time code that turns a device into a kiosk without a parent signing in
    on it (v0.18.2). A parent creates it; the device redeems it once, before
    expires_at, and receives a kiosk-scoped ApiToken owned by that parent."""
    __tablename__ = "kiosk_pairings"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    created_by = Column(String(36), ForeignKey("users.id"), nullable=False)
    name = Column(String(60), nullable=False)
    code_hash = Column(String(64), nullable=False, index=True)  # sha256 hex of the normalized code
    expires_at = Column(DateTime, nullable=False)
    used_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))


class AdultChoreCompletion(Base):
    """A grown-up marked one of their assigned chores done (v0.19.0).

    Adults are assigned chores by Parent id (Chore.assigned_kids, since 0.7.7) but
    have no points, streaks or rewards, so their completions are a separate record:
    done instantly, never approved, never touching kid claims or balances."""
    __tablename__ = "adult_chore_completions"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    parent_id = Column(String(36), ForeignKey("parents.id"), nullable=False, index=True)
    chore_id = Column(String(36), ForeignKey("chores.id"), nullable=False, index=True)
    completed_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)


class Kid(Base):
    """Kid profile model."""
    __tablename__ = "kids"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    name = Column(String(100), nullable=False)
    points = Column(Float, default=0.0)
    points_multiplier = Column(Float, default=1.0)
    max_points_ever = Column(Float, default=0.0)

    # Streak tracking
    overall_chore_streak = Column(Integer, default=0)
    last_chore_date = Column(DateTime, nullable=True)
    chore_streaks = Column(JSON, default=dict)  # {chore_id: streak_count}
    longest_streak_ever = Column(Integer, default=0)
    streak_freeze_count = Column(Integer, default=0)  # Freezes available to preserve streak

    # Completion counters
    completed_chores_today = Column(Integer, default=0)
    completed_chores_weekly = Column(Integer, default=0)
    completed_chores_monthly = Column(Integer, default=0)
    completed_chores_total = Column(Integer, default=0)

    # Badges earned (list of badge IDs)
    badges = Column(JSON, default=list)

    # Look (v1.0.0): one color for the whole family, and big picture tiles with
    # read-aloud for kids who do not read yet
    color = Column(String(20), nullable=True)
    picture_mode = Column(Boolean, default=False, server_default="0", nullable=False)

    # Notifications
    enable_notifications = Column(Boolean, default=True)

    # Google OAuth (for kid sign-in via parent-linked Gmail)
    google_email = Column(String(255), nullable=True, unique=True)  # Gmail linked by parent
    google_id = Column(String(255), nullable=True)  # Google OAuth ID (set on first sign-in)
    user_id = Column(String(36), ForeignKey("users.id"), nullable=True)  # Link to User account

    # Relationships
    user = relationship("User", backref="kid")
    chore_claims = relationship("ChoreClaim", back_populates="kid")
    reward_claims = relationship("RewardClaim", back_populates="kid")

    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))


class Parent(Base):
    """Parent profile model."""
    __tablename__ = "parents"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    name = Column(String(100), nullable=False)

    # Link to User account (nullable for migration)
    user_id = Column(String(36), ForeignKey("users.id"), nullable=True)

    # PIN for approvals (hashed with bcrypt)
    pin = Column(String(10), nullable=True)  # Legacy plaintext - will be migrated
    pin_hash = Column(String(255), nullable=True)  # New hashed PIN

    # Associated kids (list of kid IDs)
    associated_kids = Column(JSON, default=list)

    # Notifications
    enable_notifications = Column(Boolean, default=True)

    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    @property
    def has_pin(self) -> bool:
        return bool(self.pin_hash or self.pin)

    # Relationships
    user = relationship("User", back_populates="parent")
    invitation = relationship("ParentInvitation", back_populates="parent", uselist=False)


class ChoreCategory(Base):
    """Category for organizing chores."""
    __tablename__ = "chore_categories"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    name = Column(String(100), nullable=False, unique=True)
    icon = Column(String(50), default="folder")
    color = Column(String(20), default="#A78BFA")  # Hex color
    sort_order = Column(Integer, default=0)

    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    # Relationships
    chores = relationship("Chore", back_populates="category")


class Chore(Base):
    """Chore definition model."""
    __tablename__ = "chores"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    name = Column(String(200), nullable=False)
    description = Column(Text, nullable=True)
    icon = Column(String(50), default="brush")
    default_points = Column(Integer, default=10)

    # Assignment
    assigned_kids = Column(JSON, default=list)  # List of kid IDs
    shared_chore = Column(Boolean, default=False)

    # Category
    category_id = Column(String(36), ForeignKey("chore_categories.id"), nullable=True)
    category = relationship("ChoreCategory", back_populates="chores")

    # Scheduling
    recurring_frequency = Column(String(20), default="none")  # none, daily, weekly, biweekly, monthly, custom
    custom_interval = Column(Integer, nullable=True)
    custom_interval_unit = Column(String(10), nullable=True)  # days, weeks
    applicable_days = Column(JSON, default=list)  # [0-6] for days of week
    due_date = Column(DateTime, nullable=True)
    last_reset_date = Column(DateTime, nullable=True)  # When the chore was last reset
    reset_time = Column(String(5), default="00:00")  # Time to reset (HH:MM)

    # Options
    allow_multiple_claims_per_day = Column(Boolean, default=False)
    partial_allowed = Column(Boolean, default=False)

    # Tracking
    last_completed = Column(DateTime, nullable=True)
    last_claimed = Column(DateTime, nullable=True)

    # Notifications
    notify_on_claim = Column(Boolean, default=True)
    notify_on_approval = Column(Boolean, default=True)
    notify_on_disapproval = Column(Boolean, default=True)

    # Relationships
    claims = relationship("ChoreClaim", back_populates="chore")

    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))


class ChoreClaim(Base):
    """Chore claim/approval tracking."""
    __tablename__ = "chore_claims"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    kid_id = Column(String(36), ForeignKey("kids.id"), nullable=False, index=True)
    chore_id = Column(String(36), ForeignKey("chores.id"), nullable=False, index=True)

    status = Column(String(20), default="pending", index=True)  # pending, claimed, approved, disapproved, expired
    points_awarded = Column(Float, nullable=True)

    claimed_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)
    approved_at = Column(DateTime, nullable=True)
    approved_by = Column(String(100), nullable=True)  # Parent name

    # Optional details
    notes = Column(Text, nullable=True)  # Notes from kid about completion
    photo_url = Column(String(500), nullable=True)  # Proof photo URL
    # The app's own id for the tap. A tap sent twice (the first answer got lost on a
    # bad connection) finds this row instead of making a second one.
    tap_id = Column(String(36), nullable=True)

    # Relationships
    kid = relationship("Kid", back_populates="chore_claims")
    chore = relationship("Chore", back_populates="claims")


class Reward(Base):
    """Reward definition model."""
    __tablename__ = "rewards"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    name = Column(String(200), nullable=False)
    description = Column(Text, nullable=True)
    icon = Column(String(50), default="gift")
    cost = Column(Integer, default=100)  # Points required

    # Eligibility
    eligible_kids = Column(JSON, default=list)  # Empty = all kids
    requires_approval = Column(Boolean, default=True)

    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))


class RewardClaim(Base):
    """Reward redemption tracking."""
    __tablename__ = "reward_claims"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    kid_id = Column(String(36), ForeignKey("kids.id"), nullable=False, index=True)
    reward_id = Column(String(36), ForeignKey("rewards.id"), nullable=False)

    status = Column(String(20), default="pending", index=True)  # pending, approved, disapproved
    points_spent = Column(Integer, nullable=True)

    requested_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    approved_at = Column(DateTime, nullable=True)
    approved_by = Column(String(100), nullable=True)

    # Relationships
    kid = relationship("Kid", back_populates="reward_claims")
    reward = relationship("Reward")


class Badge(Base):
    """Badge/achievement definition."""
    __tablename__ = "badges"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    name = Column(String(100), nullable=False)
    description = Column(Text, nullable=True)
    icon = Column(String(50), default="medal")

    # Threshold for earning
    threshold_type = Column(String(30), default="points")  # points, chore_count
    threshold_value = Column(Integer, default=100)

    # Bonus for earning
    points_multiplier_bonus = Column(Float, default=0.0)  # Added to multiplier when earned

    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))


class Challenge(Base):
    """Time-boxed goal (UX-REVIEW 5a Phase 2). Progress is computed live from
    approved ChoreClaims inside the window; completion is recorded per-kid in
    completed_kids (JSON id list) so awards are idempotent."""
    __tablename__ = "challenges"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    name = Column(String(100), nullable=False)
    description = Column(Text, nullable=True)
    icon = Column(String(50), default="target")

    target_type = Column(String(30), default="chore_count")  # chore_count | points_earned
    target_value = Column(Integer, default=5)
    start_date = Column(DateTime, nullable=False)
    end_date = Column(DateTime, nullable=False)

    kid_ids = Column(JSON, default=list)         # empty = all kids
    badge_id = Column(String(36), nullable=True)  # optional Badge reward
    bonus_points = Column(Integer, default=0)     # optional points reward

    completed_kids = Column(JSON, default=list)   # idempotency ledger
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

class Penalty(Base):
    """Penalty definition."""
    __tablename__ = "penalties"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    name = Column(String(100), nullable=False)
    description = Column(Text, nullable=True)
    icon = Column(String(50), default="alert-triangle")
    points_deduction = Column(Integer, default=10)

    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))


class Bonus(Base):
    """Bonus definition."""
    __tablename__ = "bonuses"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    name = Column(String(100), nullable=False)
    description = Column(Text, nullable=True)
    icon = Column(String(50), default="star")
    points_bonus = Column(Integer, default=10)

    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))


# ============================================
# Phase 1: Scheduler & Feature Models
# ============================================

class ScheduledJobLog(Base):
    """Log of scheduled job executions."""
    __tablename__ = "scheduled_job_logs"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    job_name = Column(String(100), nullable=False)
    executed_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    status = Column(String(20), default="success")  # success, failed
    error_message = Column(Text, nullable=True)
    affected_records = Column(Integer, default=0)
    duration_ms = Column(Integer, nullable=True)


class DailyMultiplier(Base):
    """Track daily chore completion for multiplier bonuses."""
    __tablename__ = "daily_multipliers"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    kid_id = Column(String(36), ForeignKey("kids.id"), nullable=False)
    date = Column(DateTime, nullable=False)  # Date only (midnight)

    base_multiplier = Column(Float, default=1.0)
    bonus_multiplier = Column(Float, default=0.0)  # Additional bonus for completion
    total_chores_for_day = Column(Integer, default=0)
    completed_chores = Column(Integer, default=0)
    all_completed = Column(Boolean, default=False)
    bonus_awarded = Column(Boolean, default=False)
    bonus_points = Column(Integer, default=0)

    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))

    # Relationships
    kid = relationship("Kid")


# ============================================
# Phase 2: Notification Models
# ============================================

class PushSubscription(Base):
    """Browser push notification subscriptions."""
    __tablename__ = "push_subscriptions"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    user_id = Column(String(36), ForeignKey("users.id"), nullable=True)
    kid_id = Column(String(36), ForeignKey("kids.id"), nullable=True, index=True)

    endpoint = Column(Text, nullable=False)
    p256dh_key = Column(String(255), nullable=False)
    auth_key = Column(String(255), nullable=False)

    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    last_used = Column(DateTime, nullable=True)

    # Relationships
    user = relationship("User")
    kid = relationship("Kid")


class NotificationPreference(Base):
    """User notification preferences."""
    __tablename__ = "notification_preferences"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    user_id = Column(String(36), ForeignKey("users.id"), nullable=False)

    # Email notifications
    email_chore_claimed = Column(Boolean, default=True)
    email_chore_approved = Column(Boolean, default=True)
    email_daily_summary = Column(Boolean, default=False)
    email_weekly_summary = Column(Boolean, default=True)

    # Push notifications
    push_enabled = Column(Boolean, default=True)
    push_chore_claimed = Column(Boolean, default=True)
    push_chore_approved = Column(Boolean, default=True)
    push_streak_milestone = Column(Boolean, default=True)
    push_reward_redeemed = Column(Boolean, default=True)

    # Quiet hours (don't send notifications during these times)
    quiet_hours_enabled = Column(Boolean, default=False)
    quiet_hours_start = Column(String(5), default="22:00")  # HH:MM
    quiet_hours_end = Column(String(5), default="08:00")  # HH:MM

    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))

    # Relationships
    user = relationship("User")


# ============================================
# Phase 4: Allowance Models
# ============================================

class AllowanceSettings(Base):
    """Allowance configuration for each kid."""
    __tablename__ = "allowance_settings"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    kid_id = Column(String(36), ForeignKey("kids.id"), nullable=False, unique=True)

    points_per_dollar = Column(Integer, default=100)  # 100 points = $1.00
    auto_payout = Column(Boolean, default=False)
    payout_day = Column(Integer, default=0)  # 0=Sunday, 6=Saturday
    minimum_payout = Column(Float, default=1.0)  # Minimum $1.00

    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))

    # Relationships
    kid = relationship("Kid")


class AllowancePayout(Base):
    """Record of allowance payouts."""
    __tablename__ = "allowance_payouts"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    kid_id = Column(String(36), ForeignKey("kids.id"), nullable=False, index=True)

    points_converted = Column(Integer, nullable=False)
    dollar_amount = Column(Float, nullable=False)
    payout_method = Column(String(50), default="cash")  # cash, bank, gift_card
    status = Column(String(20), default="pending", index=True)  # pending, paid, cancelled
    notes = Column(Text, nullable=True)

    requested_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    paid_at = Column(DateTime, nullable=True)
    paid_by = Column(String(100), nullable=True)

    # Relationships
    kid = relationship("Kid")


class SavingsGoal(Base):
    """Savings goal (UX-REVIEW 5b). Denominated in POINTS (rendered as $ via the
    kid's points_per_dollar) so it doesn't depend on the float-money migration.
    Progress is the kid's live points balance vs target_points — "reached" is
    derived, never stored. Converting deducts target_points via the allowance
    payout flow and marks the goal completed; a later payout cancellation
    refunds points but the goal stays completed (payout_id keeps the link)."""
    __tablename__ = "savings_goals"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    kid_id = Column(String(36), ForeignKey("kids.id"), nullable=False, index=True)

    name = Column(String(100), nullable=False)
    icon = Column(String(50), default="piggy-bank")
    target_points = Column(Integer, nullable=False)
    target_date = Column(DateTime, nullable=True)  # naive UTC, optional
    status = Column(String(20), default="active", index=True)  # active | completed

    payout_id = Column(String(36), nullable=True)  # AllowancePayout id on conversion
    completed_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    # Relationships
    kid = relationship("Kid")


class Feedback(Base):
    """In-app problem report (v0.17.0). Kids report bugs verbally today — this
    gives any authenticated user a durable report channel; parents get a push +
    branded email and review reports on the Parent tab. role/kid_id are derived
    SERVER-side from the authenticated user, never trusted from the client."""
    __tablename__ = "feedback"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    user_id = Column(String(36), ForeignKey("users.id"), nullable=False, index=True)
    kid_id = Column(String(36), ForeignKey("kids.id"), nullable=True)  # set for kid sessions
    role = Column(String(10), nullable=False, default="parent")  # parent | kid

    message = Column(String(1000), nullable=False)
    app_version = Column(String(20), nullable=True)   # client-reported context
    page_path = Column(String(200), nullable=True)    # client-reported context

    status = Column(String(20), default="new", index=True)  # new | reviewed
    reviewed_by = Column(String(100), nullable=True)
    reviewed_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)

    # Relationships
    user = relationship("User")
    kid = relationship("Kid")
