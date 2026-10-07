#!/usr/bin/env python3
"""
deploy_semsig.py — бот: поиск по смыслу пересчитывает векторы при смене модели/версии fastembed.

Один запуск делает всё сам:
  1. проверяет, что файлы на сервере ровно те, от которых собран патч (иначе ничего не трогает)
  2. ставит файлы (атомарно, с бэкапами *.bak.semsig.<ts>)
  3. тесты до рестарта: pytest нужных файлов, smoke бота, js-check MiniApp
  4. рестарт united_bot и dashboard, ждёт, пока поднимутся
  5. живая проверка на работающих сервисах (через API с настоящим initData)
  6. при ЛЮБОМ сбое на шагах 3–5 — откат файлов и повторный рестарт
  7. всё зелёное → ~/gitpush.sh (вывод идёт на экран сразу)

Запуск: python3 /tmp/deploy_semsig.py        (без пуша: --no-push)
"""
import base64
import hashlib
import hmac
import json
import zlib
import os
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

# proxychains (LD_PRELOAD) не должен трогать запросы к 127.0.0.1; для gitpush вернём как было
if os.environ.get("LD_PRELOAD") and not os.environ.get("_DPL_REEXEC"):
    env = dict(os.environ, _DPL_REEXEC="1", _DPL_ORIG_PRELOAD=os.environ["LD_PRELOAD"])
    env.pop("LD_PRELOAD", None)
    os.execve(sys.executable, [sys.executable] + sys.argv, env)

TG = os.environ.get("DPL_TG_ROOT", "/root/telegram_bot")
DASH = os.environ.get("DPL_DASH_ROOT", "/root/dashboard")
INFRA = os.environ.get("DPL_INFRA_ROOT", "/root/vps-infra")
AIOPS = os.environ.get("DPL_AIOPS_ROOT", "/root/ai_ops")
URL = os.environ.get("DPL_DASH_URL", "http://127.0.0.1:8081")
HEALTH = os.environ.get("DPL_HEALTH_URL", "http://127.0.0.1:9102/healthz")
VENV_PY = os.environ.get("DPL_VENV_PY", f"{TG}/venv/bin/python")
DASH_PY = os.environ.get("DPL_DASH_PY", "python3")
OWNER = 507121583
TAG = "semsig"
PAYLOAD = """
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
"""

_op = urllib.request.build_opener(urllib.request.ProxyHandler({}))
_res = []


def say(s=""):
    print(s, flush=True)


def step(title, ok, detail=""):
    _res.append(ok)
    say(("  ✅ " if ok else "  ❌ ") + title + (f" — {detail}" if detail else ""))
    return ok


def sh(cmd, cwd=None, timeout=600):
    try:
        r = subprocess.run(cmd, cwd=cwd, shell=True, capture_output=True, text=True, timeout=timeout)
        return r.returncode, (r.stdout + r.stderr).strip()
    except subprocess.TimeoutExpired:
        return 124, f"таймаут {timeout} с: {cmd[:80]}"
    except Exception as e:
        return 1, repr(e)


def hint(out):
    keep = [l for l in out.splitlines()
            if l.startswith(("E ", "ERROR", "FAILED", "  - ")) or "Error" in l or "❌" in l]
    return ("\n      " + "\n      ".join(keep[-8:])) if keep else ""


def rp(path):
    return Path(path.replace("/root/telegram_bot", TG, 1).replace("/root/dashboard", DASH, 1).replace("/root/ai_ops", AIOPS, 1))


# ─────────────────────────────────────────────
#  Живые запросы
# ─────────────────────────────────────────────

def init_data(uid):
    tok = open(f"{TG}/Data/bot_token.txt", encoding="utf-8").read().strip()
    pairs = {"auth_date": str(int(time.time())), "query_id": "selftest",
             "user": json.dumps({"id": uid, "first_name": "selftest"})}
    dcs = "\n".join(f"{k}={v}" for k, v in sorted(pairs.items()))
    sec = hmac.new(b"WebAppData", tok.encode(), hashlib.sha256).digest()
    pairs["hash"] = hmac.new(sec, dcs.encode(), hashlib.sha256).hexdigest()
    return urllib.parse.urlencode(pairs)


def api(uid, method, path, body=None):
    req = urllib.request.Request(URL + path, method=method,
                                 data=json.dumps(body).encode() if body is not None else None)
    req.add_header("Content-Type", "application/json")
    if uid:
        req.add_header("X-Telegram-Init-Data", init_data(uid))
    try:
        with _op.open(req, timeout=15) as r:
            raw = r.read()
            try:
                return r.status, json.loads(raw)
            except Exception:
                return r.status, raw.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")
    except Exception as e:
        return 0, {"ok": False, "error": type(e).__name__}


