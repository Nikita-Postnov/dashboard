"""Read-only journal API: scope, status semantics and no side effects."""
import sqlite3

from miniapp_delivery_status import read_delivery


def _database(tmp_path):
    path = tmp_path / "reminders.db"
    with sqlite3.connect(path) as conn:
        conn.executescript("""
            CREATE TABLE reminders (
                id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL,
                text TEXT, vk_peer_id INTEGER
            );
            CREATE TABLE reminder_delivery_attempts (
                id INTEGER PRIMARY KEY, reminder_id INTEGER,
                scheduled_ts INTEGER, state TEXT,
                created_ts INTEGER, completed_ts INTEGER,
                error_type TEXT
            );
            CREATE TABLE rem_vk_msgs (
                rem_id INTEGER, ts INTEGER
            );
        """)
        conn.executemany(
            "INSERT INTO reminders(id,user_id,text,vk_peer_id) VALUES(?,?,?,?)",
            [(1, 10, "Мой текст", 5), (2, 20, "Секрет другого", 8),
             (3, 10, "Без VK", None)],
        )
        conn.executemany(
            "INSERT INTO reminder_delivery_attempts "
            "(id,reminder_id,scheduled_ts,state,created_ts,completed_ts,error_type) "
            "VALUES(?,?,?,?,?,?,?)",
            [(1, 1, 900, "sent", 1000, 1001, None),
             (2, 2, 900, "sent", 1001, 1002, None),
             (3, 3, 950, "uncertain", 1003, 1004, "NetworkError")],
        )
        conn.execute("INSERT INTO rem_vk_msgs(rem_id,ts) VALUES(?,?)", (1, 1002))
    return path


def test_delivery_statuses_are_scoped_to_signed_account(tmp_path):
    path = _database(tmp_path)
    mine = read_delivery(path, 10)
    assert mine["ok"] is True
    assert {it["id"] for it in mine["items"]} == {1, 3}
    assert "Секрет другого" not in str(mine)
    by_id = {it["id"]: it for it in mine["items"]}
    assert by_id[1]["telegram"] == "sent"
    assert by_id[1]["vk"] == "recorded"
    assert by_id[3]["telegram"] == "uncertain"
    assert by_id[3]["vk"] == "not_configured"
    assert by_id[3]["error_type"] == "NetworkError"
    assert read_delivery(path, 20)["items"][0]["id"] == 2


def test_missing_vk_row_is_unknown_not_failed(tmp_path):
    path = _database(tmp_path)
    with sqlite3.connect(path) as conn:
        conn.execute("DELETE FROM rem_vk_msgs")
    item = [it for it in read_delivery(path, 10)["items"] if it["id"] == 1][0]
    assert item["vk"] == "unknown"


def test_deleted_reminder_is_not_disclosed_or_attributed(tmp_path):
    path = _database(tmp_path)
    with sqlite3.connect(path) as conn:
        conn.execute("DELETE FROM reminders WHERE id=1")
    result = read_delivery(path, 10)
    assert [it["id"] for it in result["items"]] == [3]


def test_unavailable_journal_fails_without_creating_schema(tmp_path):
    path = tmp_path / "missing.db"
    try:
        read_delivery(path, 10)
        assert False, "Missing DB must fail"
    except sqlite3.OperationalError:
        pass
    assert not path.exists()


def test_limit_is_bounded_and_existing_tables_unchanged(tmp_path):
    path = _database(tmp_path)
    before = path.read_bytes()
    assert len(read_delivery(path, 10, 0)["items"]) == 1
    assert len(read_delivery(path, 10, 5000)["items"]) == 2
    assert path.read_bytes() == before


def test_endpoint_does_not_fall_back_to_owner_on_missing_auth(tmp_path):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from miniapp_delivery_status import register

    path = _database(tmp_path)
    app = FastAPI()
    register(app, path)
    with TestClient(app) as client:
        response = client.get("/api/delivery/reminders")
        assert response.status_code == 403
        assert response.json()["error"] == "unauthorized"
        assert response.headers["cache-control"] == "no-store"


def test_endpoint_returns_only_signed_user_rows(tmp_path):
    from fastapi import FastAPI, Request
    from fastapi.testclient import TestClient
    from miniapp_delivery_status import register

    path = _database(tmp_path)
    app = FastAPI()

    @app.middleware("http")
    async def fake_verified_user(request: Request, call_next):
        request.state.uid = 10
        return await call_next(request)

    register(app, path)
    with TestClient(app) as client:
        response = client.get("/api/delivery/reminders")
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        assert {row["id"] for row in response.json()["items"]} == {1, 3}
        assert "Секрет другого" not in response.text


def test_no_vk_table_is_not_a_delivery_failure(tmp_path):
    path = _database(tmp_path)
    with sqlite3.connect(path) as conn:
        conn.execute("DROP TABLE rem_vk_msgs")
    mine = read_delivery(path, 10)
    status = next(x for x in mine["items"] if x["id"] == 1)
    assert status["vk"] == "unknown"


def test_filter_specific_reminder_before_limit_and_preserve_owner_scope(tmp_path):
    path = _database(tmp_path)
    filtered = read_delivery(path, 10, limit=1, reminder_id=1)
    assert [item["id"] for item in filtered["items"]] == [1]
    assert read_delivery(path, 10, reminder_id=2)["items"] == []
    assert read_delivery(path, 20, reminder_id=1)["items"] == []
    assert read_delivery(path, 10, reminder_id=999)["items"] == []
