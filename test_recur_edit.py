import rrule_helpers as _rr

def test_weekly_day_and_time_change():
    occ = _rr.next_occurrences("weekly", "2|15:00", 3)
    assert len(occ) == 3
    assert all(d.weekday() == 2 for d in occ)
    assert all((d.hour, d.minute) == (15, 0) for d in occ)

def test_multi_weekly_keep_days_change_time():
    occ = _rr.next_occurrences("multi_weekly", "0,2,4|18:00", 6)
    assert {d.weekday() for d in occ} <= {0, 2, 4}
    assert all((d.hour, d.minute) == (18, 0) for d in occ)

def test_monthly_full_anchor():
    occ = _rr.next_occurrences("monthly", "20|12:00", 3)
    assert all(d.day == 20 and (d.hour, d.minute) == (12, 0) for d in occ)

def test_yearly_full_anchor():
    occ = _rr.next_occurrences("yearly", "3-8|09:30", 2)
    assert all(d.month == 3 and d.day == 8 and (d.hour, d.minute) == (9, 30) for d in occ)
