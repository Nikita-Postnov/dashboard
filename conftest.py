"""Locate shared bot modules in a sibling checkout or an explicit test path."""
import os
from pathlib import Path

import pytest


@pytest.fixture(autouse=True)
def shared_module_paths(monkeypatch, tmp_path):
    import dashboard as D
    monkeypatch.setattr(D, "_NOTE_SEQ_PATH", str(tmp_path / "notes_seq.txt"))
    # Startup migrations must never open the live reminders DB during tests.
    monkeypatch.setattr(D, "DB_PATH", str(tmp_path / "reminders.sqlite3"))
    for setting, filename, content in (
        ("_NOTES_PATH", "notes.json", "[]"),
        ("_TODOS_PATH", "todos.json", "{}"),
    ):
        fixture_file = tmp_path / filename
        fixture_file.write_text(content, encoding="utf-8")
        monkeypatch.setattr(D, setting, str(fixture_file))

    # Some older test helpers use mkstemp() rather than the canonical
    # notes.json/todos.json basename. Recognise only the configured fixture
    # files; retain the production kind resolver for everything else.
    import record_history
    real_kind = record_history.kind_for
    def fixture_kind(path):
        source = Path(path).absolute()
        if source == Path(D._NOTES_PATH).absolute():
            return "note"
        if source == Path(D._TODOS_PATH).absolute():
            return "todo"
        return real_kind(path)
    monkeypatch.setattr(record_history, "kind_for", fixture_kind)

    candidates = [Path(os.environ["NPCORE_BOT_DIR"])] if os.environ.get("NPCORE_BOT_DIR") else [
        Path(__file__).resolve().parent.parent / "telegram-bot", Path("/root/telegram_bot")]
    bot = None
    for path in candidates:
        try:
            if (path / "shared_core.py").is_file():
                bot = path.resolve()
                break
        except PermissionError:
            if os.environ.get("NPCORE_BOT_DIR"):
                raise
    if bot:
        for setting, module in (("_SHARED_CORE_PATH", "shared_core"), ("_SUBS_CORE_PATH", "subs_core"),
                                ("_WATCH_CORE_PATH", "watch_core"), ("_RU_DICT_PATH", "ru_dict")):
            monkeypatch.setattr(D, setting, str(bot / (module + ".py")))
    import json_storage
    token = json_storage.begin_request()
    yield
    json_storage.end_request(token)


@pytest.fixture(autouse=True)
def isolated_widget_push(monkeypatch, tmp_path):
    """Keep server credentials and automatic FCM delivery out of every test."""
    import dashboard as D
    import widget_push

    path = tmp_path / "firebase-not-configured.json"
    monkeypatch.setenv("NPCORE_FIREBASE_CREDENTIALS", str(path))
    dispatcher = D.app.state.widget_push
    monkeypatch.setattr(dispatcher, "sender", widget_push.Sender(path))
    # Queue tests explicitly step their own dispatcher with a controlled sender.
    monkeypatch.setattr(dispatcher, "start", lambda: None)

