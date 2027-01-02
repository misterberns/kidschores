"""Passkeys, driven end to end with a small software authenticator.

It makes real keys and real signatures, so the library's checks run for real.
"""
import hashlib
import json
import struct
import time
import uuid

import cbor2
import pytest
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url

from app.config import settings
from app.database import SessionLocal
from app.models import Parent, Passkey, PasswordResetToken, User
from app.routers import auth as auth_router
from app.routers import passkeys
from app.security import create_access_token, decode_token, hash_password, hash_pin
from tests.conftest import _register, auth, make_kid, make_kid_account

ORIGIN = "https://chores.example.com"
PASSWORD = "pytest-pass-123"


class Device:
    """A phone with a fingerprint reader."""

    def __init__(self):
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.id = uuid.uuid4().bytes
        self.count = 0
        self.user_handle = None

    def _client_data(self, kind, challenge, origin):
        return json.dumps({"type": kind, "challenge": challenge, "origin": origin, "crossOrigin": False}).encode()

    def _auth_data(self, rp_id, verified, attested=b""):
        self.count += 1
        flags = 0x01 | (0x04 if verified else 0) | (0x40 if attested else 0)
        return hashlib.sha256(rp_id.encode()).digest() + bytes([flags]) + struct.pack(">I", self.count) + attested

    def create(self, options, origin=ORIGIN, verified=True):
        self.user_handle = options["user"]["id"]
        n = self.key.public_key().public_numbers()
        cose = cbor2.dumps({1: 2, 3: -7, -1: 1, -2: n.x.to_bytes(32, "big"), -3: n.y.to_bytes(32, "big")})
        attested = bytes(16) + struct.pack(">H", len(self.id)) + self.id + cose
        data = self._auth_data(options["rp"]["id"], verified, attested)
        return self._wrap(
            clientDataJSON=self._client_data("webauthn.create", options["challenge"], origin),
            attestationObject=cbor2.dumps({"fmt": "none", "attStmt": {}, "authData": data}),
        )

    def get(self, options, origin=ORIGIN, verified=True, handle=None):
        client_data = self._client_data("webauthn.get", options["challenge"], origin)
        data = self._auth_data(options["rpId"], verified)
        signature = self.key.sign(data + hashlib.sha256(client_data).digest(), ec.ECDSA(hashes.SHA256()))
        return self._wrap(
            clientDataJSON=client_data,
            authenticatorData=data,
            signature=signature,
            userHandle=base64url_to_bytes(handle or self.user_handle),
        )

    def _wrap(self, **response):
        cid = bytes_to_base64url(self.id)
        return {
            "id": cid, "rawId": cid, "type": "public-key", "clientExtensionResults": {},
            "response": {k: bytes_to_base64url(v) for k, v in response.items()},
        }


@pytest.fixture(autouse=True)
def switched_on(client, monkeypatch):
    monkeypatch.setattr(settings, "passkey_origin", ORIGIN)
    auth_router._login_attempts.clear()
    passkeys._challenges.clear()


@pytest.fixture
def person(client, parent_token):
    email = f"pk-{uuid.uuid4().hex[:8]}@example.com"
    return email, _register(client, email, "Passkey Person")


def add(client, token, device=None, secret=PASSWORD, **how):
    device = device or Device()
    res = client.post("/api/auth/passkeys/register/options", json={"secret": secret}, headers=auth(token))
    assert res.status_code == 200, res.text
    res = client.post(
        "/api/auth/passkeys/register/verify",
        json={"credential": device.create(res.json(), **how), "name": "iPhone"},
        headers=auth(token),
    )
    return device, res


def sign_in(client, device, **how):
    options = client.post("/api/auth/passkeys/login/options").json()
    return client.post("/api/auth/passkeys/login/verify", json={"credential": device.get(options, **how)})


