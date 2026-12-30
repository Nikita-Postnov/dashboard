"""Личные события единого календаря NPCore.

Сервер получает user_id исключительно из проверенного контекста авторизации.
Чужой id никогда не используется без фильтра владельца.
"""
import re
import hashlib
import json
from urllib.parse import urlsplit
import sqlite3
import time
import record_trash
from datetime import datetime


_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$")


def _valid_text(text):
    if not isinstance(text, str):
        raise ValueError("Укажи название события")
    text = text.strip()
    if not text or len(text) > 300 or "\x00" in text:
        raise ValueError("Название должно содержать от 1 до 300 символов")
    return text


def _valid_datetime(value):
    if not isinstance(value, str) or not _DATE_RE.fullmatch(value):
        raise ValueError("Укажи дату и время в формате ГГГГ-ММ-ДД ЧЧ:ММ")
    try:
        dt = datetime.strptime(value, "%Y-%m-%dT%H:%M")
    except ValueError as exc:
        raise ValueError("Проверь дату и время события") from exc
    if not 2000 <= dt.year <= 2100 or dt.strftime("%Y-%m-%dT%H:%M") != value:
        raise ValueError("Укажи корректную дату с 2000 по 2100 год")
    return value


def _connect(path):
    conn = sqlite3.connect(str(path), timeout=10)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute(
            "CREATE TABLE IF NOT EXISTS np_personal_calendar_events ("
            "id INTEGER PRIMARY KEY AUTOINCREMENT,"
            "user_id INTEGER NOT NULL,"
            "text TEXT NOT NULL,"
            "datetime_local TEXT NOT NULL,"
            "created_at INTEGER NOT NULL)"
        )
        additions = {"record_uid": "TEXT", "location": "TEXT NOT NULL DEFAULT ''",
                     "route_url": "TEXT NOT NULL DEFAULT ''"}
        if not additions.keys() <= {row['name'] for row in conn.execute('PRAGMA table_info(np_personal_calendar_events)')}:
            conn.execute('BEGIN IMMEDIATE')
            columns = {row['name'] for row in conn.execute('PRAGMA table_info(np_personal_calendar_events)')}
            for name, definition in additions.items():
                if name not in columns:
                    conn.execute(f'ALTER TABLE np_personal_calendar_events ADD COLUMN {name} {definition}')
            conn.commit()
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_np_calendar_owner_date "
            "ON np_personal_calendar_events(user_id, datetime_local)"
        )
        conn.commit()
        return conn
    except Exception:
        conn.close()
        raise


def _row(row):
    return {
        "id": int(row["id"]),
        "text": row["text"],
        "datetime": row["datetime_local"],
    }


def list_month(path, user_id, year, month):
    if not 2000 <= year <= 2100 or not 1 <= month <= 12:
        raise ValueError("Неверный месяц календаря")
    start = f"{year:04d}-{month:02d}-01T00:00"
    next_year, next_month = (year + 1, 1) if month == 12 else (year, month + 1)
    end = f"{next_year:04d}-{next_month:02d}-01T00:00"
    conn = _connect(path)
    try:
        rows = conn.execute(
            "SELECT id, text, datetime_local FROM np_personal_calendar_events "
            "WHERE user_id=? AND datetime_local >= ? AND datetime_local < ? "
            "ORDER BY datetime_local, id",
            (int(user_id), start, end),
        ).fetchall()
        return [_row(row) for row in rows]
    finally:
        conn.close()


def create(path, user_id, text, datetime_local):
    title = _valid_text(text)
    when = _valid_datetime(datetime_local)
    conn = _connect(path)
    try:
        with conn:
            cursor = conn.execute(
                "INSERT INTO np_personal_calendar_events"
                "(user_id, text, datetime_local, created_at) VALUES (?,?,?,?)",
                (int(user_id), title, when, int(time.time())),
            )
        row = conn.execute(
            "SELECT id, text, datetime_local FROM np_personal_calendar_events "
            "WHERE id=? AND user_id=?", (cursor.lastrowid, int(user_id))
        ).fetchone()
        return _row(row)
    finally:
        conn.close()


def update(path, user_id, event_id, text, datetime_local):
    title = _valid_text(text)
    when = _valid_datetime(datetime_local)
    conn = _connect(path)
    try:
        with conn:
            changed = conn.execute(
                "UPDATE np_personal_calendar_events SET text=?, datetime_local=? "
                "WHERE id=? AND user_id=?",
                (title, when, int(event_id), int(user_id)),
            ).rowcount
        if not changed:
            return None
        row = conn.execute(
            "SELECT id, text, datetime_local FROM np_personal_calendar_events "
            "WHERE id=? AND user_id=?", (int(event_id), int(user_id))
        ).fetchone()
        return _row(row) if row else None
    finally:
        conn.close()


def delete(path, user_id, event_id):
    conn = _connect(path)
    try:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            changed = record_trash.delete_sql(conn, int(user_id), "calendar", int(event_id))
        return bool(changed)
    finally:
        conn.close()


def preparation_row(row):
    result = dict(_row(row), location=row["location"] or "", route_url=row["route_url"] or "")
    payload = json.dumps(result, sort_keys=True, ensure_ascii=False)
    result["version"] = hashlib.sha256(payload.encode()).hexdigest()
    return result


def event_preparation(path, user_id, event_id):
    conn = _connect(path)
    try:
        row = conn.execute("SELECT id,text,datetime_local,location,route_url FROM np_personal_calendar_events "
                           "WHERE user_id=? AND id=?", (int(user_id), int(event_id))).fetchone()
        return preparation_row(row) if row is not None else None
    finally:
        conn.close()


def validate_route(location, route_url):
    if not isinstance(location, str) or len(location) > 500 or any(ord(c) < 32 for c in location):
        raise ValueError("Адрес должен содержать не больше 500 символов")
    if not isinstance(route_url, str) or len(route_url) > 2000 or any(ord(c) < 33 for c in route_url.strip()):
        raise ValueError("Укажи корректную HTTPS-ссылку на маршрут")
    route_url = route_url.strip()
    if route_url:
        try:
            url = urlsplit(route_url)
            if (url.scheme.lower() != "https" or not url.hostname or url.username is not None
                    or url.password is not None or "\\" in route_url):
                raise ValueError()
            _ = url.port
        except ValueError:
            raise ValueError("Укажи HTTPS-ссылку на маршрут без логина и пароля") from None
    return location.strip(), route_url


def update_preparation(path, user_id, event_id, location, route_url, expected):
    address, route = validate_route(location, route_url)
    if not isinstance(expected, str) or not re.fullmatch(r"[a-f0-9]{64}", expected):
        raise ValueError("Обнови карточку перед сохранением")
    conn = _connect(path)
    try:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute("SELECT id,text,datetime_local,location,route_url FROM np_personal_calendar_events "
                               "WHERE user_id=? AND id=?", (int(user_id), int(event_id))).fetchone()
            if row is None:
                return None, False
            current = preparation_row(row)
            if current["version"] != expected:
                return current, False
            conn.execute("UPDATE np_personal_calendar_events SET location=?,route_url=? WHERE user_id=? AND id=?",
                         (address, route, int(user_id), int(event_id)))
            row = conn.execute("SELECT id,text,datetime_local,location,route_url FROM np_personal_calendar_events "
                               "WHERE user_id=? AND id=?", (int(user_id), int(event_id))).fetchone()
            return preparation_row(row), True
    finally:
        conn.close()
