from tests.conftest import auth_headers


def setup(client):
    oid = client.post("/organizations", json={"name": "Books"}).json()["id"]
    wid = client.post(f"/organizations/{oid}/blockchain/wallets",
                      json={"chain_id": 1, "address": "0x" + "a" * 40}).json()["id"]
    event = {
        "tx_hash": "0x" + "1" * 64, "tx_type": "erc20", "source_event_id": "abc",
        "block_number": 1, "block_timestamp": "2024-01-01T00:00:00Z",
        "asset_symbol": "USDC", "amount": "5",
    }
    created = client.post(f"/organizations/{oid}/blockchain/wallets/{wid}/events",
                          json={"source": "etherscan_api", "events": [event]})
    assert created.status_code == 200, created.text
    return oid, wid, created.json()["events"][0]


def test_review_classifies_and_records_reviewer(client):
    oid, wid, event = setup(client)
    url = f"/organizations/{oid}/blockchain/events/{event['id']}"
    premature = client.patch(url, json={"review_status": "reviewed"})
    assert premature.status_code == 422
    done = client.patch(url, json={"classification": "transfer_in", "review_status": "reviewed",
                                   "review_note": "From exchange"})
    assert done.status_code == 200
    body = done.json()
    assert body["classification"] == "transfer_in" and body["reviewed_by_user_id"] and body["reviewed_at"]
    listed = client.get(f"/organizations/{oid}/blockchain/wallets/{wid}/events",
                        params={"review_status": "unreviewed"}).json()
    assert listed == []
    audit = client.get(f"/organizations/{oid}/audit-events",
                       params={"entity_type": "blockchain_event", "entity_id": event["id"]}).json()
    assert audit[0]["details"]["before"]["classification"] == "needs_review"

    reopened = client.patch(url, json={"review_status": "unreviewed"}).json()
    assert reopened["reviewed_by_user_id"] is None and reopened["classification"] == "transfer_in"


def test_review_permissions_and_validation(client):
    oid, _, event = setup(client)
    url = f"/organizations/{oid}/blockchain/events/{event['id']}"
    assert client.patch(url, json={}).status_code == 422
    assert client.patch(url, json={"classification": "not-a-class"}).status_code == 422
    auth_headers(client, "v@example.com")
    client.post(f"/organizations/{oid}/members", json={"email": "v@example.com", "role": "viewer"})
    viewer = auth_headers(client, "v@example.com")
    assert client.patch(url, headers=viewer, json={"classification": "spam"}).status_code == 403
    outsider = auth_headers(client, "o@example.com")
    assert client.patch(url, headers=outsider, json={"classification": "spam"}).status_code == 404


def test_batch_import_rejects_out_of_range_amounts_and_bad_identity(client):
    oid, wid, _ = setup(client)
    url = f"/organizations/{oid}/blockchain/wallets/{wid}/events"
    base = {"tx_hash": "0x" + "2" * 64, "block_number": 1, "block_timestamp": "2024-01-01T00:00:00Z",
            "asset_symbol": "X"}
    huge = {**base, "tx_type": "erc20", "log_index": 0, "amount": "100000000000000"}
    assert client.post(url, json={"source": "etherscan_api", "events": [huge]}).status_code == 422
    no_identity = {**base, "tx_type": "erc20", "amount": "1"}
    assert client.post(url, json={"source": "etherscan_api", "events": [no_identity]}).status_code == 422
    misplaced = {**base, "tx_type": "normal", "source_event_id": "x", "amount": "1"}
    assert client.post(url, json={"source": "etherscan_api", "events": [misplaced]}).status_code == 422
