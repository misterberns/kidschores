"""v1.0.0: a kid's color and picture mode belong to the family, everyone is on the
"Who's using KidsChores?" list, and a reward decision goes to the kid who asked."""
import sqlite3
import uuid
from typing import get_args

from sqlalchemy import create_engine

from app import database
from app.database import SessionLocal
from app.models import Kid
from app.schemas import KidColorId
from app.services.kid_colors import KID_COLORS, backfill_kid_colors, free_color, legacy_color
from conftest import auth, make_kid, make_kid_account

# Worked out with the JavaScript this replaces, run in Node.
JS_PINS = {
    "3f2504e0-4f89-41d3-9a0c-0305e82c3301": "magenta",
    "6ba7b810-9dad-11d1-80b4-00c04fd430c8": "lime",
    "f47ac10b-58cc-4372-a567-0e02b2c3d479": "violet",
    "00000000-0000-0000-0000-000000000000": "cyan",
    "123e4567-e89b-12d3-a456-426614174000": "magenta",
    "9b2e1c77-0d3a-4f6e-8c55-d1a7e4b09f12": "cyan",
}


def test_color_lists_agree():
    assert get_args(KidColorId) == KID_COLORS


def test_legacy_color_matches_the_web_app():
    assert {k: legacy_color(k) for k in JS_PINS} == JS_PINS


def test_free_color_avoids_taken_ones_and_shares_when_full():
    assert free_color([], "lime") == "lime"
    assert free_color(["lime"], "lime") == "coral"
    assert free_color(["amber"], "amber") == "cyan"
    assert free_color([*KID_COLORS, "cyan"], "cyan") == "violet"


def test_new_kid_gets_a_color_and_a_parent_can_change_it(client, parent_token):
    kid = make_kid(client, parent_token)
    assert kid["color"] in KID_COLORS
    assert kid["picture_mode"] is False
    url = f"/api/kids/{kid['id']}"
    res = client.put(url, json={"color": "coral", "picture_mode": True}, headers=auth(parent_token))
    assert (res.json()["color"], res.json()["picture_mode"]) == ("coral", True)
    # null leaves both alone, and an unknown color is refused
    res = client.put(url, json={"color": None, "picture_mode": None}, headers=auth(parent_token))
    assert (res.json()["color"], res.json()["picture_mode"]) == ("coral", True)
    assert client.put(url, json={"color": "beige"}, headers=auth(parent_token)).status_code == 422


def test_a_kid_cannot_change_its_look(client, parent_token):
    kid = make_kid(client, parent_token)
    res = client.put(
        f"/api/kids/{kid['id']}", json={"color": "amber"}, headers=auth(make_kid_account(kid["id"]))
    )
    assert res.status_code == 403


def test_backfill_fills_only_missing_colors(client, parent_token):
    a, b = make_kid(client, parent_token), make_kid(client, parent_token)
    client.put(f"/api/kids/{b['id']}", json={"color": "magenta"}, headers=auth(parent_token))
    db = SessionLocal()
    try:
        db.query(Kid).filter(Kid.id == a["id"]).update({"color": None})
        db.commit()
        assert backfill_kid_colors(db) >= 1
        assert backfill_kid_colors(db) == 0
        colors = dict(tuple(r) for r in db.query(Kid.id, Kid.color).filter(Kid.id.in_([a["id"], b["id"]])))
    finally:
        db.close()
    assert colors[a["id"]] in KID_COLORS
    assert colors[b["id"]] == "magenta"


def test_columns_are_added_to_an_older_database(tmp_path, monkeypatch):
    path = tmp_path / "old.db"
    con = sqlite3.connect(path)
    con.executescript(
        "CREATE TABLE users (id TEXT, token_version INTEGER);"
        "CREATE TABLE kids (id TEXT, name TEXT);"
        "INSERT INTO kids VALUES ('k1', 'Ava');"
        "CREATE TABLE chore_claims (id TEXT);"
        "INSERT INTO chore_claims VALUES ('c1');"
    )
    con.close()
    engine = create_engine(f"sqlite:///{path}")
    monkeypatch.setattr(database, "engine", engine)
    database.ensure_columns()
    database.ensure_columns()
    engine.dispose()
    con = sqlite3.connect(path)
    assert con.execute("SELECT color, picture_mode FROM kids").fetchall() == [(None, 0)]
    assert con.execute("SELECT tap_id FROM chore_claims").fetchall() == [(None,)]
    con.close()


def test_me_lists_the_whole_family_for_a_parent_and_one_kid_for_a_kid(
    client, parent_token, second_parent_token
):
    a, b = make_kid(client, parent_token), make_kid(client, parent_token)
    for token in (parent_token, second_parent_token):
        ids = {k["id"] for k in client.get("/api/auth/me", headers=auth(token)).json()["kids"]}
        assert {a["id"], b["id"]} <= ids
    me = client.get("/api/auth/me", headers=auth(make_kid_account(a["id"]))).json()
    assert [k["id"] for k in me["kids"]] == [a["id"]]


def _two_requests(client, token):
    first, second = make_kid(client, token), make_kid(client, token)
    reward = client.post(
        "/api/rewards",
        json={"name": f"R-{uuid.uuid4().hex[:6]}", "cost": 50, "requires_approval": True},
        headers=auth(token),
    ).json()
    for kid in (first, second):
        client.post(f"/api/kids/{kid['id']}/points", json={"points": 80}, headers=auth(token))
        assert client.post(
            f"/api/rewards/{reward['id']}/redeem", json={"kid_id": kid["id"]}, headers=auth(token)
        ).status_code == 200
    return reward["id"], first["id"], second["id"]


def _points(client, token, kid_id):
    return client.get(f"/api/kids/{kid_id}", headers=auth(token)).json()["points"]


def test_approving_a_reward_charges_the_kid_who_was_approved(client, parent_token):
    reward, first, second = _two_requests(client, parent_token)
    url = f"/api/rewards/{reward}/approve"
    res = client.post(url, json={"kid_id": second}, headers=auth(parent_token))
    assert res.json()["kid_id"] == second
    assert (_points(client, parent_token, first), _points(client, parent_token, second)) == (80, 30)
    # Nothing is left for that kid, and the other kid's request still waits.
    assert client.post(url, json={"kid_id": second}, headers=auth(parent_token)).status_code == 404
    assert client.post(url, json={}, headers=auth(parent_token)).json()["kid_id"] == first


def test_not_yet_on_a_reward_goes_to_the_right_kid(client, parent_token):
    reward, first, second = _two_requests(client, parent_token)
    assert client.post(
        f"/api/rewards/{reward}/disapprove", json={"kid_id": second}, headers=auth(parent_token)
    ).status_code == 200
    pending = client.get("/api/approvals/pending", headers=auth(parent_token)).json()["rewards"]
    assert [c["kid_id"] for c in pending if c["reward_id"] == reward] == [first]
