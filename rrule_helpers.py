"""
Рекуррент-математика для дашборда. Чистые функции, скопированы из бота
(telegram_bot/utils.py) — dependency-free: только calendar/datetime, tz берётся
из aware-datetime. НЕ импортируем utils (цепочка config→telegram недоступна в
окружении дашборда).

Формат хранения бота (таблица reminders):
  kind                — 'yearly'|'monthly'|'weekly'|'multi_weekly'|'weekdays'
  weekday_time_hhmm   — закодированная спека (encode_*_spec)
  next_run_utc_ts     — первое срабатывание, UTC unix ts
Бот при срабатывании сам пересчитывает next_run по kind+спеке.
"""
import calendar
import re
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

TZ = ZoneInfo("Europe/Moscow")
UTC = ZoneInfo("UTC")

_RE_HHMM = re.compile(r"^([01]?\d|2[0-3]):([0-5]\d)$")


def _check_hhmm(hhmm: str) -> str:
    if not _RE_HHMM.match(hhmm or ""):
        raise ValueError(f"bad hhmm: {hhmm!r}")
    return hhmm


# ── next_*_at (копия из utils.py) ──

def next_weekday_at(now_local: datetime, target_weekday: int, target_t: time) -> datetime:
    tz = now_local.tzinfo or TZ
    base = datetime.combine(now_local.date(), target_t, tzinfo=tz)
    days_ahead = (int(target_weekday) - int(now_local.weekday())) % 7
    candidate = base + timedelta(days=days_ahead)
    if candidate <= now_local:
        candidate += timedelta(days=7)
    return candidate


def next_multi_weekday_at(now_local: datetime, weekdays: list[int], target_t: time) -> datetime:
    best = None
    for wd in weekdays:
        candidate = next_weekday_at(now_local, wd, target_t)
        if best is None or candidate < best:
            best = candidate
    assert best is not None
    return best


def next_monthly_at(now_local: datetime, day_of_month: int, target_t: time) -> datetime:
    tz = now_local.tzinfo or TZ
    year, month = now_local.year, now_local.month
    for _ in range(13):
        max_day = calendar.monthrange(year, month)[1]
        actual_day = min(day_of_month, max_day)
        candidate = datetime(year, month, actual_day, target_t.hour, target_t.minute, tzinfo=tz)
        if candidate > now_local:
            return candidate
        month += 1
        if month > 12:
            month = 1
            year += 1
    raise ValueError("monthly: no next occurrence")


def next_yearly_at(now_local: datetime, month: int, day: int, target_t: time) -> datetime:
    tz = now_local.tzinfo or TZ
    year = now_local.year
    for _ in range(5):
        max_day = calendar.monthrange(year, month)[1]
        actual_day = min(day, max_day)
        candidate = datetime(year, month, actual_day, target_t.hour, target_t.minute, tzinfo=tz)
        if candidate > now_local:
            return candidate
        year += 1
    raise ValueError("yearly: no next occurrence")


# ── encode_*_spec (копия из utils.py) ──

def encode_yearly_spec(month: int, day: int, hhmm: str) -> str:
    _check_hhmm(hhmm)
    return f"{int(month)}-{int(day)}|{hhmm}"


def encode_monthly_spec(day_of_month: int, hhmm: str) -> str:
    _check_hhmm(hhmm)
    return f"{int(day_of_month)}|{hhmm}"


def encode_weekly_spec(weekday: int, hhmm: str) -> str:
    if not (0 <= int(weekday) <= 6):
        raise ValueError("weekday 0..6")
    _check_hhmm(hhmm)
    return f"{int(weekday)}|{hhmm}"


def encode_multi_weekly_spec(weekdays: list[int], hhmm: str) -> str:
    _check_hhmm(hhmm)
    wd = ",".join(str(w) for w in sorted(set(int(x) for x in weekdays)))
    return f"{wd}|{hhmm}"


# ── сборка полей для INSERT в reminders ──

def build_recurring(kind: str, params: dict, now_local: datetime | None = None):
    """
    Возвращает (kind, weekday_time_hhmm_spec, next_run_utc_ts) — ровно те поля,
    что пишет бот. params:
      yearly:       {month, day, hhmm}
      monthly:      {day, hhmm}
      weekly:       {weekday, hhmm}
      multi_weekly: {weekdays:[...], hhmm}
      weekdays:     {hhmm}                 (каждый будний день в HH:MM)
    now_local — для тестов; по умолчанию datetime.now(TZ).
    """
    now_local = now_local or datetime.now(TZ)
    hhmm = params["hhmm"]
    hh, mm = map(int, _check_hhmm(hhmm).split(":"))
    tt = time(hh, mm)

    if kind == "yearly":
        spec = encode_yearly_spec(params["month"], params["day"], hhmm)
        nxt = next_yearly_at(now_local, int(params["month"]), int(params["day"]), tt)
    elif kind == "monthly":
        spec = encode_monthly_spec(params["day"], hhmm)
        nxt = next_monthly_at(now_local, int(params["day"]), tt)
    elif kind == "weekly":
        spec = encode_weekly_spec(params["weekday"], hhmm)
        nxt = next_weekday_at(now_local, int(params["weekday"]), tt)
    elif kind == "multi_weekly":
        spec = encode_multi_weekly_spec(params["weekdays"], hhmm)
        nxt = next_multi_weekday_at(now_local, [int(x) for x in params["weekdays"]], tt)
    elif kind == "weekdays":
        spec = hhmm
        # ближайший будний день (пн-пт) в HH:MM
        cand = datetime.combine(now_local.date(), tt, tzinfo=now_local.tzinfo or TZ)
        if cand <= now_local:
            cand += timedelta(days=1)
        while cand.weekday() >= 5:
            cand += timedelta(days=1)
        nxt = cand
    else:
        raise ValueError(f"unknown kind: {kind!r}")

    ts = int(nxt.astimezone(UTC).timestamp())
    return kind, spec, ts


