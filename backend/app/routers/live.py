"""Live updates: tells open apps that something changed, so they read it again.

The message carries no data. Each app reloads through the normal endpoints, which
decide what that person may see. A change is noticed when it is saved (any ORM commit
that touched family data), so a new endpoint needs nothing extra.

One server process, so the listeners live in memory.
"""
import asyncio
import threading
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy import event
from sqlalchemy.orm import ORMExecuteState, Session

from .. import models
from ..database import SessionLocal
from ..deps import bearer_scheme, get_current_user

router = APIRouter()

HEARTBEAT_SECONDS = 20
# Then the app connects again, with a token that is checked again.
MAX_SECONDS = 10 * 60
MAX_LISTENERS = 200

# Sign-in and housekeeping. Everything else is family data, a new model included.
QUIET = (
    models.User, models.Passkey, models.RevokedToken, models.PasswordResetToken, models.ApiToken,
    models.KioskPairing, models.ScheduledJobLog, models.PushSubscription,
    models.NotificationPreference, models.Feedback,
)


class Listener:
    def __init__(self) -> None:
        self.loop = asyncio.get_running_loop()
        self.changed = asyncio.Event()


_listeners: set[Listener] = set()
_lock = threading.Lock()


def announce() -> None:
    """Wake every open app. Safe from any thread."""
    with _lock:
        for listener in list(_listeners):
            try:
                listener.loop.call_soon_threadsafe(listener.changed.set)
            except RuntimeError:  # its loop has ended
                _listeners.discard(listener)


@event.listens_for(Session, "after_flush")
def _note_changes(session, _context) -> None:
    if any(not isinstance(o, QUIET) for group in (session.new, session.dirty, session.deleted) for o in group):
        session.info["family_changed"] = True


@event.listens_for(Session, "do_orm_execute")
def _note_bulk_changes(state: ORMExecuteState) -> None:
    if (state.is_update or state.is_delete or state.is_insert) and state.bind_mapper is not None:
        if not issubclass(state.bind_mapper.class_, QUIET):
            state.session.info["family_changed"] = True


@event.listens_for(Session, "after_commit")
def _tell(session) -> None:
    if session.info.pop("family_changed", False):
        announce()


@event.listens_for(Session, "after_rollback")
def _forget(session) -> None:
    session.info.pop("family_changed", None)


async def _stream(listener: Listener):
    deadline = listener.loop.time() + MAX_SECONDS
    try:
        yield "data: ready\n\n"
        while (left := deadline - listener.loop.time()) > 0:
            try:
                await asyncio.wait_for(listener.changed.wait(), min(HEARTBEAT_SECONDS, left))
            except asyncio.TimeoutError:
                yield ": still here\n\n"
                continue
            listener.changed.clear()
            yield "data: changed\n\n"
    finally:
        with _lock:
            _listeners.discard(listener)


@router.get("")
async def live(credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme)):
    # Not the usual dependency: that would hold a database connection for as long as
    # the app stays open.
    db = SessionLocal()
    try:
        user = await get_current_user(credentials, db)
    finally:
        db.close()
    if user is None:
        raise HTTPException(status_code=401, detail="Not authenticated")
    listener = Listener()
    with _lock:
        if len(_listeners) >= MAX_LISTENERS:
            raise HTTPException(status_code=503, detail="Too many open connections")
        _listeners.add(listener)
    return StreamingResponse(
        _stream(listener),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},  # nginx must not collect it
    )
