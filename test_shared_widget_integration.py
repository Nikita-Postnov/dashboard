"""Execute production widget JS against real FastAPI routes and isolated shared_core SQLite.

Only Telegram identity validation is replaced with three synthetic users. Node uses
an accelerated clock; responses and mutations come from TestClient, never fixtures.
"""
import json
import pathlib
import queue
import shutil
import subprocess
import threading

import pytest
from fastapi.testclient import TestClient

import dashboard as D


def test_two_users_widget_sync(monkeypatch, tmp_path):
    node = shutil.which('node')
    if node is None:
        pytest.skip('Node.js is required for widget integration')
    root = pathlib.Path(__file__).resolve().parent
    candidates = [pathlib.Path(D._SHARED_CORE_PATH), root.parent / 'telegram-bot' / 'shared_core.py']
    core = next((candidate for candidate in candidates if candidate.is_file()), None)
    if core is None:
        pytest.skip('Install telegram-bot shared_core.py to run widget integration')
    monkeypatch.setattr(D, '_SHARED_CORE_PATH', str(core))
    monkeypatch.setattr(D, 'DB_PATH', str(tmp_path / 'shared.db'))
    monkeypatch.setattr(D, '_shared_mod', None)
    monkeypatch.setattr(D, '_verify_init_data', lambda value: int(value[4:]) if value.startswith('uid:') else None)
    monkeypatch.setattr(D, '_gate_uid_ok', lambda uid: uid in (111, 222, 333))
    users = tmp_path / 'users.json'
    users.write_text(json.dumps({'111': {'name': 'Owner'}, '222': {'name': 'Member'}, '333': {'name': 'Outsider'}}))
    D._shared().USERS_PATH = users
    #НП: Создаём таблицу напоминаний только во временной базе интеграционного теста.
    import re
    import sqlite3

    db_schema_path = core.with_name("db.py")
    assert db_schema_path.is_file(), f"Не найдена схема бота: {db_schema_path}"
    db_source = db_schema_path.read_text(encoding="utf-8")
    match = re.search(
        r"CREATE TABLE IF NOT EXISTS reminders\s*\(.*?\);",
        db_source,
        re.DOTALL,
    )
    assert match is not None, "Не найдена схема reminders"
    with sqlite3.connect(D.DB_PATH) as connection:
        connection.execute(match.group(0))
    messages = queue.Queue()
    with TestClient(D.app) as client, subprocess.Popen(
        [node, str(root / 'shared_widget_integration.cjs')], stdin=subprocess.PIPE,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding='utf-8',
    ) as process:
        def read_messages():
            for line in process.stdout:
                messages.put(line)
            messages.put(None)
        reader = threading.Thread(target=read_messages, daemon=True)
        reader.start()
        summary = None
        try:
            while True:
                line = messages.get(timeout=15)
                if line is None:
                    break
                message = json.loads(line)
                if 'summary' in message:
                    summary = message['summary']
                    continue
                response = client.request(
                    message['method'], message['url'], json=message.get('body'),
                    headers={'X-Telegram-Init-Data': 'uid:' + str(message['uid'])},
                )
                reply = {'id': message['id'], 'status': response.status_code, 'data': response.json()}
                process.stdin.write(json.dumps(reply) + '\n')
                process.stdin.flush()
            process.wait(timeout=5)
        finally:
            if process.poll() is None:
                process.kill()
                process.wait(timeout=5)
        assert process.returncode == 0, process.stderr.read()
        assert summary and summary.startswith('PASS:'), summary
