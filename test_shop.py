"""Список покупок в Mini App: CRUD + undo."""
import sys, os, json, tempfile, asyncio
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D


class Env:
    def __init__(self, items=None):
        fd, self.path = tempfile.mkstemp(suffix=".json"); os.close(fd)
        json.dump(items or [], open(self.path, "w", encoding="utf-8"), ensure_ascii=False)
        self._s = D._SHOP_PATH
        D._SHOP_PATH = self.path
        D._undo_last.update({"kind": None, "data": None, "ts": 0.0, "desc": ""})

    def read(self):
        return json.load(open(self.path, encoding="utf-8"))

    def teardown(self):
        D._SHOP_PATH = self._s
        D._undo_last.update({"kind": None, "data": None, "ts": 0.0, "desc": ""})
        try:
            os.unlink(self.path)
        except OSError:
            pass


def test_create_and_list():
    e = Env()
    try:
        r = asyncio.run(D.api_shop_create({"text": "хлеб"}))
        assert r["ok"] and r["id"] == 1

        lst = asyncio.run(D.api_shop_list())
        assert lst["active"] == 1 and lst["done"] == 0
        assert lst["items"][0]["text"] == "хлеб"
    finally:
        e.teardown()


def test_empty_text_rejected():
    e = Env()
    try:
        assert asyncio.run(D.api_shop_create({"text": "  "}))["ok"] is False
    finally:
        e.teardown()


def test_toggle_marks_bought():
    e = Env([{"id": 1, "text": "хлеб", "done": False}])
    try:
        r = asyncio.run(D.api_shop_toggle(1))
        assert r["ok"] and r["done"] is True
        item = e.read()[0]
        assert item["done"] is True and "done_at" in item

        r = asyncio.run(D.api_shop_toggle(1))     # обратно
        assert r["done"] is False
        assert "done_at" not in e.read()[0]
    finally:
        e.teardown()


def test_active_items_come_first():
    """Некупленные — сверху, купленные — снизу."""
    e = Env([
        {"id": 1, "text": "куплено", "done": True},
        {"id": 2, "text": "надо купить", "done": False},
    ])
    try:
        lst = asyncio.run(D.api_shop_list())
        assert lst["items"][0]["text"] == "надо купить"
        assert lst["items"][1]["text"] == "куплено"
    finally:
        e.teardown()


def test_delete_and_undo():
    e = Env([{"id": 1, "text": "хлеб", "done": False}])
    try:
        assert asyncio.run(D.api_shop_delete(1))["ok"]
        assert e.read() == []

        u = asyncio.run(D.api_undo())
        assert u["ok"] and u["restored"] == "shop"
        assert e.read()[0]["text"] == "хлеб"
    finally:
        e.teardown()


def test_clear_done_and_undo():
    e = Env([
        {"id": 1, "text": "хлеб", "done": True},
        {"id": 2, "text": "молоко", "done": True},
        {"id": 3, "text": "яйца", "done": False},
    ])
    try:
        r = asyncio.run(D.api_shop_clear_done())
        assert r["ok"] and r["count"] == 2
        assert [i["text"] for i in e.read()] == ["яйца"]

        u = asyncio.run(D.api_undo())
        assert u["ok"] and u["count"] == 2
        assert sorted(i["id"] for i in e.read()) == [1, 2, 3]
    finally:
        e.teardown()


def test_clear_done_when_nothing_bought():
    e = Env([{"id": 1, "text": "хлеб", "done": False}])
    try:
        r = asyncio.run(D.api_shop_clear_done())
        assert r["ok"] is False
    finally:
        e.teardown()


def test_delete_missing():
    e = Env()
    try:
        assert asyncio.run(D.api_shop_delete(99))["ok"] is False
    finally:
        e.teardown()


def test_shared_format_with_bot():
    """Формат совместим с shopping_addon бота: id/text/done/created_at."""
    e = Env()
    try:
        asyncio.run(D.api_shop_create({"text": "молоко"}))
        item = e.read()[0]
        for k in ("id", "text", "done", "created_at"):
            assert k in item, f"нет поля {k} — бот не прочитает"
    finally:
        e.teardown()
