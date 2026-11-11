"""Persistent account-scoped novelty tracking for the online meme feed.

Only short meme identifiers and a search cursor are stored. No media, URLs,
search terms, or provider responses are persisted.
"""
import hashlib
import re
import secrets
import sqlite3
from contextlib import closing
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent / "Data" / "meme_feed.sqlite3"
QUERIES = (
    "смешные мемы", "новые мемы", "мемы приколы картинки",
    "интернет мемы", "забавные мемы", "смешные картинки",
    "русские мемы", "мемы дня",
)
MAX_SEEN = 2000
MAX_ATTEMPTS = 6
ID_RE = re.compile(r"^[0-9a-f]{16}$")


def _scope(query):
    return hashlib.sha256(query.strip().casefold().encode("utf-8")).hexdigest()[:24]


def _db(path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(path, timeout=15)
    connection.execute("PRAGMA busy_timeout=15000")
    connection.execute(
        "CREATE TABLE IF NOT EXISTS meme_feed_cursor ("
        "user_id INTEGER NOT NULL, kind TEXT NOT NULL, query_key TEXT NOT NULL, "
        "cursor INTEGER NOT NULL, "
        "PRIMARY KEY(user_id, kind, query_key))"
    )
    connection.execute(
        "CREATE TABLE IF NOT EXISTS meme_feed_seen ("
        "user_id INTEGER NOT NULL, kind TEXT NOT NULL, query_key TEXT NOT NULL, "
        "meme_id TEXT NOT NULL, "
        "PRIMARY KEY(user_id, kind, query_key, meme_id))"
    )
    return connection


def _claim(path, user_id, kind, scope, custom_query, seed_ids):
    with closing(_db(path)) as db:
        with db:
            db.execute("BEGIN IMMEDIATE")
            #НП: Переносим прежнюю локальную историю, если WebView её сохранил.
            for meme_id in seed_ids[:MAX_SEEN]:
                if isinstance(meme_id, str) and ID_RE.fullmatch(meme_id):
                    db.execute(
                        "INSERT OR IGNORE INTO meme_feed_seen VALUES (?, ?, ?, ?)",
                        (user_id, kind, scope, meme_id),
                    )
            row = db.execute(
                "SELECT cursor FROM meme_feed_cursor WHERE user_id=? AND kind=? AND query_key=?",
                (user_id, kind, scope),
            ).fetchone()
            cursor = row[0] if row else (0 if custom_query else secrets.randbelow(80))
            db.execute(
                "INSERT INTO meme_feed_cursor VALUES (?, ?, ?, ?) "
                "ON CONFLICT(user_id,kind,query_key) DO UPDATE SET cursor=excluded.cursor",
                (user_id, kind, scope, cursor + 1),
            )
    return cursor


def _accept(path, user_id, kind, scope, candidates):
    accepted = []
    with closing(_db(path)) as db:
        with db:
            db.execute("BEGIN IMMEDIATE")
            for item in candidates:
                meme_id = item.get("id") if isinstance(item, dict) else None
                if not isinstance(meme_id, str) or not ID_RE.fullmatch(meme_id):
                    continue
                result = db.execute(
                    "INSERT OR IGNORE INTO meme_feed_seen VALUES (?, ?, ?, ?)",
                    (user_id, kind, scope, meme_id),
                )
                if result.rowcount:
                    accepted.append(item)
            #НП: Храним не более 2000 идентификаторов на подборку.
            db.execute(
                "DELETE FROM meme_feed_seen WHERE user_id=? AND kind=? AND query_key=? "
                "AND rowid NOT IN ("
                "SELECT rowid FROM meme_feed_seen WHERE user_id=? AND kind=? AND query_key=? "
                "ORDER BY rowid DESC LIMIT ?)",
                (user_id, kind, scope, user_id, kind, scope, MAX_SEEN),
            )
    return accepted


def next_batch(user_id, query, kind, proxy, search, normalize, *,
               db_path=None, seed_ids=()):
    """Return unseen results even after the MiniApp/WebView has been recreated."""
    if kind not in ("image", "gif", "video") or not isinstance(query, str) or len(query) > 160:
        raise ValueError("Invalid feed selection")
    if not isinstance(user_id, int) or user_id <= 0:
        raise ValueError("Invalid account")
    scope = _scope(query)
    path = DB_PATH if db_path is None else Path(db_path)
    custom_query = query.strip()
    failed = 0
    attempts = 2 if kind == 'video' else MAX_ATTEMPTS
    for _ in range(attempts):
        cursor = _claim(path, user_id, kind, scope, custom_query, seed_ids)
        page = 1 if kind == 'video' else cursor % 10 + 1
        words = custom_query or QUERIES[(cursor // 10) % len(QUERIES)]
        try:
            rows = search(words, kind, page, proxy)
        except Exception:
            failed += 1
            continue
        candidates = normalize(rows, kind, user_id)
        accepted = _accept(path, user_id, kind, scope, candidates)
        if accepted:
            return {"ok": True, "items": accepted, "page": page, "attempts": failed + 1,
                    "exhausted": False}
    if failed == attempts:
        raise RuntimeError("Meme search providers unavailable")
    return {"ok": True, "items": [], "page": 1, "attempts": attempts,
            "exhausted": True}
