from tests.conftest import auth_headers


def setup(client):
    org = client.post("/organizations", json={"name": "Books"}).json()
    oid = org["id"]
    cash = client.post(f"/organizations/{oid}/accounts",
                       json={"code": "1000", "name": "Cash", "account_type": "asset"}).json()
    inv = client.post(f"/organizations/{oid}/accounts",
                      json={"code": "1200", "name": "Crypto", "account_type": "asset"}).json()
    return oid, cash, inv


def entry(cash, inv, number, entry_date, amount="10"):
    return {
        "entry_number": number, "description": "Test", "source_ref": f"test:{number}",
        "entry_date": entry_date,
        "lines": [
            {"account_id": inv["id"], "side": "debit", "amount": amount, "currency": "USD"},
            {"account_id": cash["id"], "side": "credit", "amount": amount, "currency": "USD"},
        ],
    }


def january(client, oid):
    response = client.post(f"/organizations/{oid}/periods",
                           json={"name": "2024-01", "start_date": "2024-01-01", "end_date": "2024-01-31"})
    assert response.status_code == 201, response.text
    return response.json()


def test_entry_date_defaults_to_today_and_can_be_set(client):
    oid, cash, inv = setup(client)
    dated = client.post(f"/organizations/{oid}/journal-entries", json=entry(cash, inv, "JE-1", "2024-01-15"))
    assert dated.status_code == 201 and dated.json()["entry_date"] == "2024-01-15"
    payload = entry(cash, inv, "JE-2", None)
    del payload["entry_date"]
    undated = client.post(f"/organizations/{oid}/journal-entries", json=payload)
    assert undated.status_code == 201 and undated.json()["entry_date"]


def test_closed_period_blocks_create_post_and_reversal_into_it(client):
    oid, cash, inv = setup(client)
    period = january(client, oid)
    posted = client.post(f"/organizations/{oid}/journal-entries", json=entry(cash, inv, "JE-1", "2024-01-10")).json()
    assert client.post(f"/organizations/{oid}/journal-entries/{posted['id']}/post").status_code == 200

    closed = client.post(f"/organizations/{oid}/periods/{period['id']}/close")
    assert closed.status_code == 200 and closed.json()["status"] == "closed"
    assert closed.json()["closed_by_user_id"]

    blocked = client.post(f"/organizations/{oid}/journal-entries", json=entry(cash, inv, "JE-2", "2024-01-20"))
    assert blocked.status_code == 409 and "closed period" in blocked.json()["detail"]

    into_closed = client.post(f"/organizations/{oid}/journal-entries/{posted['id']}/reverse",
                              json={"entry_date": "2024-01-31"})
    assert into_closed.status_code == 409

    # Correcting a closed-period entry with a reversal dated in an open period is allowed.
    reversal = client.post(f"/organizations/{oid}/journal-entries/{posted['id']}/reverse",
                           json={"entry_date": "2024-02-01"})
    assert reversal.status_code == 200 and reversal.json()["entry_date"] == "2024-02-01"

    # Dates outside the period are unaffected.
    after = client.post(f"/organizations/{oid}/journal-entries", json=entry(cash, inv, "JE-3", "2024-02-05"))
    assert after.status_code == 201


def test_reverse_without_body_still_works(client):
    oid, cash, inv = setup(client)
    e = client.post(f"/organizations/{oid}/journal-entries", json=entry(cash, inv, "JE-1", "2024-01-10")).json()
    client.post(f"/organizations/{oid}/journal-entries/{e['id']}/post")
    assert client.post(f"/organizations/{oid}/journal-entries/{e['id']}/reverse").status_code == 200


def test_cannot_close_period_with_drafts(client):
    oid, cash, inv = setup(client)
    period = january(client, oid)
    draft = client.post(f"/organizations/{oid}/journal-entries", json=entry(cash, inv, "JE-1", "2024-01-10")).json()
    response = client.post(f"/organizations/{oid}/periods/{period['id']}/close")
    assert response.status_code == 409 and "draft" in response.json()["detail"]
    client.post(f"/organizations/{oid}/journal-entries/{draft['id']}/post")
    assert client.post(f"/organizations/{oid}/periods/{period['id']}/close").status_code == 200


def test_reopen_requires_reason_and_allows_posting_again(client):
    oid, cash, inv = setup(client)
    period = january(client, oid)
    client.post(f"/organizations/{oid}/periods/{period['id']}/close")
    assert client.post(f"/organizations/{oid}/periods/{period['id']}/close").status_code == 409
    assert client.post(f"/organizations/{oid}/periods/{period['id']}/reopen", json={}).status_code == 422
    reopened = client.post(f"/organizations/{oid}/periods/{period['id']}/reopen",
                           json={"reason": "Late exchange statement"})
    assert reopened.status_code == 200 and reopened.json()["status"] == "open"
    assert reopened.json()["closed_at"] is None
    ok = client.post(f"/organizations/{oid}/journal-entries", json=entry(cash, inv, "JE-1", "2024-01-20"))
    assert ok.status_code == 201


def test_overlapping_and_inverted_periods_rejected(client):
    oid, _, _ = setup(client)
    january(client, oid)
    overlap = client.post(f"/organizations/{oid}/periods",
                          json={"name": "bad", "start_date": "2024-01-31", "end_date": "2024-02-29"})
    assert overlap.status_code == 409
    inverted = client.post(f"/organizations/{oid}/periods",
                           json={"name": "bad", "start_date": "2024-03-31", "end_date": "2024-03-01"})
    assert inverted.status_code == 422
    adjacent = client.post(f"/organizations/{oid}/periods",
                           json={"name": "2024-02", "start_date": "2024-02-01", "end_date": "2024-02-29"})
    assert adjacent.status_code == 201
    names = [p["name"] for p in client.get(f"/organizations/{oid}/periods").json()]
    assert names == ["2024-01", "2024-02"]


def test_only_admins_manage_periods(client):
    oid, _, _ = setup(client)
    period = january(client, oid)
    auth_headers(client, "acct@example.com")
    client.post(f"/organizations/{oid}/members", json={"email": "acct@example.com", "role": "accountant"})
    acct = auth_headers(client, "acct@example.com")
    assert client.get(f"/organizations/{oid}/periods", headers=acct).status_code == 200
    assert client.post(f"/organizations/{oid}/periods/{period['id']}/close", headers=acct).status_code == 403
    assert client.post(f"/organizations/{oid}/periods", headers=acct,
                       json={"name": "x", "start_date": "2025-01-01", "end_date": "2025-01-31"}).status_code == 403
    outsider = auth_headers(client, "out@example.com")
    assert client.get(f"/organizations/{oid}/periods", headers=outsider).status_code == 404


def test_duplicate_entry_number_returns_conflict(client):
    oid, cash, inv = setup(client)
    client.post(f"/organizations/{oid}/journal-entries", json=entry(cash, inv, "JE-1", "2024-01-10"))
    dup = client.post(f"/organizations/{oid}/journal-entries", json=entry(cash, inv, "JE-1", "2024-01-11"))
    assert dup.status_code == 409
