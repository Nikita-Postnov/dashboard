"""
Тест rrule_helpers. Ключевая проверка — ВОСПРОИЗВЕДЕНИЕ живых записей из боевой
БД: спека и next_run_utc_ts должны совпасть с тем, что бот уже записал.
Живые (из БД, at now≈2026-07-01):
  yearly  8-17|06:00 → 2026-08-17 03:00 UTC
  yearly  8-16|07:00 → 2026-08-17 ... (день 16, но 07:00 → 04:00 UTC 16 авг)
  monthly 28|09:00   → 2026-07-28 06:00 UTC
  weekly  6|16:00    → 2026-07-05 13:00 UTC (вс)
  yearly  5-27|07:00 → 2027-05-27 04:00 UTC (уже прошёл в 2026 → +1 год)
"""
import sys
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
import rrule_helpers as R

TZ = ZoneInfo("Europe/Moscow")
NOW = datetime(2026, 7, 1, 12, 0, tzinfo=TZ)  # фикс для воспроизводимости

def _utc_str(ts):
    return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def t_yearly_future():
    kind, spec, ts = R.build_recurring("yearly", {"month":8,"day":17,"hhmm":"06:00"}, NOW)
    assert kind == "yearly"
    assert spec == "8-17|06:00", spec
    assert _utc_str(ts) == "2026-08-17 03:00:00", _utc_str(ts)

def t_yearly_16_07():
    kind, spec, ts = R.build_recurring("yearly", {"month":8,"day":16,"hhmm":"07:00"}, NOW)
    assert spec == "8-16|07:00", spec
    assert _utc_str(ts) == "2026-08-16 04:00:00", _utc_str(ts)

def t_yearly_past_rolls_next_year():
    # 27 мая уже прошёл к 1 июля 2026 → следующее в 2027
    kind, spec, ts = R.build_recurring("yearly", {"month":5,"day":27,"hhmm":"07:00"}, NOW)
    assert spec == "5-27|07:00", spec
    assert _utc_str(ts) == "2027-05-27 04:00:00", _utc_str(ts)

def t_monthly():
    kind, spec, ts = R.build_recurring("monthly", {"day":28,"hhmm":"09:00"}, NOW)
    assert spec == "28|09:00", spec
    assert _utc_str(ts) == "2026-07-28 06:00:00", _utc_str(ts)

def t_weekly_sunday():
    # weekday 6 = вс; ближайшее вс после 2026-07-01(ср) = 2026-07-05
    kind, spec, ts = R.build_recurring("weekly", {"weekday":6,"hhmm":"16:00"}, NOW)
    assert spec == "6|16:00", spec
    assert _utc_str(ts) == "2026-07-05 13:00:00", _utc_str(ts)

def t_monthly_day_past_this_month_rolls():
    # день 1 уже прошёл (сегодня 1-е 12:00, 09:00 позади) → 1 августа
    kind, spec, ts = R.build_recurring("monthly", {"day":1,"hhmm":"09:00"}, NOW)
    assert _utc_str(ts) == "2026-08-01 06:00:00", _utc_str(ts)

def t_monthly_clamp_31_to_feb():
    # день 31 в феврале → clamp к 28/29
    n = datetime(2026,2,1,0,0,tzinfo=TZ)
    kind, spec, ts = R.build_recurring("monthly", {"day":31,"hhmm":"10:00"}, n)
    d = datetime.fromtimestamp(ts, tz=timezone.utc).astimezone(TZ)
    assert d.month == 2 and d.day == 28, (d.month, d.day)  # 2026 не високосный

def t_yearly_feb29_nonleap_clamps():
    n = datetime(2026,1,1,0,0,tzinfo=TZ)  # 2026 не високосный
    kind, spec, ts = R.build_recurring("yearly", {"month":2,"day":29,"hhmm":"12:00"}, n)
    d = datetime.fromtimestamp(ts, tz=timezone.utc).astimezone(TZ)
    assert d.month == 2 and d.day == 28, (d.month, d.day)
    assert spec == "2-29|12:00", spec  # спека хранит исходный день, clamp только в дате

def t_multi_weekly():
    # пн,ср,пт (0,2,4) 08:00; ближайший после ср 12:00 → пт 03.07
    kind, spec, ts = R.build_recurring("multi_weekly", {"weekdays":[4,0,2],"hhmm":"08:00"}, NOW)
    assert spec == "0,2,4|08:00", spec
    d = datetime.fromtimestamp(ts, tz=timezone.utc).astimezone(TZ)
    assert d.weekday() == 4 and d.day == 3, (d.weekday(), d.day)

def t_weekdays_skips_weekend():
    # пятница 12:00, время 09:00 прошло → пн (пропустить сб/вс)
    fri = datetime(2026,7,3,12,0,tzinfo=TZ)
    kind, spec, ts = R.build_recurring("weekdays", {"hhmm":"09:00"}, fri)
    assert spec == "09:00", spec
    d = datetime.fromtimestamp(ts, tz=timezone.utc).astimezone(TZ)
    assert d.weekday() == 0 and d.day == 6, (d.weekday(), d.day)

def t_bad_hhmm():
    for bad in ["25:00","12:60","abc","",":"]:
        try:
            R.build_recurring("monthly", {"day":5,"hhmm":bad}, NOW)
            assert False, f"должно упасть: {bad}"
        except ValueError:
            pass

def t_bad_kind():
    try:
        R.build_recurring("nope", {"hhmm":"09:00"}, NOW)
        assert False
    except ValueError:
        pass


TESTS = [v for k,v in sorted(globals().items()) if k.startswith("t_")]
if __name__ == "__main__":
    p=f=0
    for fn in TESTS:
        try:
            fn(); print(f"  PASS  {fn.__name__}"); p+=1
        except AssertionError as e:
            print(f"  FAIL  {fn.__name__}: {e}"); f+=1
        except Exception as e:
            print(f"  ERROR {fn.__name__}: {type(e).__name__}: {e}"); f+=1
    print(f"\nИтог: {p} passed, {f} failed")
    sys.exit(1 if f else 0)