def test_add_then_sign_in_then_remove(client, person):
    email, token = person
    device, res = add(client, token)
    assert res.status_code == 200, res.text
    listed = client.get("/api/auth/passkeys", headers=auth(token)).json()
    assert [p["name"] for p in listed["passkeys"]] == ["iPhone"]
    assert listed["needs"] == "password" and listed["passkeys"][0]["last_used"] is None

    res = sign_in(client, device)
    assert res.status_code == 200, res.text
    me = client.get("/api/auth/me", headers=auth(res.json()["access_token"])).json()
    assert me["user"]["email"] == email and me["role"] == "parent"
    again = client.post("/api/auth/refresh", json={"refresh_token": res.json()["refresh_token"]})
    assert again.status_code == 200
    listed = client.get("/api/auth/passkeys", headers=auth(token)).json()["passkeys"]
    assert listed[0]["last_used"] is not None

    assert client.delete(f"/api/auth/passkeys/{listed[0]['id']}", headers=auth(token)).status_code == 200
    assert sign_in(client, device).status_code == 401


def test_a_kid_account_stays_a_kid(client, parent_token):
    kid = make_kid(client, parent_token)
    device, res = add(client, make_kid_account(kid["id"]), secret="pytest-kid-pass-123")
    assert res.status_code == 200, res.text
    claims = decode_token(sign_in(client, device).json()["access_token"])
    assert claims["role"] == "kid" and claims["kid_id"] == kid["id"]


@pytest.mark.parametrize("secret", ["", "wrong-password"])
def test_adding_needs_the_password(client, person, secret):
    res = client.post("/api/auth/passkeys/register/options", json={"secret": secret}, headers=auth(person[1]))
    assert res.status_code == 400 and res.json()["detail"] == "Wrong password"


def test_guessing_the_password_is_limited(client, person):
    codes = [
        client.post("/api/auth/passkeys/register/options", json={"secret": "no"}, headers=auth(person[1])).status_code
        for _ in range(12)
    ]
    assert codes[0] == 400 and codes[-1] == 429


def test_google_accounts_confirm_with_google_and_their_pin(client, person):
    db = SessionLocal()
    user = db.query(User).filter(User.email == person[0]).first()
    user.password_hash = None
    parent = db.query(Parent).filter(Parent.user_id == user.id).first()
    parent.pin_hash = hash_pin("4821")
    db.commit()
    uid = user.id
    db.close()

    def ask(at, pin):
        token = create_access_token({"sub": uid, **({"google_at": int(at)} if at else {})})
        return client.post("/api/auth/passkeys/register/options", json={"secret": pin}, headers=auth(token))

    assert ask(None, "4821").status_code == 400
    assert ask(time.time() - 600, "4821").status_code == 400
    assert ask(time.time(), "0000").json()["detail"] == "Wrong PIN"
    assert ask(time.time(), "4821").status_code == 200


def test_refreshing_does_not_renew_the_google_proof(client, person):
    uid = decode_token(person[1])["sub"]
    from app.security import create_refresh_token
    res = client.post("/api/auth/refresh", json={"refresh_token": create_refresh_token({"sub": uid, "google_at": int(time.time())})})
    assert res.status_code == 200 and "google_at" not in decode_token(res.json()["access_token"])


@pytest.mark.parametrize("how", [{"origin": "https://chores.example.com.evil.example"}, {"verified": False}])
def test_wrong_site_or_no_finger_is_refused(client, person, how):
    _, res = add(client, person[1], **how)
    assert res.status_code == 400
    device, res = add(client, person[1])
    assert res.status_code == 200
    assert sign_in(client, device, **how).status_code == 401


def test_an_answer_works_once(client, person):
    device, _ = add(client, person[1])
    answer = device.get(client.post("/api/auth/passkeys/login/options").json())
    assert client.post("/api/auth/passkeys/login/verify", json={"credential": answer}).status_code == 200
    assert client.post("/api/auth/passkeys/login/verify", json={"credential": answer}).status_code == 400


