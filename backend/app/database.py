"""Database connection and session management."""
import os
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import NullPool

from .models import Base

DATABASE_PATH = os.environ.get("DATABASE_PATH", "./data/kidschores.db")

# Ensure data directory exists
os.makedirs(os.path.dirname(DATABASE_PATH) if os.path.dirname(DATABASE_PATH) else ".", exist_ok=True)

SQLALCHEMY_DATABASE_URL = f"sqlite:///{DATABASE_PATH}"

engine = create_engine(
    SQLALCHEMY_DATABASE_URL,
    connect_args={"check_same_thread": False},  # Needed for SQLite
    # A connection per request, never a queue for one. With the default (15 at most),
    # a few devices reloading together waited for each other until everything timed out
    # after 30 seconds. Opening a local file costs next to nothing.
    poolclass=NullPool,
)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def init_db():
    """Initialize database tables.

    For development: Uses create_all() which creates missing tables.
    For production: Use Alembic migrations instead:
        cd backend && alembic upgrade head

    Note: create_all() is safe - it only creates tables that don't exist.
    It won't modify existing tables or drop data.
    """
    Base.metadata.create_all(bind=engine)


def ensure_columns():
    """Add columns to EXISTING tables (create_all only creates missing tables).

    Idempotent: checks PRAGMA table_info before ALTERing. Sibling of
    ensure_indexes() — same create_all-gap mechanism, for columns.
    """
    with engine.connect() as conn:
        user_cols = [row[1] for row in conn.execute(text("PRAGMA table_info(users)"))]
        if "token_version" not in user_cols:
            # v0.15.0 session-revocation epoch; existing rows start at 0, which
            # matches the missing-`tv`-claim default so pre-deploy JWTs stay
            # valid until the user's first revocation event.
            conn.execute(text(
                "ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0"
            ))
        kid_cols = [row[1] for row in conn.execute(text("PRAGMA table_info(kids)"))]
        if "color" not in kid_cols:
            # v1.0.0: the kid's color moved from each browser to the family.
            # NULL until backfill_kid_colors() runs later in startup.
            conn.execute(text("ALTER TABLE kids ADD COLUMN color VARCHAR(20)"))
        if "picture_mode" not in kid_cols:
            conn.execute(text(
                "ALTER TABLE kids ADD COLUMN picture_mode BOOLEAN NOT NULL DEFAULT 0"
            ))
        claim_cols = [row[1] for row in conn.execute(text("PRAGMA table_info(chore_claims)"))]
        if "tap_id" not in claim_cols:
            conn.execute(text("ALTER TABLE chore_claims ADD COLUMN tap_id VARCHAR(36)"))
        conn.commit()


def ensure_indexes():
    """Create indexes on existing tables (create_all only handles new tables)."""
    indexes = [
        "CREATE INDEX IF NOT EXISTS ix_chore_claims_status ON chore_claims (status)",
        "CREATE INDEX IF NOT EXISTS ix_chore_claims_kid_id ON chore_claims (kid_id)",
        "CREATE INDEX IF NOT EXISTS ix_chore_claims_chore_id ON chore_claims (chore_id)",
        "CREATE INDEX IF NOT EXISTS ix_chore_claims_claimed_at ON chore_claims (claimed_at)",
        "CREATE UNIQUE INDEX IF NOT EXISTS ux_chore_claims_tap_id ON chore_claims (tap_id)",
        "CREATE INDEX IF NOT EXISTS ix_reward_claims_status ON reward_claims (status)",
        "CREATE INDEX IF NOT EXISTS ix_reward_claims_kid_id ON reward_claims (kid_id)",
        "CREATE INDEX IF NOT EXISTS ix_allowance_payouts_kid_id ON allowance_payouts (kid_id)",
        "CREATE INDEX IF NOT EXISTS ix_allowance_payouts_status ON allowance_payouts (status)",
        "CREATE INDEX IF NOT EXISTS ix_push_subscriptions_kid_id ON push_subscriptions (kid_id)",
    ]
    with engine.connect() as conn:
        for sql in indexes:
            conn.execute(text(sql))
        conn.commit()


def get_db():
    """Dependency to get database session."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def get_db_session():
    """Get a database session for background jobs."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
