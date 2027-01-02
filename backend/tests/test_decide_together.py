"""v0.20.0: several parent decisions in one call, and a chore sent back can be done again."""
from conftest import auth, make_kid, make_kid_account


def _chore(client, token, kid_id, name, points=10):
    res = client.post("/api/chores", json={
        "name": name, "icon": "brush", "default_points": points, "assigned_kids": [kid_id],
        "recurring_frequency": "daily",
    }, headers=auth(token))
    assert res.status_code == 200, res.text
    return res.json()["id"]


def _points(client, token, kid_id):
    return client.get(f"/api/kids/{kid_id}", headers=auth(token)).json()["points"]


def _today(client, token, kid_id):
    rows = client.get(f"/api/chores/today/{kid_id}", headers=auth(token)).json()
    return {r["id"]: r["status"] for r in rows}


def test_decide_settles_each_one_and_a_failure_does_not_stop_the_rest(client, parent_token):
    h = auth(parent_token)
    kid = make_kid(client, parent_token)["id"]
    a, b, c, never = (_chore(client, parent_token, kid, n, p) for n, p in
                      [("A", 15), ("B", 20), ("C", 5), ("Never claimed", 50)])
    for chore in (a, b, c):
        assert client.post(f"/api/chores/{chore}/claim", json={"kid_id": kid}, headers=h).status_code == 200

    res = client.post("/api/approvals/decide", json={"decisions": [
        {"kind": "chore", "id": a, "kid_id": kid, "approve": True},
        {"kind": "chore", "id": never, "kid_id": kid, "approve": True},
        {"kind": "chore", "id": c, "kid_id": kid, "approve": False},
        {"kind": "chore", "id": b, "kid_id": kid, "approve": True},
    ]}, headers=h)
    assert res.status_code == 200, res.text
    assert [r["ok"] for r in res.json()["results"]] == [True, False, True, True]
    assert "No pending claim" in res.json()["results"][1]["detail"]
    assert _points(client, parent_token, kid) == 35
    assert _today(client, parent_token, kid) == {a: "approved", b: "approved", c: "pending", never: "pending"}


def test_decide_rewards(client, parent_token):
    h = auth(parent_token)
    kid = make_kid(client, parent_token)["id"]
    client.post(f"/api/kids/{kid}/points", json={"points": 100}, headers=h)
    ids = []
    for name, cost in (("Movie", 40), ("Arcade", 50)):
        rid = client.post("/api/rewards", json={"name": name, "icon": "gift", "cost": cost}, headers=h).json()["id"]
        assert client.post(f"/api/rewards/{rid}/redeem", json={"kid_id": kid}, headers=h).status_code == 200
        ids.append(rid)
    res = client.post("/api/approvals/decide", json={"decisions": [
        {"kind": "reward", "id": ids[0], "kid_id": kid, "approve": True},
        {"kind": "reward", "id": ids[1], "kid_id": kid, "approve": False},
    ]}, headers=h)
    assert [r["ok"] for r in res.json()["results"]] == [True, True]
    assert _points(client, parent_token, kid) == 60


def test_decide_is_for_parents_only(client, parent_token):
    kid = make_kid(client, parent_token)["id"]
    body = {"decisions": [{"kind": "chore", "id": "x", "kid_id": kid, "approve": True}]}
    assert client.post("/api/approvals/decide", json=body).status_code == 401
    res = client.post("/api/approvals/decide", json=body, headers=auth(make_kid_account(kid)))
    assert res.status_code == 403


def test_a_chore_sent_back_can_be_claimed_again(client, parent_token):
    h = auth(parent_token)
    kid = make_kid(client, parent_token)["id"]
    chore = _chore(client, parent_token, kid, "Again")
    claim = {"json": {"kid_id": kid}, "headers": h}
    client.post(f"/api/chores/{chore}/claim", **claim)
    assert _today(client, parent_token, kid) == {chore: "claimed"}
    assert client.post(f"/api/chores/{chore}/disapprove", **claim).status_code == 200
    assert _today(client, parent_token, kid) == {chore: "pending"}
    assert client.post(f"/api/chores/{chore}/claim", **claim).status_code == 200
    assert _today(client, parent_token, kid) == {chore: "claimed"}