def test_an_old_question_expires(client, person, monkeypatch):
    device, _ = add(client, person[1])
    monkeypatch.setattr(passkeys, "CHALLENGE_SECONDS", -1)
    assert sign_in(client, device).status_code == 400


def test_another_key_or_another_persons_name_is_refused(client, person, parent_token):
    device, _ = add(client, person[1])
    forged = Device()
    forged.id, forged.user_handle = device.id, device.user_handle
    assert sign_in(client, forged).status_code == 401
    other = bytes_to_base64url(decode_token(parent_token)["sub"].encode())
    assert sign_in(client, device, handle=other).status_code == 401


def test_a_sign_in_question_cannot_add_a_device(client, person, second_parent_token):
    options = client.post("/api/auth/passkeys/login/options").json()
    fake = {"user": {"id": "eA"}, "rp": {"id": "chores.example.com"}, "challenge": options["challenge"]}
    body = {"credential": Device().create(fake), "name": "x"}
    assert client.post("/api/auth/passkeys/register/verify", json=body, headers=auth(person[1])).status_code == 400
    # Nor can somebody else's "add a device" question.
    mine = client.post("/api/auth/passkeys/register/options", json={"secret": PASSWORD}, headers=auth(person[1])).json()
    body = {"credential": Device().create(mine), "name": "x"}
    res = client.post("/api/auth/passkeys/register/verify", json=body, headers=auth(second_parent_token))
    assert res.status_code == 400


def test_others_cannot_see_or_remove_it(client, person, second_parent_token):
    _, res = add(client, person[1])
    url = f"/api/auth/passkeys/{res.json()['id']}"
    assert client.delete(url, headers=auth(second_parent_token)).status_code == 404
    assert client.get("/api/auth/passkeys", headers=auth(second_parent_token)).json()["passkeys"] == []
    assert client.get("/api/auth/passkeys").status_code == 401


def test_a_disabled_account_cannot_sign_in(client, person):
    device, _ = add(client, person[1])
    db = SessionLocal()
    db.query(User).filter(User.email == person[0]).first().is_active = False
    db.commit()
    db.close()
    assert sign_in(client, device).status_code == 403


def test_a_password_reset_removes_the_devices(client, person):
    device, _ = add(client, person[1])
    from datetime import datetime, timedelta, timezone
    db = SessionLocal()
    uid = db.query(User).filter(User.email == person[0]).first().id
    db.add(PasswordResetToken(
        user_id=uid, token_hash=hashlib.sha256(b"reset-me").hexdigest(),
        expires_at=datetime.now(timezone.utc) + timedelta(hours=1),
    ))
    db.commit()
    res = client.post("/api/auth/reset-password", json={"token": "reset-me", "new_password": "Another-pass-456"})
    assert res.status_code == 200, res.text
    assert db.query(Passkey).filter(Passkey.user_id == uid).count() == 0
    db.close()
    assert sign_in(client, device).status_code == 401


def test_an_api_token_cannot_manage_passkeys(client, parent_token):
    res = client.post("/api/tokens", json={"name": "HA"}, headers=auth(parent_token))
    assert res.status_code == 200, res.text
    raw = next(v for v in res.json().values() if isinstance(v, str) and v.startswith("kc_") and len(v) > 20)
    assert client.get("/api/kids", headers=auth(raw)).status_code == 200  # the token itself works
    assert client.get("/api/auth/passkeys", headers=auth(raw)).status_code == 403


@pytest.mark.parametrize("origin", [None, "", "http://chores.example.com", "chores.example.com", "https://x.example/app"])
def test_off_without_a_proper_address(client, monkeypatch, origin):
    monkeypatch.setattr(settings, "passkey_origin", origin)
    assert client.get("/api/auth/passkeys/config").json() == {"origin": None}
    assert client.post("/api/auth/passkeys/login/options").status_code == 404


@pytest.mark.parametrize("credential", [{}, {"response": "x"}, {"response": {"clientDataJSON": "W10"}}, {"response": {"clientDataJSON": 5}}])
def test_nonsense_is_a_plain_refusal(client, credential):
    assert client.post("/api/auth/passkeys/login/verify", json={"credential": credential}).status_code == 400


