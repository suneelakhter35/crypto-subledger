from datetime import datetime, timedelta, timezone

from sqlalchemy import update

from app.models import ApiToken
from tests.conftest import PASSWORD, TestingSession, auth_headers


def make_org(client, name="Books"):
    response = client.post("/organizations", json={"name": name})
    assert response.status_code == 201
    return response.json()


def add_member(client, org_id, email, role):
    auth_headers(client, email)  # make sure the user exists
    response = client.post(f"/organizations/{org_id}/members", json={"email": email, "role": role})
    assert response.status_code == 201, response.text
    return response.json()


# --- authentication -------------------------------------------------------

def test_register_login_me_logout(anon_client):
    created = anon_client.post("/auth/register", json={"email": "A@Example.com ", "password": PASSWORD})
    assert created.status_code == 201
    assert created.json()["email"] == "a@example.com"
    assert "password" not in created.text

    headers = auth_headers(anon_client, "a@example.com")
    assert anon_client.get("/auth/me", headers=headers).json()["email"] == "a@example.com"

    assert anon_client.post("/auth/logout", headers=headers).status_code == 204
    assert anon_client.get("/auth/me", headers=headers).status_code == 401


def test_duplicate_email_and_weak_password_rejected(anon_client):
    anon_client.post("/auth/register", json={"email": "a@example.com", "password": PASSWORD})
    dup = anon_client.post("/auth/register", json={"email": "a@example.com", "password": PASSWORD})
    assert dup.status_code == 409
    weak = anon_client.post("/auth/register", json={"email": "b@example.com", "password": "short"})
    assert weak.status_code == 422
    bad_email = anon_client.post("/auth/register", json={"email": "not-an-email", "password": PASSWORD})
    assert bad_email.status_code == 422


def test_wrong_password_and_unknown_user_get_same_error(anon_client):
    anon_client.post("/auth/register", json={"email": "a@example.com", "password": PASSWORD})
    wrong = anon_client.post("/auth/login", json={"email": "a@example.com", "password": "nope"})
    unknown = anon_client.post("/auth/login", json={"email": "z@example.com", "password": "nope"})
    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json() == unknown.json()


def test_expired_and_garbage_tokens_rejected(anon_client):
    headers = auth_headers(anon_client, "a@example.com")
    assert anon_client.get("/auth/me", headers={"Authorization": "Bearer garbage"}).status_code == 401
    with TestingSession() as db:
        db.execute(update(ApiToken).values(expires_at=datetime.now(timezone.utc) - timedelta(seconds=1)))
        db.commit()
    assert anon_client.get("/auth/me", headers=headers).status_code == 401


def test_signup_can_be_disabled(anon_client, monkeypatch):
    monkeypatch.setenv("AUTH_ALLOW_SIGNUP", "false")
    response = anon_client.post("/auth/register", json={"email": "a@example.com", "password": PASSWORD})
    assert response.status_code == 403


def test_organization_routes_require_authentication(anon_client):
    assert anon_client.post("/organizations", json={"name": "X"}).status_code == 401
    assert anon_client.get("/organizations/some-id/accounts").status_code == 401
    assert anon_client.get("/organizations/some-id/blockchain/wallets").status_code == 401


# --- tenant isolation -----------------------------------------------------

def test_non_member_cannot_see_or_change_another_tenant(client):
    org = make_org(client)
    org_id = org["id"]
    cash = client.post(f"/organizations/{org_id}/accounts", json={
        "code": "1000", "name": "Cash", "account_type": "asset"}).json()
    wallet = client.post(f"/organizations/{org_id}/blockchain/wallets",
                         json={"chain_id": 1, "address": "0x" + "a" * 40}).json()

    intruder = auth_headers(client, "intruder@example.com")
    paths = [
        ("get", f"/organizations/{org_id}"),
        ("get", f"/organizations/{org_id}/accounts"),
        ("get", f"/organizations/{org_id}/trial-balance"),
        ("get", f"/organizations/{org_id}/members"),
        ("get", f"/organizations/{org_id}/blockchain/wallets"),
        ("get", f"/organizations/{org_id}/blockchain/wallets/{wallet['id']}/events"),
        ("post", f"/organizations/{org_id}/journal-entries/whatever/post"),
    ]
    for method, path in paths:
        response = getattr(client, method)(path, headers=intruder)
        assert response.status_code == 404, (path, response.status_code)

    # Same response as an organization that does not exist at all.
    assert client.get("/organizations/missing/accounts", headers=intruder).status_code == 404
    write = client.post(f"/organizations/{org_id}/accounts", headers=intruder,
                        json={"code": "9", "name": "x", "account_type": "asset"})
    assert write.status_code == 404
    assert cash["organization_id"] == org_id


