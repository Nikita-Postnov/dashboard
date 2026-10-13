import sys
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
import dashboard as _d

TZ = ZoneInfo("Europe/Moscow")
UTC = timezone.utc

def _ts(y,mo,d,h,mi):
    return int(datetime(y,mo,d,h,mi,tzinfo=TZ).astimezone(UTC).timestamp())

def _local(ts):
    return datetime.fromtimestamp(ts, tz=UTC).astimezone(TZ)


def t_monthly_skip_one_month():
    # текущее next_run = 15 июл 09:00 → пропуск → 15 авг 09:00
    cur = _ts(2026,7,15,9,0)
    ok, new = _d._compute_skip_ts("monthly", "15|09:00", None, cur)
    assert ok, new
    d = _local(new)
    assert (d.month, d.day, d.hour) == (8,15,9), d

def t_weekly_skip_seven_days():
    # вс (6) 16:00, текущее 5 июл (вс) → пропуск → 12 июл (вс)
    cur = _ts(2026,7,5,16,0)
    ok, new = _d._compute_skip_ts("weekly", "6|16:00", None, cur)
    assert ok
    d = _local(new)
    assert d.day == 12 and d.weekday() == 6, d

def t_weekdays_skip_next_workday():
    # будни 18:00, текущее пт 3 июл → пропуск → пн 6 июл (сб/вс пропущены)
    cur = _ts(2026,7,3,18,0)
    ok, new = _d._compute_skip_ts("weekdays", "18:00", None, cur)
    assert ok
    d = _local(new)
    assert d.day == 6 and d.weekday() == 0, d

def t_yearly_skip_one_year():
    cur = _ts(2026,8,17,6,0)
    ok, new = _d._compute_skip_ts("yearly", "8-17|06:00", None, cur)
    assert ok
    d = _local(new)
    assert (d.year, d.month, d.day) == (2027,8,17), d

def t_monthly_clamp_preserved():
    # 31-е: текущее 31 июл → пропуск → 31 авг (не clamp), ещё пропуск → 30 сен
    cur = _ts(2026,7,31,10,0)
    ok, new = _d._compute_skip_ts("monthly", "31|10:00", None, cur)
    d = _local(new)
    assert (d.month, d.day) == (8,31), d
    ok2, new2 = _d._compute_skip_ts("monthly", "31|10:00", None, new)
    d2 = _local(new2)
    assert (d2.month, d2.day) == (9,30), d2  # сентябрь 30 дней → clamp

def t_multi_weekly_skip():
    # пн,ср,пт(0,2,4) 08:00, текущее пт 3 июл → следующий пн 6 июл
    cur = _ts(2026,7,3,8,0)
    ok, new = _d._compute_skip_ts("multi_weekly", "0,2,4|08:00", None, cur)
    d = _local(new)
    assert d.day == 6 and d.weekday() == 0, d

def t_every_skip_adds_interval():
    cur = _ts(2026,7,1,12,0)
    ok, new = _d._compute_skip_ts("every", None, 3600, cur)  # +1 час
    assert ok
    assert new == cur + 3600

def t_every_no_interval_fails():
    ok, err = _d._compute_skip_ts("every", None, None, 1000)
    assert not ok and "interval" in err

def t_once_rejected():
    ok, err = _d._compute_skip_ts("once", None, None, 1000)
    assert not ok and "разовое" in err

def t_geo_rejected():
    ok, err = _d._compute_skip_ts("geo", None, None, 1000)
    assert not ok

def t_skip_strictly_advances():
    # пропуск всегда даёт время СТРОГО больше текущего next_run
    for kind, spec, iv, cur in [
        ("monthly","15|09:00",None,_ts(2026,7,15,9,0)),
        ("weekly","0|12:00",None,_ts(2026,7,6,12,0)),
        ("yearly","1-1|00:00",None,_ts(2027,1,1,0,0)),
        ("weekdays","09:00",None,_ts(2026,7,1,9,0)),
        ("every",None,600,_ts(2026,7,1,12,0)),
    ]:
        ok, new = _d._compute_skip_ts(kind, spec, iv, cur)
        assert ok and new > cur, f"{kind}: {new} !> {cur}"

def t_skip_from_next_run_not_now():
    # ключевое: пропуск считается от next_run, НЕ от now.
    # даже если next_run в далёком будущем, пропуск двигает ровно на шаг.
    cur = _ts(2027,3,15,9,0)  # март 2027
    ok, new = _d._compute_skip_ts("monthly", "15|09:00", None, cur)
    d = _local(new)
    assert (d.year, d.month, d.day) == (2027,4,15), d  # ровно +1 месяц, не «ближайшее от now»


TESTS = [v for k,v in sorted(globals().items()) if k.startswith("t_")]
if __name__ == "__main__":
    p=f=0
    for fn in TESTS:
        try: fn(); print(f"  PASS  {fn.__name__}"); p+=1
        except AssertionError as e: print(f"  FAIL  {fn.__name__}: {e}"); f+=1
        except Exception as e: print(f"  ERROR {fn.__name__}: {type(e).__name__}: {e}"); f+=1
    print(f"\nИтог: {p} passed, {f} failed")
    sys.exit(1 if f else 0)
