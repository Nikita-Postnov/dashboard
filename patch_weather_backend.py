#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
dashboard.py _fetch_weather: прогноз на 7 дней.
- URL: forecast_days 2→7, +weather_code в daily
- собрать forecast[] (date, dow, min, max, code)
- добавить в возвращаемый dict (today/tomorrow не трогаем)
Идемпотентно, ast.parse.
"""
import ast, os, tempfile

PATH = "/root/dashboard/dashboard.py"

# 1. daily: добавить weather_code
OLD_DAILY = '            "&daily=temperature_2m_min,temperature_2m_max"\n            "&forecast_days=2&timezone=Europe/Moscow"\n'
NEW_DAILY = '            "&daily=temperature_2m_min,temperature_2m_max,weather_code"\n            "&forecast_days=7&timezone=Europe/Moscow"\n'

# 2. в out добавить forecast[] — вставляем перед закрытием out (после tomorrow-блока)
OLD_OUT = '''        }
        _WEATHER_CACHE["ts"] = _t.time()
        _WEATHER_CACHE["data"] = out
        return out'''
NEW_OUT = '''        }
        # Прогноз на 7 дней (для расширенного виджета).
        try:
            import datetime as _dt
            _wdow = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"]
            _fc = []
            _dtimes = daily.get("time", [])
            _dcodes = daily.get("weather_code", [])
            for _i in range(len(_dtimes)):
                try:
                    _d = _dt.date.fromisoformat(_dtimes[_i])
                    _dow = _wdow[(_d.weekday() + 1) % 7]
                except Exception:
                    _dow = ""
                _fc.append({
                    "date": _dtimes[_i],
                    "dow": _dow,
                    "min": _r1(daily["temperature_2m_min"][_i]),
                    "max": _r1(daily["temperature_2m_max"][_i]),
                    "code": int(_dcodes[_i]) if _i < len(_dcodes) else 0,
                })
            out["forecast"] = _fc
        except Exception:
            out["forecast"] = []
        _WEATHER_CACHE["ts"] = _t.time()
        _WEATHER_CACHE["data"] = out
        return out'''


def main():
    src = open(PATH, encoding="utf-8").read()
    if '"forecast"' in src and "forecast_days=7" in src:
        print("✓ прогноз на неделю уже есть — пропускаю.")
        return
    if src.count(OLD_DAILY) != 1:
        raise SystemExit(f"❌ якорь daily count={src.count(OLD_DAILY)}")
    if src.count(OLD_OUT) != 1:
        raise SystemExit(f"❌ якорь out count={src.count(OLD_OUT)}")
    src = src.replace(OLD_DAILY, NEW_DAILY, 1)
    src = src.replace(OLD_OUT, NEW_OUT, 1)
    ast.parse(src)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(PATH), suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(src)
    os.replace(tmp, PATH)
    print("✅ dashboard.py: _fetch_weather теперь отдаёт forecast на 7 дней")


if __name__ == "__main__":
    main()
