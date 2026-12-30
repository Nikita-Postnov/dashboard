"""Existing plans: preparation is owner-scoped and does not create calendar events."""
import json
import time
from test_creation_attachments import attachment_client
from test_auth_signatures import keys  # noqa: F401


def plan(client, when=None, text="Мюзикл"):
    result = client.post("/api/workspace/create", json={
        "path": "/api/todos", "body": {"text": text, "list": "Планы на день",
                                        "plan_day": "2030-01-02", "plan_time": when},
        "request_id": "plan-preparation-original-" + str(time.time_ns())})
    assert result.status_code == 200 and result.json()["ok"], result.text
    return result.json()["id"]


def test_plan_preparation_existing_plan_unchanged(attachment_client):
    client, notes, todos, _, db, _ = attachment_client
    eid = plan(client)
    path = f"/api/calendar/plans/{eid}/preparation"
    original = client.get(path).json()["event"]
    assert original["datetime"] is None and original["day"] == "2030-01-02"
    before = todos.read_bytes()
    assert client.get(path).headers["cache-control"] == "no-store"
    assert todos.read_bytes() == before
    foreign = {"X-Telegram-Init-Data": "uid:333"}
    assert client.get(path, headers=foreign).status_code == 404
    body = {"location": "Театр", "route_url": "https://example.test/route", "expected": original["version"]}
    assert client.patch(path, json=body, headers=foreign).status_code == 404
    assert client.patch(path, json={**body, "route_url": "javascript:alert(1)"}).status_code == 422
    saved = client.patch(path, json=body)
    assert saved.status_code == 200, saved.text
    assert saved.json()["event"]["location"] == "Театр"
    assert client.patch(path, json=body).status_code == 409
    own = client.get("/api/todos").json()
    assert len(own) == 1 and own[0]["id"] == eid and own[0]["plan_time"] is None
    assert own[0]["plan_day"] == "2030-01-02"
    assert client.get("/api/calendar/2030/1").json()["days"]["2"][0]["type"] == "plan"
    key = client.post(f"/api/records/todo/{eid}/prepare-link").json()["key"]
    link = {"type": "todo", "id": eid, "key": key}
    for path2, data, token in (
        ("/api/todos", {"text": "Распечатать билеты", "list": "default"}, "plan-prep-task-00001"),
        ("/api/reminders", {"text": "Выходить: Мюзикл", "at_ts": int(time.time()) + 3600}, "plan-prep-rem-000001")
    ):
        envelope = {"path": path2, "body": dict(data, link_to=link), "request_id": token}
        r = client.post("/api/workspace/create", json=envelope)
        assert r.status_code == 200 and r.json()["ok"], r.text
        assert client.post("/api/workspace/create", json=envelope).json() == r.json()
    record = {"type": "note", "text": "Билеты", "request_id": "plan-prep-file-00001", "link_to": link}
    def upload():
        return client.post("/api/workspace/attachments", data={"record": json.dumps(record)},
                           files=[("files", ("ticket.pdf", b"fixture", "application/pdf"))])
    r = upload()
    assert r.status_code == 200 and r.json()["ok"], r.text
    assert upload().json() == r.json()
    ticket = r.json()["id"]
    aid = r.json()["attachments"][0]["id"]
    sheet = client.get(path).json()
    assert sorted(x["type"] for x in sheet["items"]) == ["note", "reminder", "todo"]
    assert client.get(f"/api/notes/{ticket}/attach/{aid}").content == b"fixture"
    assert client.get(f"/api/notes/{ticket}/attach/{aid}", headers=foreign).status_code == 404
    assert client.put(f"/api/todos/{eid}", json={"text": "Новый мюзикл", "list": "Планы на день",
                    "plan_day": "2030-01-03", "plan_time": "17:00"}).json()["ok"]
    updated = client.get(path).json()["event"]
    assert updated["datetime"] == "2030-01-03T17:00" and updated["location"] == "Театр"
    assert updated["version"] != saved.json()["event"]["version"]
    assert client.delete(f"/api/todo/{eid}").json()["ok"]
    assert client.get(path).status_code == 404
    trash = next(x for x in client.get("/api/trash").json()["items"] if x["kind"] == "todo" and x["id"] == eid)
    assert client.post("/api/trash/batch", json={"action": "restore", "tokens": [trash["token"]]}).json()["ok"]
    restored = client.get(path).json()
    assert restored["event"]["location"] == "Театр" and len(restored["items"]) == 3


def test_not_a_plan_and_duplicate_id_rejected(attachment_client):
    client, _, todos, _, _, _ = attachment_client
    eid = plan(client, "19:00")
    row = json.loads(todos.read_text())
    own = row["111"]["Планы на день"]
    own[0]["plan_day"] = None
    todos.write_text(json.dumps(row))
    assert client.get(f"/api/calendar/plans/{eid}/preparation").status_code == 404
    own[0]["plan_day"] = "2030-01-02"
    own.append(dict(own[0]))
    todos.write_text(json.dumps(row))
    assert client.get(f"/api/calendar/plans/{eid}/preparation").status_code == 409