def wait_up(since):
    """Ждём бота (healthz + строка регистрации в bot.log) и dashboard (/miniapp)."""
    deadline = time.time() + 60
    bot = dash = False
    while time.time() < deadline and not (bot and dash):
        if not bot:
            try:
                with _op.open(HEALTH, timeout=3) as r:
                    bot = r.status == 200
            except Exception:
                pass
        if not dash:
            try:
                with _op.open(URL + "/miniapp", timeout=3) as r:
                    dash = r.status == 200
            except Exception:
                pass
        time.sleep(2)
    return bot, dash


SINCE = 0.0
DBF = os.path.join(TG, "Data", "reminders.db")


def _sem_state():
    import sqlite3
    st = {"rows": 0, "dims": {}, "sig": None, "rep": None}
    try:
        con = sqlite3.connect(f"file:{DBF}?mode=ro", uri=True, timeout=10)
        try:
            for (n, k) in con.execute("SELECT length(vec)/4, count(*) FROM sem_index GROUP BY 1"):
                st["dims"][n] = k
                st["rows"] += k
        except Exception:
            pass
        try:
            m = dict(con.execute("SELECT k, v FROM sem_meta"))
            st["sig"], st["rep"] = m.get("sig"), m.get("last_reindex")
        except Exception:
            pass
        con.close()
    except Exception as e:
        st["err"] = repr(e)[:120]
    return st


def _fe():
    rc, out = sh(f"{VENV_PY} -c \"import importlib.metadata as m; print(m.version('fastembed'))\"", cwd=TG, timeout=60)
    return out.strip().splitlines()[-1] if rc == 0 and out.strip() else "?"


def _sig():
    return f"sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2|fastembed {_fe()}"


def pre_tests():
    fe = _fe()
    st = _sem_state()
    say(f"  ℹ️ fastembed у бота: {fe}; в индексе поиска {st['rows']} векторов"
        + (f" (размеры: {', '.join(f'{d}×{k}' for d, k in st['dims'].items())})" if st['dims'] else "")
        + ("; чем посчитаны — не записано" if not st["sig"] else f"; посчитаны: {st['sig']}"))
    # ровно то, что потом проверит gitpush для бота: smoke, все тесты, справка (MiniApp не менялся)
    rc, out = sh(f"{VENV_PY} {TG}/smoke_test.py", cwd=TG, timeout=600)
    step("smoke бота (как в gitpush)", rc == 0, "" if rc == 0 else out[-400:])
    rc, out = sh(f"{VENV_PY} -m pytest -q --tb=short", cwd=TG, timeout=1800)
    step("все тесты бота одним прогоном (как в gitpush)", rc == 0, (out.splitlines() or [""])[-1] + ("" if rc == 0 else hint(out)))
    rc, out = sh(f"{VENV_PY} {TG}/help_coverage.py", cwd=TG, timeout=300)
    step("все команды есть в /help (как в gitpush)", rc == 0, "" if rc == 0 else out[-300:])


def live_checks():
    sa = open(os.path.join(TG, "semantic_addon.py"), encoding="utf-8").read()
    step("поиск по смыслу: подпись модели и полный пересчёт при её смене", "SEMSIG v1" in sa and "sem_meta" in sa)
    say("  … жду первую сверку индекса после старта (≈1 мин)")
    SIG = _sig()
    t0, wait = time.time(), int(os.environ.get("DPL_SEMWAIT", "240"))
    st = _sem_state()
    while st["sig"] != SIG and time.time() - t0 < wait:
        time.sleep(5)
        st = _sem_state()
    if st["sig"] != SIG:
        say(f"  ⚠️ за {wait} с бот ещё не пересчитал индекс (подпись: {st['sig']}) — досчитает при следующей сверке, "
            "поиск пока работает по старым векторам")
        return
    try:
        rep = json.loads(st["rep"] or "{}")
    except Exception:
        rep = {}
    step("индекс поиска пересчитан текущей моделью", True, f"{rep.get('total', st['rows'])} записей за {int(time.time() - t0)} с")
    if rep.get("compared"):
        say(f"  ℹ️ старые векторы против новых: отличались {rep['changed']} из {rep['compared']}, "
            f"сходство мин. {rep['min']}, в среднем {rep['avg']}"
            + (f"; другого размера: {rep['dim_mismatch']}" if rep.get("dim_mismatch") else ""))
        say("  ℹ️ " + ("значит, проблема была: поиск сравнивал новые запросы со старыми векторами — теперь исправлено"
                       if rep["changed"] or rep.get("dim_mismatch") else
                       "векторы и так совпадали — проблемы не было, теперь это проверяется автоматически"))
    dims = list(st["dims"])
    step("все векторы одного размера", len(dims) <= 1, ", ".join(f"{d}×{k}" for d, k in st["dims"].items()))


# ─────────────────────────────────────────────
#  Установка / откат
# ─────────────────────────────────────────────

def restart():
    return sh(os.environ.get("DPL_RESTART_CMD", "systemctl restart united_bot.service dashboard"), timeout=120)


