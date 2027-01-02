"""Sign-up by invitation only, and who may change a PIN."""
import uuid

import pytest

from app.config import settings
from app.database import SessionLocal
from app.models import User
from app.routers import parents
from tests.conftest import _register, auth

PASSWORD = "pytest-pass-123"


def _try(client):
    body = {"email": f"new-{uuid.uuid4().hex[:8]}@example.com", "password": PASSWORD, "display_name": "New"}
    return client.post("/api/auth/register", json=body).status_code


def test_open_by_default(client, parent_token):
    assert client.get("/api/auth/signup").json() == {"open": True}
    assert _try(client) == 200


def test_closed(client, parent_token, monkeypatch):
    monkeypatch.setattr(settings, "allow_signup", False)
    assert client.get("/api/auth/signup").json() == {"open": False}
    assert _try(client) == 403
    # People who have an account still get in.
    assert client.post("/api/auth/login", json={"email": "parent1@example.com", "password": PASSWORD}).status_code == 200


def test_closed_for_strangers_with_google_too(client, parent_token, monkeypatch):
    from app.routers import auth as auth_router

    email = f"g-{uuid.uuid4().hex[:8]}@example.com"

    class Answer:
        status_code = 200

        def __init__(self, data):
            self.data = data

        def json(self):
            return self.data

    class Google:
        def __init__(self, *a, **k): ...
        async def __aenter__(self): return self
        async def __aexit__(self, *a): ...
        async def post(self, *a, **k): return Answer({"access_token": "x"})
        async def get(self, *a, **k): return Answer({"id": email, "email": email, "verified_email": True, "name": "G"})

    monkeypatch.setattr(settings, "google_client_id", "id")
    monkeypatch.setattr(settings, "google_client_secret", "secret")
    monkeypatch.setattr(auth_router.httpx, "AsyncClient", Google)
    sign_in = lambda: client.post("/api/auth/google", json={"code": "c"}).status_code  # noqa: E731
    monkeypatch.setattr(settings, "allow_signup", False)
    assert sign_in() == 403
    with SessionLocal() as db:
        assert db.query(User).filter(User.email == email).first() is None
    monkeypatch.setattr(settings, "allow_signup", True)
    assert sign_in() == 200
    monkeypatch.setattr(settings, "allow_signup", False)
    assert sign_in() == 200  # known by now


def test_an_invited_parent_gets_in_while_it_is_closed(client, parent_token, monkeypatch):
    from app.services.email_service import email_service

    sent = {}

    async def keep(**mail):
        sent.update(mail)

    monkeypatch.setattr(email_service, "send_parent_invitation_email", keep)
    monkeypatch.setattr(settings, "allow_signup", False)
    email = f"inv-{uuid.uuid4().hex[:8]}@example.com"
    made = client.post("/api/parents", headers=auth(parent_token), json={"name": "Invited", "email": email, "send_invite": True})
    assert made.status_code == 200
    token = sent["invite_link"].split("token=")[1]
    res = client.post("/api/auth/accept-invitation", json={"token": token, "password": PASSWORD})
    assert res.status_code == 200, res.text


@pytest.fixture
def with_pin(client, parent_token):
    made = client.post("/api/parents", headers=auth(parent_token), json={"name": "Pin", "pin": "1111"}).json()
    assert made["has_pin"] is True and "pin" not in made
    parents._pin_attempts.clear()
    yield f"/api/parents/{made['id']}"
    parents._pin_attempts.clear()
    client.delete(f"/api/parents/{made['id']}", headers=auth(parent_token))


def test_a_forgotten_pin_can_be_replaced_with_the_password(client, with_pin):
    token = _register(client, f"pw-{uuid.uuid4().hex[:8]}@example.com", "Other")
    body = {"name": "Pin", "pin": "2222", "current_secret": PASSWORD}
    assert client.put(with_pin, headers=auth(token), json=body).status_code == 200


def test_a_first_pin_and_other_changes_need_nothing(client, parent_token, with_pin):
    assert client.put(with_pin, headers=auth(parent_token), json={"name": "Renamed"}).status_code == 200
    made = client.post("/api/parents", headers=auth(parent_token), json={"name": "No pin"}).json()
    url = f"/api/parents/{made['id']}"
    assert made["has_pin"] is False
    assert client.put(url, headers=auth(parent_token), json={"name": "No pin", "pin": "3333"}).json()["has_pin"] is True
    client.delete(url, headers=auth(parent_token))


def test_guessing_the_current_pin_is_limited(client, parent_token, with_pin):
    codes = [
        client.put(with_pin, headers=auth(parent_token), json={"name": "Pin", "pin": "2222", "current_secret": f"900{i}"}).status_code
        for i in range(parents.PIN_RATE_LIMIT + 1)
    ]
    assert codes == [400] * parents.PIN_RATE_LIMIT + [429]