# ── декод спеки (обратное к encode_*) + ближайшие срабатывания ──

_RE_YEARLY = re.compile(r"^(\d{1,2})-(\d{1,2})\|(\d{1,2}:\d{2})$")
_RE_DAY    = re.compile(r"^(\d{1,2})\|(\d{1,2}:\d{2})$")          # monthly / weekly
_RE_MULTI  = re.compile(r"^([\d,]+)\|(\d{1,2}:\d{2})$")           # multi_weekly
_RE_TIME   = re.compile(r"^(\d{1,2}:\d{2})$")                     # weekdays


def _parse_hhmm(hhmm: str) -> time:
    hh, mm = map(int, hhmm.split(":"))
    return time(hh, mm)


def next_occurrences(kind: str, spec: str, n: int = 3, now_local: datetime | None = None):
    """
    Список из n ближайших datetime (aware, MSK) для повторяющегося напоминания.
    kind + spec — как в БД (spec = weekday_time_hhmm). Для 'once'/пустого → [].
    Прокрутка: каждый следующий ищем от (предыдущий + 1 сек).
    """
    if not spec or kind in ("once", "", None, "every"):
        return []
    now_local = now_local or datetime.now(TZ)
    out = []
    cursor = now_local
    for _ in range(n):
        try:
            if kind == "yearly":
                m = _RE_YEARLY.match(spec)
                if not m:
                    break
                nxt = next_yearly_at(cursor, int(m.group(1)), int(m.group(2)), _parse_hhmm(m.group(3)))
            elif kind == "monthly":
                m = _RE_DAY.match(spec)
                if not m:
                    break
                nxt = next_monthly_at(cursor, int(m.group(1)), _parse_hhmm(m.group(2)))
            elif kind == "weekly":
                m = _RE_DAY.match(spec)
                if not m:
                    break
                nxt = next_weekday_at(cursor, int(m.group(1)), _parse_hhmm(m.group(2)))
            elif kind == "multi_weekly":
                m = _RE_MULTI.match(spec)
                if not m:
                    break
                wds = [int(x) for x in m.group(1).split(",")]
                nxt = next_multi_weekday_at(cursor, wds, _parse_hhmm(m.group(2)))
            elif kind == "weekdays":
                m = _RE_TIME.match(spec)
                if not m:
                    break
                tt = _parse_hhmm(m.group(1))
                cand = datetime.combine(cursor.date(), tt, tzinfo=cursor.tzinfo or TZ)
                if cand <= cursor:
                    cand += timedelta(days=1)
                while cand.weekday() >= 5:
                    cand += timedelta(days=1)
                nxt = cand
            else:
                break
        except ValueError:
            break
        out.append(nxt)
        cursor = nxt + timedelta(seconds=1)
    return out


# ── decode спеки (обратное к encode_*) + ближайшие срабатывания ──

def decode_spec(kind: str, spec: str):
    """spec из weekday_time_hhmm → нормализованные params для build/next.
    Возвращает dict {hhmm, ...} по типу; бросает ValueError при кривой спеке."""
    s = (spec or "").strip()
    if kind == "weekdays":
        _check_hhmm(s)
        return {"hhmm": s}
    if "|" not in s:
        raise ValueError(f"bad spec for {kind}: {s!r}")
    head, hhmm = s.split("|", 1)
    _check_hhmm(hhmm)
    if kind == "yearly":
        m, d = head.split("-")
        return {"month": int(m), "day": int(d), "hhmm": hhmm}
    if kind == "monthly":
        return {"day": int(head), "hhmm": hhmm}
    if kind == "weekly":
        return {"weekday": int(head), "hhmm": hhmm}
    if kind == "multi_weekly":
        return {"weekdays": [int(x) for x in head.split(",") if x != ""], "hhmm": hhmm}
    raise ValueError(f"unknown kind: {kind!r}")


def _next_after(kind: str, params: dict, after_local: datetime) -> datetime:
    """Одно следующее срабатывание строго после after_local (в TZ after_local)."""
    hh, mm = map(int, _check_hhmm(params["hhmm"]).split(":"))
    tt = time(hh, mm)
    if kind == "yearly":
        return next_yearly_at(after_local, int(params["month"]), int(params["day"]), tt)
    if kind == "monthly":
        return next_monthly_at(after_local, int(params["day"]), tt)
    if kind == "weekly":
        return next_weekday_at(after_local, int(params["weekday"]), tt)
    if kind == "multi_weekly":
        return next_multi_weekday_at(after_local, [int(x) for x in params["weekdays"]], tt)
    if kind == "weekdays":
        cand = datetime.combine(after_local.date(), tt, tzinfo=after_local.tzinfo or TZ)
        if cand <= after_local:
            cand += timedelta(days=1)
        while cand.weekday() >= 5:
            cand += timedelta(days=1)
        return cand
    raise ValueError(f"unknown kind: {kind!r}")


def next_occurrences(kind: str, spec: str, n: int = 3, now_local: datetime | None = None):
    """Список из n ближайших datetime (в MSK) для повторяющегося kind+spec."""
    now_local = now_local or datetime.now(TZ)
    params = decode_spec(kind, spec)
    out = []
    cursor = now_local
    for _ in range(n):
        nxt = _next_after(kind, params, cursor)
        out.append(nxt)
        cursor = nxt + timedelta(seconds=1)
    return out
