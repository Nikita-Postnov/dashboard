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
