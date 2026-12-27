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
