import json
import sqlite3
from pathlib import Path

import pytest

import miniapp_next as N


def chat(cid, content="hello", ts=100, more=False):
    msgs = [{"role": "user", "content": content, "ts": ts}]
    if more:
        msgs.append({"role": "assistant", "content": "answer", "ts": ts + 1})
    return {"id": cid, "title": content, "ts": ts, "msgs": msgs}


def test_sync_isolated_by_authenticated_user_id(tmp_path):
    path = tmp_path / "chats.sqlite3"
    assert len(N.sync_store(path, 101, [chat("cid101")], [])["chats"]) == 1
    assert N.sync_store(path, 202, [], [])["chats"] == []
    result = N.sync_store(path, 101, [], [])
    assert [item["id"] for item in result["chats"]] == ["cid101"]
    assert path.stat().st_mode & 0o077 == 0


def test_stale_updates_cannot_overwrite_newer_message(tmp_path):
    path = tmp_path / "chats.sqlite3"
    N.sync_store(path, 101, [chat("cid101", "new", 5000)], [])
    state = N.sync_store(path, 101, [chat("cid101", "stale", 2000)], [])
    assert state["chats"][0]["msgs"][0]["content"] == "new"


def test_tombstone_prevents_offline_chat_resurrection(tmp_path):
    path = tmp_path / "chats.sqlite3"
    N.sync_store(path, 101, [chat("cid101", "hello", 1000)], [])
    state = N.sync_store(path, 101, [], [{"id": "cid101", "ts": 2000}])
    assert state["chats"] == []
    state = N.sync_store(path, 101, [chat("cid101", "stale", 1500)], [])
    assert state["chats"] == []
    assert state["deleted"][0]["id"] == "cid101"


def test_same_timestamp_prefers_longer_completed_history(tmp_path):
    path = tmp_path / "chats.sqlite3"
    N.sync_store(path, 101, [chat("cid101", ts=500)], [])
    state = N.sync_store(path, 101, [chat("cid101", ts=500, more=True)], [])
    assert len(state["chats"][0]["msgs"]) == 2


@pytest.mark.parametrize("chats,deleted", [
    ([{"id": "bad'quote", "title": "bad", "msgs": [], "ts": 1}], []),
    ([{"id": "cid101", "title": "x", "msgs": [{"role": "system", "content": "x"}]}], []),
    ([chat("cid101", "x" * 8001)], []),
    ([chat("cid101")] * 2, []),
    ([], [{"id": "../escape", "ts": 1}]),
    ("not a list", []),
])
def test_rejects_malformed_sync_requests(tmp_path, chats, deleted):
    with pytest.raises(ValueError):
        N.sync_store(tmp_path / "chat.sqlite3", 101, chats, deleted)


class FakeRecords:
    def search(self, uid, query):
        assert uid == 101
        return {"notes": [{"id": 1, "text": "Список покупок: молоко"}],
                "todos": [], "checks": [], "reminders": []}


def test_unified_search_scopes_all_collections(tmp_path):
    main = tmp_path / "main.sqlite3"
    with sqlite3.connect(main) as c:
        c.execute("CREATE TABLE expenses(id INTEGER,user_id INTEGER,category TEXT,"
                  "note TEXT,amount REAL,day TEXT)")
        c.execute("INSERT INTO expenses VALUES(1,101,'food','Молоко',90,'2026-11-19')")
        c.execute("INSERT INTO expenses VALUES(2,202,'food','Молоко другое',900,'2026-11-19')")
        c.execute("CREATE TABLE np_personal_calendar_events("
                  "id INTEGER,user_id INTEGER,text TEXT,datetime_local TEXT)")
        c.execute("INSERT INTO np_personal_calendar_events VALUES(1,101,'Купить молоко','2026-11-20T10:00')")
        c.execute("INSERT INTO np_personal_calendar_events VALUES(2,202,'Молоко секрет','2026-11-20T10:00')")
    chats = tmp_path / "chat.sqlite3"
    N.sync_store(chats, 101, [chat("cid101", "молоко для кофе")], [])
    N.sync_store(chats, 202, [chat("cid202", "молоко чужое")], [])
    env = {"_record_features": FakeRecords(), "DB_PATH": main}
    result = N.unified_search(101, "молоко", env, path=chats)
    assert result["total"] == 4
    assert [x["id"] for x in result["groups"]["expenses"]] == [1]
    assert [x["id"] for x in result["groups"]["calendar"]] == [1]
    assert [x["id"] for x in result["groups"]["gpt"]] == ["cid101"]


def test_unified_search_validates_query(tmp_path):
    with pytest.raises(ValueError):
        N.unified_search(101, " ", {"_record_features": FakeRecords(), "DB_PATH": tmp_path})
    with pytest.raises(ValueError):
        N.unified_search(101, "x" * 151, {"_record_features": FakeRecords(), "DB_PATH": tmp_path})


class CollectionRecords:
    def collection(self, uid, kind):
        assert uid == 101
        return {
            "note": [
                {"id": 2, "text": "Заметка о встрече"},
                {"id": 1, "text": "Заметки по проекту"},
                {"id": 3, "text": "moloko delivery"},
            ],
            "todo": [{"id": 4, "text": "Подготовить презентацию"}],
            "check": [{"id": "список", "text": "Проверить документы",
                       "list": "Рабочий список"}],
            "reminder": [{"id": 6, "text": "Запланировать отпуск"}],
        }.get(kind, [])


