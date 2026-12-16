import base64
import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
import gift_ideas

def test_gifts(tmp_path):
    app = FastAPI()
    @app.middleware("http")
    async def identity(request: Request, call_next):
        request.state.uid = int(request.headers.get("x-test-uid", "0"))
        return await call_next(request)
    gift_ideas.register(app, {"DB_PATH": str(tmp_path / "test.sqlite"), "_gate_uid_ok": lambda uid: uid in (1, 2)})
    c = TestClient(app)
    a, b = {"x-test-uid":"1"}, {"x-test-uid":"2"}
    body = {"title":"Книга", "budget":12345, "due":"2027-01-01", "photo":"data:image/jpeg;base64,"+base64.b64encode(bytes.fromhex("ffd8ff")).decode()}
    assert c.get("/api/gift-ideas").status_code == 403
    result = c.post("/api/gift-ideas",json=body,headers=a)
    assert result.status_code == 200, result.text
    ident = result.json()["id"]
    path = "/api/gift-ideas/"+str(ident)
    assert c.get("/api/gift-ideas",headers=b).json()["items"] == []
    assert c.put(path,json=body,headers=b).status_code == 404
    assert c.delete(path,headers=b).status_code == 404
    assert c.get("/api/gift-ideas",headers=a).json()["items"][0]["photo"] == body["photo"]
    assert c.put(path,json=dict(body,status="archived"),headers=a).status_code == 200
    assert c.get("/api/gift-ideas",headers=a).json()["items"][0]["status"] == "archived"
    for invalid in ({"budget":True},{"due":"2027-02-30"},{"url":"javascript:alert(1)"},{"photo":"data:image/svg+xml;base64,AAAA"},{"title":""}):
        assert c.post("/api/gift-ideas",json=dict(body,**invalid),headers=a).status_code == 422
    assert c.delete(path,headers=a).status_code == 200
    assert c.get("/api/gift-ideas",headers=a).json()["items"] == []


def test_birthday_links(tmp_path):
    records = [
        {"user_id": 1, "name": "Александр"},
        {"user_id": 1, "name": "Александр"},
        {"user_id": 2, "name": "Александр"},
    ]
    assert gift_ideas.ensure_birthday_ids(records, 1)
    assert "birthday_id" not in records[2]
    first, second = [row["birthday_id"] for row in records[:2]]
    assert first != second
    assert not gift_ideas.ensure_birthday_ids(records, 1)
    assert gift_ideas.ensure_birthday_ids(records, 2)
    foreign = records[2]["birthday_id"]

    app = FastAPI()

    @app.middleware("http")
    async def identity(request: Request, call_next):
        request.state.uid = int(request.headers.get("x-test-uid", "0"))
        return await call_next(request)

    gift_ideas.register(app, {
        "DB_PATH": str(tmp_path / "test.sqlite"),
        "_gate_uid_ok": lambda uid: uid in (1, 2),
        "_gift_birthday_exists": lambda uid, ident: any(
            row["user_id"] == uid and row["birthday_id"] == ident for row in records
        ),
    })
    c = TestClient(app)
    a, b = {"x-test-uid": "1"}, {"x-test-uid": "2"}
    body = {"title": "Книга", "occasion": "День рождения — Александр"}
    manual = c.post("/api/gift-ideas", json=body, headers=a)
    assert manual.status_code == 200
    linked = c.post("/api/gift-ideas", json=dict(body, birthday_id=first), headers=a)
    assert linked.status_code == 200
    path = "/api/gift-ideas/" + str(linked.json()["id"])
    by_birthday = "/api/gift-ideas?birthday_id="
    assert [x["id"] for x in c.get(by_birthday + first, headers=a).json()["items"]] == [linked.json()["id"]]
    assert c.get(by_birthday + second, headers=a).json()["items"] == []
    assert c.get(by_birthday + first, headers=b).status_code == 422
    assert c.post("/api/gift-ideas", json=dict(body, birthday_id=foreign), headers=a).status_code == 422
    assert c.post("/api/gift-ideas", json=dict(body, birthday_id=1), headers=a).status_code == 422
    assert c.put(path, json=dict(body, birthday_id=second), headers=a).status_code == 200
    assert c.get(by_birthday + first, headers=a).json()["items"] == []
    assert len(c.get(by_birthday + second, headers=a).json()["items"]) == 1
    records.pop(0)
    records[0]["name"] = "Саша"
    assert not gift_ideas.ensure_birthday_ids(records, 1)
    assert len(c.get(by_birthday + second, headers=a).json()["items"]) == 1
    records.pop(0)
    assert c.get(by_birthday + second, headers=a).status_code == 422
    assert len(c.get("/api/gift-ideas", headers=a).json()["items"]) == 2
    assert c.put(path, json=dict(body, occasion="Новый год", birthday_id=None), headers=a).status_code == 200
    data = c.get("/api/gift-ideas", headers=a).json()["items"][0]
    assert data["birthday_id"] is None
    assert data["occasion"] == "Новый год"
