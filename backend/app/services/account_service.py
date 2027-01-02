"""Closing the sign-in of somebody who was removed from the family."""
from typing import Optional

from sqlalchemy.orm import Session

from ..models import Passkey, User


def close_account(db: Session, user_id: Optional[str]) -> None:
    """End every way in for this account. The caller commits.

    Without its Kid row, a kid's account would count as a parent (deps.require_parent).
    The row stays, since other records point to it, but the email address and the Google
    link are freed, so the same person can be added again later.
    """
    user = db.query(User).filter(User.id == user_id).first() if user_id else None
    if user is None:
        return
    db.query(Passkey).filter(Passkey.user_id == user.id).delete(synchronize_session=False)
    user.is_active = False
    user.token_version = (user.token_version or 0) + 1
    user.email = f"removed-{user.id}@removed.invalid"
    user.password_hash = None
    user.oauth_provider = None
    user.oauth_id = None