def test_sign_in_attempts_are_limited(client):
    codes = [client.post("/api/auth/passkeys/login/verify", json={"credential": {}}).status_code for _ in range(12)]
    assert codes[0] == 400 and codes[-1] == 429


@pytest.mark.parametrize("who", ["kid", "parent"])
def test_removing_somebody_closes_their_sign_in(client, parent_token, second_parent_token, who):
    from app.database import SessionLocal
    from app.models import Kid, Parent, User

    if who == "kid":
        kid = make_kid(client, parent_token)
        token, url = make_kid_account(kid["id"]), f"/api/kids/{kid['id']}"
    else:
        email = f"leaver-{uuid.uuid4().hex[:8]}@example.com"
        token = client.post("/api/auth/register", json={"email": email, "password": PASSWORD, "display_name": "Leaver"}).json()["access_token"]
        with SessionLocal() as db:
            user = db.query(User).filter(User.email == email).one()
            url = f"/api/parents/{db.query(Parent).filter(Parent.user_id == user.id).one().id}"
    with SessionLocal() as db:
        user_id = client.get("/api/auth/me", headers=auth(token)).json()["user"]["id"]
        db.get(User, user_id).password_hash = hash_password(PASSWORD)
        db.commit()
        email = db.get(User, user_id).email
    device = Device()
    add(client, token, device)
    assert client.get("/api/auth/passkeys", headers=auth(token)).json()["passkeys"]
    assert client.delete(url, headers=auth(second_parent_token)).status_code == 200

    assert sign_in(client, device).status_code == 401
    assert client.get("/api/auth/me", headers=auth(token)).status_code == 401
    assert client.get("/api/kids", headers=auth(token)).status_code == 401
    # The address is free again, for when they come back.
    again = client.post("/api/auth/register", json={"email": email, "password": PASSWORD, "display_name": "Back"})
    assert again.status_code == 200


def test_a_parent_cannot_remove_themselves(client, person):
    _, token = person
    me = client.get("/api/auth/me", headers=auth(token)).json()
    assert client.delete(f"/api/parents/{me['parent']['id']}", headers=auth(token)).status_code == 400


def test_a_changed_pin_replaces_the_old_one(client, parent_token):
    made = client.post("/api/parents", headers=auth(parent_token), json={"name": "Pin", "pin": "1111"}).json()
    url = f"/api/parents/{made['id']}"
    verify = lambda pin: client.post(f"{url}/verify-pin", headers=auth(parent_token), json={"pin": pin}).status_code  # noqa: E731
    assert verify("1111") == 200
    change = lambda secret: client.put(  # noqa: E731
        url, headers=auth(parent_token), json={"name": "Pin", "pin": "2222", "current_secret": secret}
    ).status_code
    assert [change(""), change("9999"), change("1111")] == [400, 400, 200]
    assert (verify("1111"), verify("2222")) == (401, 200)
    assert client.put(url, headers=auth(parent_token), json={"name": "Renamed"}).status_code == 200
    assert verify("2222") == 200
    client.delete(url, headers=auth(parent_token))


def test_one_visitor_cannot_push_out_the_questions_of_others():
    passkeys._challenges.clear()
    mine = bytes_to_base64url(passkeys._new_challenge("login", asker="me"))
    adding = bytes_to_base64url(passkeys._new_challenge("register", "u1"))
    for _ in range(passkeys.MAX_CHALLENGES + 50):
        passkeys._new_challenge("login", asker="flood")
    assert mine in passkeys._challenges and adding in passkeys._challenges
    for i in range(passkeys.MAX_CHALLENGES + 50):
        passkeys._new_challenge("login", asker=f"flood-{i}")
    assert adding in passkeys._challenges and len(passkeys._challenges) <= passkeys.MAX_CHALLENGES
    passkeys._challenges.clear()
