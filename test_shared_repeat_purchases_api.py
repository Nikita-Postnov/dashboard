from test_shared_api import cl, _setup, O, M, X


def test_repeat_purchases_api_preserves_amount_after_clear(cl):
    lid = _setup(cl)
    path = f"/api/shared/{lid}/repeat-purchases"
    assert cl(X, "GET", path)[0] == 403
    assert cl(None, "GET", path)[0] == 403
    iid = cl(O, "POST", f"/api/shared/{lid}/items", {"text": "Кофе", "quantity": "0.5", "unit": "кг"})[1]["ids"][0]
    assert cl(M, "PATCH", f"/api/shared/items/{iid}", {"done": True})[1]["ok"]
    assert cl(O, "POST", f"/api/shared/{lid}/clear_done")[1]["ok"]
    status, data = cl(M, "GET", path)
    assert status == 200 and data["ok"]
    assert len(data["items"]) == 1
    assert {k: data["items"][0][k] for k in ("text", "quantity", "unit")} == {
        "text": "Кофе", "quantity": "0.5", "unit": "кг"}
    assert cl(O, "GET", f"/api/shared/{lid}")[1]["items"] == []
    cl(O, "POST", f"/api/shared/{lid}/items", {"text": "кофе"})
    assert cl(M, "GET", path)[1]["items"] == []
    cl(M, "POST", f"/api/shared/{lid}/leave")
    assert cl(M, "GET", path)[0] == 403


def test_duplicate_guard_conflict_has_no_partial_writes(cl):
    lid = _setup(cl)
    path = f"/api/shared/{lid}/items"
    assert cl(O, "POST", path, {"text": "Молоко", "confirmed_duplicates": []})[1]["ok"]
    body = {"text": "МОЛОКО, Хлеб", "confirmed_duplicates": []}
    status, data = cl(M, "POST", path, body)
    assert status == 422 and data["duplicate_names"] == ["МОЛОКО"] and not data["ok"]
    assert len(cl(M, "GET", f"/api/shared/{lid}")[1]["items"]) == 1
    assert cl(M, "POST", path, dict(body, confirmed_duplicates=["молоко"]))[1]["ok"]
    assert len(cl(M, "GET", f"/api/shared/{lid}")[1]["items"]) == 3
    assert cl(X, "POST", path, body)[0] == 403
    assert cl(O, "POST", path, dict(body, confirmed_duplicates=None))[0] == 422

def test_duplicate_rejection_is_a_durable_receipt_without_writes(cl):
    lid = _setup(cl)
    path = f"/api/shared/{lid}/items"
    cl(O, "POST", path, {"text": "Кофе"})
    body = {"path": path, "body": {"text": "кофе", "confirmed_duplicates": []},
            "request_id": "guarded-duplicate-0001"}
    first = cl(M, "POST", "/api/workspace/create", body)
    assert first[0] == 422 and first[1]["duplicate_names"] == ["кофе"]
    assert cl(M, "POST", "/api/workspace/create", body) == first
    approved = dict(body, body=dict(body["body"], confirmed_duplicates=["кофе"]))
    assert cl(M, "POST", "/api/workspace/create", approved)[0] == 409
    approved["request_id"] = "guarded-duplicate-0002"
    assert cl(M, "POST", "/api/workspace/create", approved)[1]["ok"]
    assert len(cl(M, "GET", f"/api/shared/{lid}")[1]["items"]) == 2
