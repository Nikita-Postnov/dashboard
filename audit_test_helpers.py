"""Synthetic trash time travel for regression tests."""
import sqlite3
import time
from pathlib import Path
import tempfile

import record_trash


def expire_trash(db, kind, rid):
    # Refuse accidental edits outside the test temporary directory.
    path = Path(db).resolve()
    assert path.is_relative_to(Path(tempfile.gettempdir()).resolve())
    with sqlite3.connect(path) as connection:
        changed = connection.execute(
            "UPDATE np_personal_trash SET deleted_at=? WHERE kind=? AND rid=?",
            (int(time.time()) - record_trash.TTL - 1, kind, rid),
        ).rowcount
        assert changed == 1


def cleanup_after_grace(dashboard):
    """Advance the sweep clock without modifying actual file timestamps."""
    import attachment_cleanup
    return attachment_cleanup.cleanup(
        dashboard._ATTACH_DIR, dashboard._NOTES_PATH, dashboard._TODOS_PATH,
        dashboard.DB_PATH, dashboard._undo_pending_note_ids,
        dashboard._undo_pending_todo_ids, now=time.time()+attachment_cleanup._GRACE+1,
    )