def test_organization_list_only_shows_memberships(client):
    make_org(client, "Mine")
    other = auth_headers(client, "other@example.com")
    client.post("/organizations", json={"name": "Theirs"}, headers=other)
    names = [o["name"] for o in client.get("/organizations").json()]
    assert names == ["Mine"]
    assert client.get("/organizations").json()[0]["role"] == "owner"


# --- roles ----------------------------------------------------------------

def test_viewer_can_read_but_not_write(client):
    org_id = make_org(client)["id"]
    add_member(client, org_id, "viewer@example.com", "viewer")
    viewer = auth_headers(client, "viewer@example.com")
    assert client.get(f"/organizations/{org_id}/accounts", headers=viewer).status_code == 200
    assert client.get(f"/organizations/{org_id}/trial-balance", headers=viewer).status_code == 200
    denied = client.post(f"/organizations/{org_id}/accounts", headers=viewer,
                         json={"code": "1", "name": "Cash", "account_type": "asset"})
    assert denied.status_code == 403
    denied = client.post(f"/organizations/{org_id}/blockchain/wallets", headers=viewer,
                         json={"chain_id": 1, "address": "0x" + "b" * 40})
    assert denied.status_code == 403


def test_accountant_can_write_but_not_manage_members(client):
    org_id = make_org(client)["id"]
    add_member(client, org_id, "acct@example.com", "accountant")
    acct = auth_headers(client, "acct@example.com")
    created = client.post(f"/organizations/{org_id}/accounts", headers=acct,
                          json={"code": "1", "name": "Cash", "account_type": "asset"})
    assert created.status_code == 201
    auth_headers(client, "new@example.com")
    denied = client.post(f"/organizations/{org_id}/members", headers=acct,
                         json={"email": "new@example.com", "role": "viewer"})
    assert denied.status_code == 403


def test_admin_cannot_escalate_to_owner_or_touch_owner(client):
    org_id = make_org(client)["id"]
    owner_membership = client.get(f"/organizations/{org_id}/members").json()[0]
    admin_membership = add_member(client, org_id, "admin@example.com", "admin")
    admin = auth_headers(client, "admin@example.com")

    auth_headers(client, "new@example.com")
    grant_owner = client.post(f"/organizations/{org_id}/members", headers=admin,
                              json={"email": "new@example.com", "role": "owner"})
    assert grant_owner.status_code == 403
    self_promote = client.patch(f"/organizations/{org_id}/members/{admin_membership['id']}",
                                headers=admin, json={"role": "owner"})
    assert self_promote.status_code == 403
    demote_owner = client.patch(f"/organizations/{org_id}/members/{owner_membership['id']}",
                                headers=admin, json={"role": "viewer"})
    assert demote_owner.status_code == 403
    remove_owner = client.delete(f"/organizations/{org_id}/members/{owner_membership['id']}",
                                 headers=admin)
    assert remove_owner.status_code == 403

    ok = client.post(f"/organizations/{org_id}/members", headers=admin,
                     json={"email": "new@example.com", "role": "accountant"})
    assert ok.status_code == 201


def test_last_owner_cannot_be_removed_or_demoted(client):
    org_id = make_org(client)["id"]
    owner_membership = client.get(f"/organizations/{org_id}/members").json()[0]
    demote = client.patch(f"/organizations/{org_id}/members/{owner_membership['id']}",
                          json={"role": "admin"})
    assert demote.status_code == 409
    remove = client.delete(f"/organizations/{org_id}/members/{owner_membership['id']}")
    assert remove.status_code == 409

    second = add_member(client, org_id, "co-owner@example.com", "owner")
    assert client.patch(f"/organizations/{org_id}/members/{owner_membership['id']}",
                        json={"role": "admin"}).status_code == 200
    assert second["role"] == "owner"


def test_removed_member_loses_access(client):
    org_id = make_org(client)["id"]
    membership = add_member(client, org_id, "temp@example.com", "accountant")
    temp = auth_headers(client, "temp@example.com")
    assert client.get(f"/organizations/{org_id}/accounts", headers=temp).status_code == 200
    assert client.delete(f"/organizations/{org_id}/members/{membership['id']}").status_code == 204
    assert client.get(f"/organizations/{org_id}/accounts", headers=temp).status_code == 404