def _search_fixture(tmp_path):
    main = tmp_path / "personal.sqlite3"
    with sqlite3.connect(main) as db:
        db.execute("CREATE TABLE expenses(id INTEGER,user_id INTEGER,category TEXT,"
                   "note TEXT,amount REAL,day TEXT)")
        db.execute("INSERT INTO expenses VALUES(1,101,'Транспорт','Бензин',100,'2026-11-19')")
        db.execute("INSERT INTO expenses VALUES(2,202,'Секрет','Бензин',200,'2026-11-19')")
        db.execute("CREATE TABLE np_personal_calendar_events("
                   "id INTEGER,user_id INTEGER,text TEXT,datetime_local TEXT)")
        db.execute("INSERT INTO np_personal_calendar_events "
                   "VALUES(1,101,'Календарь встреч','2026-11-20T10:00')")
        db.execute("INSERT INTO np_personal_calendar_events "
                   "VALUES(2,202,'Календарь чужой','2026-11-20T10:00')")
    chats = tmp_path / "chats.sqlite3"
    N.sync_store(chats, 101, [chat("cid101", "Планы по переезду")], [])
    N.sync_store(chats, 202, [chat("cid202", "Планы другого пользователя")], [])
    return {"DB_PATH": main, "_record_features": CollectionRecords()}, chats


@pytest.mark.parametrize("query,kind,rid", [
    ("pfvtnrb", "notes", 1),
    ("заметкм", "notes", 1),
    ("змаетки", "notes", 1),
    ("ьщдщлщ", "notes", 3),
    ("ghptynfwb.", "todos", 4),
    ("ljrevtyns", "checks", "список"),
    ("jngecr", "reminders", 6),
    (",typby", "expenses", 1),
    ("rjktylfhm", "calendar", 1),
    ("gkfys", "gpt", "cid101"),
])
def test_unified_search_recovers_layout_and_typos_in_all_groups(tmp_path, query, kind, rid):
    env, chats = _search_fixture(tmp_path)
    result = N.unified_search(101, query, env, path=chats)
    assert rid in [item["id"] for item in result["groups"][kind]], (query, result)
    if kind in ("expenses", "calendar", "gpt"):
        assert all(item["id"] not in (2, "cid202")
                   for item in result["groups"][kind])


def test_unified_search_ranks_exact_above_fuzzy_and_disables_short_fuzz(tmp_path):
    env, chats = _search_fixture(tmp_path)
    exact = N.unified_search(101, "заметки", env, path=chats)
    assert exact["groups"]["notes"][0]["id"] == 1
    assert not N._near_word("да", "за")
    assert not N._near_word("1234", "1235")
    assert not N._near_word("заметки", "транспорт")


def test_exact_tags_dates_task_steps_and_type_filter(tmp_path):
    env, chats = _search_fixture(tmp_path)
    calls = []
    class Records:
        def collection(self, uid, kind):
            assert uid == 101
            calls.append(kind)
            return {
                'note': [{'id': 1, 'text': 'Отчёт', 'tags': ['Работа'], 'created_at': '2026-12-20'},
                         {'id': 2, 'text': 'Работа', 'tags': ['Работать']},
                         {'id': 3, 'text': 'Другой #рабОта'}],
                'todo': [{'id': 4, 'text': 'План', 'plan_day': '2026-12-26', 'created_at':'2026-12-20',
                          'subtasks': [{'text': 'Проверить чертёж'}]}],
                'check': [{'id': 'Список', 'text': 'Проверки', 'subtasks': [{'t': 'Сверить ГОСТ'}]}],
            }.get(kind, [])
    env['_record_features'] = Records()
    result=N.unified_search(101,'#РАБОТА',env,path=chats,kind='notes')
    assert [r['id'] for r in result['groups']['notes']]==[1,3] and calls==['note']
    assert [r['id'] for r in N.unified_search(101,'чертеж проверить',env,path=chats)['groups']['todos']]==[4]
    assert [r['id'] for r in N.unified_search(101,'ГОСТ',env,path=chats)['groups']['checks']]==['Список']
    hit=N.unified_search(101,'26.12.2026',env,path=chats,kind='todos')['groups']['todos'][0]
    assert hit['id']==4 and hit['date']=='2026-12-26' and hit['date_label']=='План'
    assert N.unified_search(101,'',env,path=chats,kind='todos',after='2026-12-26',before='2026-12-26')['total']==1
    assert N.unified_search(101,'#работа 2026-12-20',env,path=chats)['total']==1
    with pytest.raises(ValueError,match='Неверная дата'):
        N.unified_search(101,'31.02.2026',env,path=chats)
    with pytest.raises(ValueError,match='тип записи'):
        N.unified_search(101,'тест',env,path=chats,kind='other')


def test_type_only_does_not_return_other_groups_with_same_text(tmp_path):
    env, chats = _search_fixture(tmp_path)
    results = N.unified_search(101,'',env,path=chats,kind='expenses')
    assert results['total']==1 and [r['id'] for r in results['groups']['expenses']]==[1]
    assert all(not items for group,items in results['groups'].items() if group!='expenses')
    # Full numeric dates are filters; other numbers are still regular text.
    assert N.unified_search(101,'100',env,path=chats,kind='expenses')['total']==1
    assert N.unified_search(101,'19.11.2026',env,path=chats,kind='expenses')['total']==1
