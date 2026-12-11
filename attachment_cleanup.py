"""Conservative orphan cleanup. Never delete a directory during record publication."""
import json
import os
import re
import shutil
import sqlite3
import time
from contextlib import closing
from pathlib import Path

import quick_notes

# Protect legacy upload and undo paths which predate transactional attachment writes.
_GRACE = 3600

def _read(path, expected):
    # A missing store is not proof that every record was deleted.
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(data, expected):
        raise ValueError("Invalid storage")
    return data

def _ids(rows, prefix):
    if not isinstance(rows, list):
        raise ValueError("Invalid records")
    out = set()
    for item in rows:
        if not isinstance(item, dict) or type(item.get("id")) is not int or item["id"] <= 0:
            raise ValueError("Invalid record ID")
        out.add(prefix + str(item["id"]))
    return out

def _todos(data):
    alive = set()
    for value in data.values():
        if isinstance(value, dict):
            for rows in value.values():
                alive.update(_ids(rows, "todo_"))
        elif isinstance(value, list):
            alive.update(_ids(value, "todo_"))
        else:
            raise ValueError("Invalid task container")
    return alive

def _sweep(root, pattern, alive, now):
    count = 0
    for path in root.iterdir():
        if not pattern.fullmatch(path.name) or path.name in alive or path.is_symlink() or not path.is_dir():
            continue
        try:
            # Directory mtime protects newly created/modified files. Check child
            # mtimes too, including writes to existing files.
            if any(p.is_symlink() for p in path.iterdir()):
                continue
            newest = max([path.stat().st_mtime, path.stat().st_ctime] +
                         [max(p.stat().st_mtime, p.stat().st_ctime) for p in path.iterdir()])
            if newest > now - _GRACE:
                continue
            shutil.rmtree(path)
            count += 1
        except OSError:
            continue
    return count

def cleanup(attach_dir, notes_path, todos_path, db_path, pending_notes, pending_todos, now=None):
    root = Path(attach_dir)
    if not root.is_dir() or root.is_symlink():
        return 0
    now = time.time() if now is None else now
    removed = 0
    # Do not nest file locks: other record operations acquire only one.
    # Hold each lock for both enumeration of live IDs and physical removal.
    try:
        with quick_notes._locked(notes_path):
            alive = _ids(_read(notes_path, list), "") | pending_notes()
            removed += _sweep(root, re.compile(r"[0-9]+"), alive, now)
    except (OSError, ValueError, TypeError, sqlite3.Error):
        pass
    try:
        with quick_notes._locked(todos_path):
            alive = _todos(_read(todos_path, dict)) | pending_todos()
            removed += _sweep(root, re.compile(r"todo_[0-9]+"), alive, now)
    except (OSError, ValueError, TypeError, sqlite3.Error):
        pass
    try:
        # BEGIN IMMEDIATE serializes against create_reminder, including
        # file creation before the new database row is committed.
        with closing(sqlite3.connect(Path(db_path).resolve().as_uri()+"?mode=rw", uri=True, timeout=2)) as conn, conn:
            conn.execute("BEGIN IMMEDIATE")
            alive = {"rem_" + str(row[0]) for row in conn.execute("SELECT id FROM reminders")}
            # Archived reminders remain protected even if an external process
            # has removed the disabled row.
            if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='quick_reminder_archive'").fetchone():
                alive.update("rem_" + str(row[0]) for row in conn.execute("SELECT id FROM quick_reminder_archive"))
            removed += _sweep(root, re.compile(r"rem_[0-9]+"), alive, now)
    except (sqlite3.Error, OSError, ValueError, TypeError):
        pass
    return removed