def main():
    push = "--no-push" not in sys.argv
    raw = base64.b64decode("".join(PAYLOAD.split()))
    try:
        raw = zlib.decompress(raw)          # сжатая выкатка (меньше в 4–5 раз — быстрее грузится с телефона)
    except zlib.error:
        pass                                # старый формат — без сжатия
    files = json.loads(raw)
    say(f"== {TAG}: проверка состояния файлов")
    todo, bad = [], []
    for path, f in files.items():
        p = rp(path)
        cur = p.read_bytes() if p.exists() else None
        h = hashlib.sha256(cur).hexdigest() if cur is not None else None
        if h == f["sha"]:
            continue
        if h not in f["prev"]:
            bad.append(str(p))
            continue
        todo.append((p, cur, base64.b64decode(f["new"])))
    if bad:
        say("❌ Эти файлы не в ожидаемом состоянии (правились вручную?) — ничего не трогаю:")
        for b in bad:
            say("   " + b)
        sys.exit(1)
    if not todo:
        say("  ✓ файлы уже стоят — сразу к проверке")
    else:
        ts = time.strftime("%Y%m%d-%H%M%S")
        for p, cur, _ in todo:
            if cur is not None:
                p.with_name(f"{p.name}.bak.{TAG}.{ts}").write_bytes(cur)
        done = []
        try:
            for p, cur, new in todo:
                p.parent.mkdir(parents=True, exist_ok=True)               # INSTALLSAFE v1: новая папка
                tmp = p.with_name(f".{p.name}.{TAG}.tmp")
                tmp.write_bytes(new)
                os.chmod(tmp, (p.stat().st_mode & 0o777) if p.exists() else 0o644)   # права как были
                os.replace(tmp, p)
                done.append((p, cur))
        except BaseException as e:                                        # сорвалось посреди — вернуть поставленное
            for p, cur in done:
                if cur is None:
                    p.unlink(missing_ok=True)
                else:
                    p.write_bytes(cur)
            say(f"❌ не удалось поставить файлы ({e!r}) — уже поставленные возвращены, ничего не запушено")
            sys.exit(1)
        say(f"  ✓ поставлено файлов: {len(todo)}")

    def rollback(reason):
        say(f"\n↩️  ОТКАТ ({reason})")
        for p, cur, _ in todo:
            if cur is None:
                p.unlink(missing_ok=True)
            else:
                p.write_bytes(cur)
        rc, out = restart()
        say("  файлы возвращены, сервисы перезапущены" + ("" if rc == 0 else f" (рестарт: {out[-200:]})"))
        say("❌ ничего не запушено — пришли этот вывод целиком")
        sys.exit(1)

    try:
        _verify(rollback)
    except SystemExit:
        raise
    except BaseException as e:            # любой сбой после установки — откат
        rollback(f"сбой проверки: {e!r}"[:200])

    say(f"\n== итог: {len(_res)}/{len(_res)} ок")
    if not push:
        say("✅ всё проверено (без пуша)")
        return
    say("\n== ~/gitpush.sh")
    env = dict(os.environ)
    if env.get("_DPL_ORIG_PRELOAD"):
        env["LD_PRELOAD"] = env["_DPL_ORIG_PRELOAD"]
    # GITPUSHCHECK v1: вывод идёт на экран как раньше, но и читается — gitpush мог пропустить репозиторий
    pr = subprocess.Popen("bash ~/gitpush.sh", shell=True, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          text=True, errors="replace")
    skipped = []
    for line in pr.stdout:
        sys.stdout.write(line)
        sys.stdout.flush()
        if "ПРОПУЩЕН" in line or "пропущен из-за" in line or "FAILED" in line:
            skipped.append(line.strip())
    rc = pr.wait()
    if rc == 0 and not skipped:
        say("\n✅ выкачено, проверено и запушено")
    elif rc == 0:
        say("\n⚠️ выкачено и проверено, но gitpush что-то пропустил:")
        for x in dict.fromkeys(skipped):
            say("   " + x)
        say("   пришли этот вывод целиком")
        rc = 2
    else:
        say(f"\n❌ gitpush.sh вернул {rc} — пришли вывод")
    sys.exit(rc)


def _verify(rollback):
    say("\n== тесты до рестарта")
    pre_tests()
    if False in _res:
        rollback("тесты")

    say("\n== рестарт")
    since = time.time()
    rc, out = restart()
    step("systemctl restart", rc == 0, out[-200:])
    bot, dash = wait_up(since)
    step("бот поднялся (/healthz)", bot)
    step("dashboard поднялся (/miniapp)", dash)
    if False in _res:
        rollback("сервисы не поднялись")

    say("\n== живая проверка")
    try:
        live_checks()
    except Exception as e:
        step("живая проверка", False, repr(e))
    if False in _res:
        rollback("живая проверка")


if __name__ == "__main__":
    main()
