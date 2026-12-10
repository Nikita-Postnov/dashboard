import sqlite3
from contextlib import contextmanager
from types import SimpleNamespace
import pytest
import reminder_tg_cleanup as M


@pytest.fixture
def database(tmp_path):
    path = tmp_path / "reminders.db"
    with sqlite3.connect(path) as c:
        c.executescript("""
        CREATE TABLE reminders(id INTEGER PRIMARY KEY, user_id INTEGER, chat_id INTEGER,
          kind TEXT, enabled INTEGER, next_run_utc_ts INTEGER);
        CREATE TABLE rem_msgs(rem_id INTEGER,chat_id INTEGER,msg_id INTEGER,ts INTEGER);
        CREATE TABLE fired_action_claims(rem_id INTEGER,chat_id INTEGER,msg_id INTEGER,
          active INTEGER DEFAULT 1, PRIMARY KEY(chat_id,msg_id));
        CREATE TABLE reminder_delivery_attempts(reminder_id INTEGER,scheduled_ts INTEGER,
          telegram_message_id INTEGER,state TEXT);
        INSERT INTO reminders VALUES(1,111,100,'once',0,123);
        INSERT INTO reminder_delivery_attempts VALUES(1,123,101,'sent');
        INSERT INTO rem_msgs VALUES(1,100,101,20),(1,100,102,21),(1,100,102,21),
          (2,200,201,30);
        """)
    return path


def rows(db, table):
    with sqlite3.connect(db) as c:
        return c.execute("SELECT * FROM " + table + " ORDER BY 1,2,3").fetchall()


def stage(db):
    with sqlite3.connect(db) as c:
        return M.stage(c, 1)


def factory(results, requests):
    @contextmanager
    def make(**kwargs):
        def post(url, json):
            requests.append((url.rsplit("/", 1)[-1], json))
            result = results.pop(0)
            if isinstance(result, Exception):
                raise result
            return SimpleNamespace(status_code=result[0], json=lambda: result[1])
        yield SimpleNamespace(post=post)
    return make


def test_atomic_claim_and_stage(database):
    assert stage(database) == 2
    assert stage(database) == 0
    assert rows(database, "rem_msgs") == [(2, 200, 201, 30)]
    assert rows(database, M.TABLE) == [
        (1, 100, 101, "unmark", 0, 0), (1, 100, 102, "delete", 0, 0)]
    assert rows(database, "fired_action_claims") == [(1,100,101,1),(1,100,102,1)]


def test_rollback_preserves_messages(database):
    c = sqlite3.connect(database)
    try:
        c.execute("BEGIN IMMEDIATE")
        M.stage(c, 1)
        c.rollback()
    finally:
        c.close()
    assert len(rows(database, "rem_msgs")) == 4
    assert not rows(database, "fired_action_claims")


def test_failed_operation_survives_and_new_cycle_untouched(database):
    stage(database)
    requests = []
    failed = [(500, {"ok":False}), (200, {"ok":True})]
    assert M.drain(database, "test", None, 1, now=100,
                   client_factory=factory(failed, requests)) == 1
    assert requests[0] == ("editMessageReplyMarkup", {"chat_id":100,"message_id":101,
                                                         "reply_markup":{"inline_keyboard":[]}})
    assert requests[1] == ("deleteMessage", {"chat_id":100,"message_id":102})
    with sqlite3.connect(database) as c:
        c.execute("INSERT INTO rem_msgs VALUES(1,100,103,40)")
    assert len(rows(database, M.TABLE)) == 1
    assert M.drain(database, "test", None, now=110,
                   client_factory=factory([], requests)) == 0
    assert M.drain(database, "test", None, now=116,
                   client_factory=factory([(200,{"ok":True})], requests)) == 1
    assert rows(database, M.TABLE) == []
    assert (1,100,103,40) in rows(database, "rem_msgs")


def test_network_error_and_api_false_keep_queue(database):
    stage(database)
    assert M.drain(database, "test", None, now=100,
                   client_factory=factory([OSError(),(200,{"ok":False})], [])) == 0
    assert len(rows(database, M.TABLE)) == 2


def test_already_removed_messages_terminal(database):
    stage(database)
    assert M.drain(database, "test", None, now=100,
                   client_factory=factory([
                       (400,{"ok":False,"description":"Bad Request: message is not modified"}),
                       (400,{"ok":False,"description":"Bad Request: message to delete not found"})], [])) == 2


def test_rate_limit_respects_retry_after(database):
    stage(database)
    calls = []
    assert M.drain(database, "test", None, now=100,
                   client_factory=factory([(429,{"ok":False,"parameters":{"retry_after":90}})], calls)) == 0
    assert len(calls) == 1
    assert all(r[-1] >= 190 for r in rows(database, M.TABLE))


def test_disabled_delivered_once_scope(database):
    with sqlite3.connect(database) as c:
        assert M.acknowledge_delivered_once(c,111,1)
        assert not M.acknowledge_delivered_once(c,222,1)
        assert not M.acknowledge_delivered_once(c,111,2)
        M.stage(c,1)
        assert not M.acknowledge_delivered_once(c,111,1)


def test_separate_chat_keeps_each_original(database):
    with sqlite3.connect(database) as c:
        c.execute("INSERT INTO rem_msgs VALUES(1,300,301,23)")
        M.stage(c,1)
    assert [r[:4] for r in rows(database,M.TABLE)] == [
        (1,100,101,"unmark"),(1,100,102,"delete"),(1,300,301,"unmark")]
