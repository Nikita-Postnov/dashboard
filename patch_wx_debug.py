#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ВРЕМЕННЫЙ: логировать причину сбоя _fetch_weather вместо молчаливого except."""
import ast, os, tempfile
PATH = "/root/dashboard/dashboard.py"

# два молчаливых return в _fetch_weather → добавить логи
OLD1 = '''        if _r.returncode != 0 or not _r.stdout:
            return _WEATHER_CACHE.get("data")'''
NEW1 = '''        if _r.returncode != 0 or not _r.stdout:
            import logging as _lg
            _lg.getLogger("uvicorn.error").warning(
                "WX curl rc=%s stderr=%s", _r.returncode, (_r.stderr or "")[:200])
            return _WEATHER_CACHE.get("data")'''

OLD2 = '''        return out
    except Exception:
        return _WEATHER_CACHE.get("data")

_TIME_PATH'''
NEW2 = '''        return out
    except Exception as _wxe:
        import logging as _lg, traceback as _tb
        _lg.getLogger("uvicorn.error").warning("WX exc: %r\\n%s", _wxe, _tb.format_exc()[:500])
        return _WEATHER_CACHE.get("data")

_TIME_PATH'''

def main():
    src = open(PATH, encoding="utf-8").read()
    if "WX curl rc=" in src:
        print("✓ debug уже есть"); return
    for n,a in (("1",OLD1),("2",OLD2)):
        if src.count(a) != 1:
            raise SystemExit(f"❌ якорь {n} count={src.count(a)}")
    src = src.replace(OLD1,NEW1,1).replace(OLD2,NEW2,1)
    ast.parse(src)
    fd,tmp = tempfile.mkstemp(dir=os.path.dirname(PATH),suffix=".tmp")
    with os.fdopen(fd,"w",encoding="utf-8") as f: f.write(src)
    os.replace(tmp,PATH)
    print("✅ debug-логи добавлены в _fetch_weather")

if __name__ == "__main__":
    main()
