"""Live updates, and taps that were made without a connection."""
import asyncio
import uuid
from datetime import datetime, timedelta

import pytest

from app.database import SessionLocal
from app.models import ApiToken, Chore, ChoreClaim, Kid, User
from app.routers import chores as chores_router
from app.routers import live
from app.services import chore_service
from tests.conftest import auth, make_chore, make_kid


@pytest.fixture
def heard(monkeypatch):
    calls = []
    monkeypatch.setattr(live, "announce", lambda: calls.append(1))
    return calls


@pytest.fixture
def chore(client, parent_token):
    kid = make_kid(client, parent_token)
    return make_chore(client, parent_token, assigned_kids=[kid["id"]]), kid


def claim(client, token, chore, kid, **extra):
    return client.post(f"/api/chores/{chore['id']}/claim", json={"kid_id": kid["id"], **extra}, headers=auth(token))


def claims(chore):
    db = SessionLocal()
    try:
        return db.query(ChoreClaim).filter(ChoreClaim.chore_id == chore["id"]).count()
    finally:
        db.close()


# ---- live updates ----

def test_a_change_is_announced_and_reading_is_not(client, parent_token, chore, heard):
    client.get("/api/kids", headers=auth(parent_token))
    client.get("/api/approvals/pending", headers=auth(parent_token))
    assert heard == []
    assert claim(client, parent_token, *chore).status_code == 200
    assert heard


def test_bulk_changes_are_announced_and_housekeeping_is_not(chore, heard):
    db = SessionLocal()
    db.query(Kid).filter(Kid.id == chore[1]["id"]).update({"points": 5})
    db.commit()
    assert len(heard) == 1
    db.query(User).update({"last_login": datetime(2026, 1, 1)})
    db.query(ApiToken).filter(ApiToken.id == "none").delete()
    db.commit()
    assert len(heard) == 1
    db.query(Chore).filter(Chore.id == chore[0]["id"]).update({"name": "never saved"})
    db.rollback()
    db.commit()
    assert len(heard) == 1
    db.close()


def test_a_listener_wakes_up_and_is_forgotten_when_it_leaves():
    async def run():
        listener = live.Listener()
        live._listeners.add(listener)
        stream = live._stream(listener)
        assert await anext(stream) == "data: ready\n\n"
        await asyncio.to_thread(live.announce)
        assert await asyncio.wait_for(anext(stream), 2) == "data: changed\n\n"
        await stream.aclose()
        return listener in live._listeners

    assert asyncio.run(run()) is False


def test_a_connection_ends_by_itself(monkeypatch):
    monkeypatch.setattr(live, "MAX_SECONDS", 0.05)

    async def run():
        listener = live.Listener()
        return [m async for m in live._stream(listener)]

    assert asyncio.run(run())[0] == "data: ready\n\n"


def test_many_requests_at_once_never_queue_for_the_database():
    from app.database import engine

    # Every app reloads at the same moment after a change.
    open_now = [engine.connect() for _ in range(60)]
    assert all(c.exec_driver_sql("SELECT 1").scalar() == 1 for c in open_now)
    for c in open_now:
        c.close()


def test_live_needs_a_sign_in(client, parent_token, monkeypatch):
    assert client.get("/api/live").status_code == 401
    monkeypatch.setattr(live, "MAX_SECONDS", 0.05)
    res = client.get("/api/live", headers=auth(parent_token))
    assert res.status_code == 200 and res.text.startswith("data: ready")
    assert res.headers["x-accel-buffering"] == "no"


def test_too_many_connections_are_refused(client, parent_token, monkeypatch):
    monkeypatch.setattr(live, "MAX_LISTENERS", 0)
    assert client.get("/api/live", headers=auth(parent_token)).status_code == 503


# ---- a tap sent later ----

def test_the_same_tap_twice_makes_one_claim_and_one_message(client, parent_token, chore, monkeypatch):
    told = []
    monkeypatch.setattr(chores_router, "schedule_claim_notifications", lambda *a: told.append(1))
    tap = str(uuid.uuid4())
    first = claim(client, parent_token, *chore, tap_id=tap, seconds_ago=0)
    second = claim(client, parent_token, *chore, tap_id=tap, seconds_ago=5)
    assert first.status_code == second.status_code == 200
    assert first.json()["id"] == second.json()["id"]
    assert claims(chore[0]) == 1 and told == [1]


def test_a_tap_from_an_earlier_day_is_refused(client, parent_token, chore, monkeypatch):
    res = claim(client, parent_token, *chore, tap_id=str(uuid.uuid4()), seconds_ago=25 * 3600)
    assert res.status_code == 409 and res.json()["detail"] == "That day is over"
    assert claims(chore[0]) == 0


def test_the_day_ends_at_local_midnight(monkeypatch):
    from datetime import timezone
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    monkeypatch.setattr(chore_service, "local_day_bounds_utc", lambda: (now - timedelta(hours=1), now + timedelta(hours=23)))
    chore_service.refuse_past_day(3500)
    with pytest.raises(Exception, match="That day is over"):
        chore_service.refuse_past_day(3700)


def test_a_tap_id_belongs_to_one_kid(client, parent_token, chore):
    other = make_kid(client, parent_token)
    other_chore = make_chore(client, parent_token, assigned_kids=[other["id"]])
    tap = str(uuid.uuid4())
    assert claim(client, parent_token, *chore, tap_id=tap).status_code == 200
    assert claim(client, parent_token, other_chore, other, tap_id=tap).status_code == 409
    assert claims(other_chore) == 0


def test_older_apps_still_work(client, parent_token, chore):
    assert claim(client, parent_token, *chore).status_code == 200
    assert claim(client, parent_token, *chore).status_code == 400
