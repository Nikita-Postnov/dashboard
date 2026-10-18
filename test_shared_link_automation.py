"""НП: Серверные проверки предложения завершить разовое связанное напоминание."""
import sqlite3
import time
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

import dashboard as D
from test_creation_attachments import attachment_client  # noqa: F401
from test_shared_item_links import linked  # noqa: F401


def test_linked_reminder_kind_and_manual_completion(linked, monkeypatch):
    client, list_id, item_id, _note_id, database = linked
    #НП: Поле escalate_count используется штатным действием «Выполнено».
    with sqlite3.connect(database) as db:
        db.execute('ALTER TABLE reminders ADD COLUMN escalate_count INTEGER NOT NULL DEFAULT 0')
    monkeypatch.setattr(D, '_tg_cleanup_rem_msgs', lambda rid: 0)

    when = (datetime.now(ZoneInfo('Europe/Moscow')) + timedelta(hours=2)).strftime('%Y-%m-%dT%H:%M')
    created = client.post('/api/reminders', json={'text':'Купить корм', 'datetime':when}).json()
    assert created['ok']
    rid = created['id']
    assert client.post(f'/api/records/reminder/{rid}/links',
                       json={'type':'shared_item','id':item_id}).json()['ok']

    #НП: Клиент читает kind и status, чтобы не завершать повторяющиеся напоминания.
    linked_items = client.get(f'/api/records/shared_item/{item_id}/links').json()['items']
    assert len(linked_items) == 1
    assert linked_items[0]['id'] == rid
    assert linked_items[0]['kind'] == 'once'
    assert linked_items[0]['status'] == 'active'

    with sqlite3.connect(database) as db:
        before = db.execute('SELECT text,next_run_utc_ts,enabled FROM reminders WHERE id=?',(rid,)).fetchone()
    assert before[2] == D.ENABLED_ACTIVE

    #НП: Обычное выполнение общего пункта не изменяет состояние напоминания.
    assert client.patch(f'/api/shared/items/{item_id}',json={'done':True}).json()['ok']
    with sqlite3.connect(database) as db:
        untouched = db.execute('SELECT text,next_run_utc_ts,enabled FROM reminders WHERE id=?',(rid,)).fetchone()
    assert before == untouched

    #НП: Напоминание завершается только отдельным подтверждённым API-действием.
    assert client.post(f'/api/reminders/{rid}/done').json()['ok']
    with sqlite3.connect(database) as db:
        after = db.execute('SELECT text,next_run_utc_ts,enabled FROM reminders WHERE id=?',(rid,)).fetchone()
    assert after[:2] == before[:2]
    assert after[2] == D.ENABLED_DISABLED
    assert client.get(f'/api/records/shared_item/{item_id}/links').json()['items'] == []


def test_reminder_recurrence_kind_is_visible_in_linked_record(linked):
    client, list_id, item_id, _note_id, database = linked
    #НП: Повторяющиеся напоминания распознаются и не попадают в список завершения.
    with sqlite3.connect(database) as db:
        cur = db.execute(
            "INSERT INTO reminders(chat_id,user_id,thread_id,text,kind,next_run_utc_ts,"
            "enabled,created_at_utc_ts,source,interval_seconds,weekday_time_hhmm)"
            "VALUES(111,111,NULL,'Повторение','weekly',?,1,?,'tg',NULL,'0|09:00')",
            (int(time.time())+3600,int(time.time()))
        )
        rid = cur.lastrowid
    assert client.post(f'/api/records/reminder/{rid}/links',
                       json={'type':'shared_item','id':item_id}).json()['ok']
    items = client.get(f'/api/records/shared_item/{item_id}/links').json()['items']
    assert len(items)==1
    assert items[0]['kind']=='weekly'
