import sys
from datetime import datetime
from zoneinfo import ZoneInfo
import rrule_helpers as R

TZ = ZoneInfo("Europe/Moscow")
NOW = datetime(2026, 7, 1, 12, 0, tzinfo=TZ)  # ср, 1 июля 12:00


def _fmt(lst):
    return [d.strftime("%Y-%m-%d %H:%M") for d in lst]


def t_decode_yearly():
    assert R.decode_spec("yearly", "8-17|06:00") == {"month":8,"day":17,"hhmm":"06:00"}

def t_decode_monthly():
    assert R.decode_spec("monthly", "28|09:00") == {"day":28,"hhmm":"09:00"}

def t_decode_weekly():
    assert R.decode_spec("weekly", "6|16:00") == {"weekday":6,"hhmm":"16:00"}

def t_decode_multi():
    assert R.decode_spec("multi_weekly", "0,2,4|08:00") == {"weekdays":[0,2,4],"hhmm":"08:00"}

def t_decode_weekdays():
    assert R.decode_spec("weekdays", "18:00") == {"hhmm":"18:00"}

def t_decode_bad():
    for k,s in [("yearly","garbage"),("monthly","x|09:00"),("weekly","1|99:99")]:
        try:
            R.decode_spec(k, s); assert False, f"{k} {s}"
        except ValueError:
            pass

def t_monthly_three_consecutive():
    occ = R.next_occurrences("monthly", "15|09:00", 3, NOW)
    assert _fmt(occ) == ["2026-07-15 09:00","2026-08-15 09:00","2026-09-15 09:00"], _fmt(occ)

def t_monthly_past_this_month_starts_next():
    # день 1, 09:00 уже прошёл (сейчас 1-е 12:00) → авг, сен, окт
    occ = R.next_occurrences("monthly", "1|09:00", 3, NOW)
    assert _fmt(occ) == ["2026-08-01 09:00","2026-09-01 09:00","2026-10-01 09:00"], _fmt(occ)

def t_monthly_clamp_31():
    # 31-е: июл(31), авг(31), сен(30 — clamp), окт(31)
    occ = R.next_occurrences("monthly", "31|10:00", 4, NOW)
    days = [d.day for d in occ]
    assert days == [31,31,30,31], days

def t_yearly_three_years():
    occ = R.next_occurrences("yearly", "8-17|06:00", 3, NOW)
    assert _fmt(occ) == ["2026-08-17 06:00","2027-08-17 06:00","2028-08-17 06:00"], _fmt(occ)

def t_yearly_feb29_clamps_nonleap():
    # 29 фев: 2027(28),2028(29 високосный),2029(28)
    n = datetime(2026,3,1,0,0,tzinfo=TZ)
    occ = R.next_occurrences("yearly", "2-29|12:00", 3, n)
    md = [(d.year,d.month,d.day) for d in occ]
    assert md == [(2027,2,28),(2028,2,29),(2029,2,28)], md

def t_weekly_three_weeks():
    # вс (6): 05.07, 12.07, 19.07
    occ = R.next_occurrences("weekly", "6|16:00", 3, NOW)
    assert [d.day for d in occ] == [5,12,19], [d.day for d in occ]
    assert all(d.weekday()==6 for d in occ)

def t_multi_weekly_sequence():
    # пн,ср,пт(0,2,4) 08:00 от ср 12:00 → пт(3),пн(6),ср(8)
    occ = R.next_occurrences("multi_weekly", "0,2,4|08:00", 3, NOW)
    assert [d.day for d in occ] == [3,6,8], [d.day for d in occ]

def t_weekdays_skips_weekend():
    # пт 12:00, 09:00 прошло → пн,вт,ср (06,07,08)
    fri = datetime(2026,7,3,12,0,tzinfo=TZ)
    occ = R.next_occurrences("weekdays", "09:00", 3, fri)
    assert [d.day for d in occ] == [6,7,8], [d.day for d in occ]
    assert all(d.weekday()<5 for d in occ)

def t_all_strictly_increasing():
    for k,s in [("monthly","15|09:00"),("yearly","1-1|00:00"),("weekly","0|12:00"),
                ("multi_weekly","0,3|09:00"),("weekdays","07:00")]:
        occ = R.next_occurrences(k, s, 5, NOW)
        for a,b in zip(occ, occ[1:]):
            assert b > a, f"{k}: {a} !< {b}"


TESTS = [v for k,v in sorted(globals().items()) if k.startswith("t_")]
if __name__ == "__main__":
    p=f=0
    for fn in TESTS:
        try: fn(); print(f"  PASS  {fn.__name__}"); p+=1
        except AssertionError as e: print(f"  FAIL  {fn.__name__}: {e}"); f+=1
        except Exception as e: print(f"  ERROR {fn.__name__}: {type(e).__name__}: {e}"); f+=1
    print(f"\nИтог: {p} passed, {f} failed")
    sys.exit(1 if f else 0)
