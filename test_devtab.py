"""🛠 Разработка (DEVTAB v1): выкатки по логам, git по репозиториям, запуск тестов, конспекты.
Всё — только владельцу; гость получает 403 на каждом /api/dev/*."""
import os
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D
from fastapi.testclient import TestClient

O, X = D._ADMIN_USER_ID, 333444

OK_LOG = """== devtab: проверка состояния файлов
  ✓ поставлено файлов: 2

== тесты до рестарта
  ✅ pytest MiniApp — 300 passed

== итог: 12/12 ок

== ~/gitpush.sh
=== /root/dashboard ===
✅ выкачено, проверено и запушено
"""
WARN_LOG = OK_LOG.replace("✅ выкачено, проверено и запушено",
                          "⚠️ telegram_bot пропущен из-за smoke. Запусти /smoke для деталей.\n\n"
                          "⚠️ выкачено и проверено, но gitpush что-то пропустил:\n   ⚠️ telegram_bot пропущен из-за smoke.")
RB_LOG = """== x: проверка состояния файлов
  ✅ js-check
  ❌ pytest MiniApp — 1 failed, 299 passed
↩️  ОТКАТ (тесты)
  файлы возвращены, сервисы перезапущены
❌ ничего не запушено — пришли этот вывод целиком
"""
OLD_TPL_LOG = OK_LOG.replace("=== /root/dashboard ===", "⚠️ telegram_bot пропущен из-за smoke. Запусти /smoke для деталей.")


@pytest.fixture
def env(monkeypatch, tmp_path):
    logs = tmp_path / "tmp"
    logs.mkdir()
    monkeypatch.setattr(D, "_DEV_LOG_DIR", str(logs))
    monkeypatch.setattr(D, "_verify_init_data", lambda s: int(s[4:]) if s.startswith("uid:") else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda u: u in (O, X))
    t = TestClient(D.app)

    def call(uid, method, path, body=None):
        r = t.request(method, path, json=body, headers={"X-Telegram-Init-Data": f"uid:{uid}"})
        return r.status_code, r.json()
    call.logs, call.tmp = logs, tmp_path
    return call


def _git(repo, *a):
    subprocess.run(["git", "-C", str(repo), *a], check=True, capture_output=True,
                   env={**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t",
                        "GIT_COMMITTER_EMAIL": "t@t"})


def test_parse_log_statuses():
    assert D._dev_parse_log(OK_LOG)["status"] == "ok"
    assert D._dev_parse_log(OK_LOG)["total"] == "12/12"
    w = D._dev_parse_log(WARN_LOG)
    assert w["status"] == "warn" and any("telegram_bot пропущен" in x for x in w["skipped"])
    r = D._dev_parse_log(RB_LOG)
    assert r["status"] == "rollback" and r["failed_steps"] == ["pytest MiniApp — 1 failed, 299 passed"] and r["ok_steps"] == 1
    # старый шаблон писал «запушено», хотя бот пропущен, — пропуск всё равно виден
    assert D._dev_parse_log(OLD_TPL_LOG)["skipped"]
    assert D._dev_parse_log("")["status"] == "empty"
    assert D._dev_parse_log("  ✓ файлы уже стоят\n✅ всё проверено (без пуша)\n")["status"] == "checked"
    assert D._dev_parse_log("❌ Эти файлы не в ожидаемом состоянии (правились вручную?)")["status"] == "blocked"


def test_deploy_running_and_waiting_detected():
    procs = ["sh -c while pgrep -f \"deploy_test[s].py\" >/dev/null; do sleep 5; done; python3 /tmp/deploy_totpadd.py",
             "python3 /tmp/deploy_tests2.py", "/usr/bin/python3 /tmp/deploy_tests2.pyc"]
    assert D._dev_deploy_state("deploy_tests2", procs) == "running"
    assert D._dev_deploy_state("deploy_totpadd", procs) == "waiting"
    assert D._dev_deploy_state("deploy_money", procs) is None
    assert D._dev_deploy_state("deploy_tests", procs) is None       # deploy_tests2 — не deploy_tests


def test_status_lists_deploys_newest_first(env):
    for i, (n, t) in enumerate((("deploy_a", OK_LOG), ("deploy_b", RB_LOG), ("deploy_c", WARN_LOG))):
        p = env.logs / f"{n}.log"
        p.write_text(t, encoding="utf-8")
        os.utime(p, (1_700_000_000 + i * 100, 1_700_000_000 + i * 100))
    (env.logs / "other.log").write_text("x")
    (env.logs / "deploy_bad name.log").write_text("x")
    st, d = env(O, "GET", "/api/dev/status")
    assert st == 200 and d["ok"]
    assert [x["name"] for x in d["deploys"]] == ["deploy_c", "deploy_b", "deploy_a"]
    assert [x["status"] for x in d["deploys"]] == ["warn", "rollback", "ok"]
    assert {r["name"] for r in d["repos"]} == {"telegram_bot", "dashboard", "vk_bot", "vps-infra", "nprunner"}
    assert {t["key"] for t in d["tests"]} == {"telegram_bot", "dashboard", "vk_bot"}


def test_repo_info(tmp_path):
    origin, repo = tmp_path / "o.git", tmp_path / "r"
    subprocess.run(["git", "init", "-q", "--bare", "-b", "master", str(origin)], check=True)
    subprocess.run(["git", "init", "-q", "-b", "master", str(repo)], check=True)
    (repo / "a.py").write_text("1")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "первый")
    _git(repo, "remote", "add", "origin", str(origin))
    _git(repo, "push", "-q", "origin", "master")
    _git(repo, "fetch", "-q", "origin")
    (repo / "a.py").write_text("2")
    _git(repo, "commit", "-qam", "второй | с чертой")
    (repo / "new.txt").write_text("x")
    r = D._dev_repo("r", str(repo))
    assert r["ok"] and r["branch"] == "master"
    assert [c["subject"] for c in r["commits"]] == ["второй | с чертой", "первый"] and r["commits"][0]["ts"] > 0
    assert r["ahead"] == 1 and r["behind"] == 0                     # один коммит не запушен
    assert r["dirty_count"] == 1 and r["dirty"] == ["new.txt"]
    assert r["fetched"] > 0
    assert D._dev_repo("x", str(tmp_path / "нет"))["ok"] is False


def test_log_endpoint_validates_name(env):
    (env.logs / "deploy_x.log").write_text(OK_LOG, encoding="utf-8")
    (env.tmp / "secret.log").write_text("секрет")
    st, d = env(O, "GET", "/api/dev/log?name=deploy_x")
    assert d["ok"] and "итог: 12/12" in d["text"]
    for bad in ("../secret", "deploy_x/../../secret", "deploy_", "passwd", "deploy_X", "dev_tests_../x"):
        st, d = env(O, "GET", "/api/dev/log?name=" + bad)
        assert d["ok"] is False, bad
    st, d = env(O, "GET", "/api/dev/log?name=deploy_none")
    assert d["ok"] is False and d["error"] == "лога нет"


def test_tests_start_uses_systemd_run_with_limits(env, monkeypatch):
    calls = []

    def fake(args, cwd=None, timeout=15):
        calls.append(args)
        if args[:2] == ["systemctl", "is-active"]:
            return 3, "inactive\n"
        return 0, ""
    monkeypatch.setattr(D, "_dev_run", fake)
    st, d = env(O, "POST", "/api/dev/tests", {"repo": "telegram_bot"})
    assert d == {"ok": True}
    run = [c for c in calls if c[0] == "systemd-run"][0]
    assert "--unit=dev-tests-telegram-bot" in run and "MemoryMax=1200M" in run and "CPUWeight=20" in run
    assert "--working-directory=/root/telegram_bot" in run
    assert "venv/bin/python -m pytest" in run[-1] and "__RC=$?" in run[-1]
    st, d = env(O, "POST", "/api/dev/tests", {"repo": "rm -rf /"})
    assert d["ok"] is False
    # уже идут — второй раз не запускаем
    monkeypatch.setattr(D, "_dev_run", lambda a, cwd=None, timeout=15: (0, "active\n") if a[1] == "is-active" else (0, ""))
    st, d = env(O, "POST", "/api/dev/tests", {"repo": "dashboard"})
    assert d == {"ok": False, "error": "Уже идут"}


def test_tests_state_parses_log(env, monkeypatch):
    monkeypatch.setattr(D, "_dev_run", lambda a, cwd=None, timeout=15: (3, "inactive\n"))
    (env.logs / "dev_tests_dashboard.log").write_text(
        "__START=1\n....F\nFAILED test_x.py::test_y - assert 1 == 2\n"
        "1 failed, 300 passed, 1 warning in 18.53s\n__RC=1\n", encoding="utf-8")
    s = D._dev_tests_state("dashboard")
    assert s["summary"] == "1 failed, 300 passed, 1 warning in 18.53s" and s["rc"] == 1
    assert s["failed"] == ["FAILED test_x.py::test_y - assert 1 == 2"] and not s["running"]


def test_guest_gets_403_everywhere(env):
    for m, p, b in (("GET", "/api/dev/status", None), ("GET", "/api/dev/log?name=deploy_x", None),
                    ("POST", "/api/dev/fetch", {}), ("POST", "/api/dev/tests", {"repo": "dashboard"})):
        st, d = env(X, m, p, b)
        assert st == 403, (p, st)


def test_dev_conspect_modes_cached_separately(env, monkeypatch, tmp_path):
    seen = []
    monkeypatch.setattr(D, "_QA_CACHE_PATH", str(tmp_path / "qa.json"))
    monkeypatch.setattr(D, "_qa_groq", lambda topic, detail, mode="qa": seen.append((topic, detail, mode)) or f"{mode}:{detail}")
    for mode, detail in (("dev", False), ("dev", True), ("devint", False), ("qa", False), ("weird", False)):
        st, d = env(O, "POST", "/api/qa_learn", {"topic": "asyncio", "detail": detail, "mode": mode})
        assert st == 200 and not d.get("error")
    assert seen == [("asyncio", False, "dev"), ("asyncio", True, "dev"), ("asyncio", False, "devint"),
                    ("asyncio", False, "qa")]                       # «weird» → qa, уже в кэше
    import json
    keys = set(json.load(open(tmp_path / "qa.json", encoding="utf-8")))
    assert {"v:asyncio", "vd:asyncio", "vi:asyncio", "s:asyncio"} <= keys
    st, d = env(O, "POST", "/api/qa_learn", {"topic": "asyncio", "mode": "dev"})
    assert d["cached"] and d["content"] == "dev:False"


def test_dev_prompt_is_about_development():
    src = open(D.__file__, encoding="utf-8").read() + open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp_devtools.js"), encoding="utf-8").read()
    i = src.index('elif mode in ("dev", "devint")')
    body = src[i:i + 2500]
    assert "разработ" in body and "QA" not in body.split("elif mode ==")[0]


def test_tests_shell_really_records_exit_code(env, monkeypatch):
    """Команда из нескольких частей и exit — лог всё равно получает весь вывод и код выхода."""
    monkeypatch.setattr(D, "_DEV_TESTS", {"dashboard": (str(env.tmp), "echo один; echo 'FAILED t.py::x'; echo '1 failed in 0.1s'; exit 3")})
    real = D._dev_run

    def fake(args, cwd=None, timeout=15):
        if args[0] == "systemd-run":
            return real(args[-3:], timeout=10)                  # /bin/sh -c "…" — выполняем по-настоящему
        if args[:2] == ["systemctl", "is-active"]:
            return 3, "inactive\n"
        return 0, ""
    monkeypatch.setattr(D, "_dev_run", fake)
    assert D._dev_tests_start("dashboard") == {"ok": True}
    text = (env.logs / "dev_tests_dashboard.log").read_text(encoding="utf-8")
    assert text.startswith("__START=") and "один" in text and text.rstrip().endswith("__RC=3")
    s = D._dev_tests_state("dashboard")
    assert s["rc"] == 3 and s["summary"] == "1 failed in 0.1s" and s["failed"] == ["FAILED t.py::x"]


def test_fetch_skips_missing_repos(env, monkeypatch, tmp_path):
    monkeypatch.setattr(D, "_DEV_REPOS", [("нет", str(tmp_path / "nope"))])
    st, d = env(O, "POST", "/api/dev/fetch", {})
    assert d == {"ok": True, "result": {"нет": "skip"}}


def test_old_template_ok_with_skipped_is_warn():
    """Старый шаблон писал «запушено», хотя gitpush пропустил бота, — во вкладке это ⚠️, а не ✅."""
    assert D._dev_parse_log(OLD_TPL_LOG)["status"] == "warn"


def test_forget_one_and_all_keeps_running(env, monkeypatch):
    for n in ("deploy_a", "deploy_b", "deploy_run"):
        (env.logs / f"{n}.log").write_text(OK_LOG, encoding="utf-8")
    (env.logs / "dev_tests_dashboard.log").write_text("x")
    monkeypatch.setattr(D, "_dev_procs", lambda: ["python3 /tmp/deploy_run.py"])
    st, d = env(O, "POST", "/api/dev/forget", {"name": "deploy_a"})
    assert d == {"ok": True, "removed": ["deploy_a"], "busy": []} and not (env.logs / "deploy_a.log").exists()
    st, d = env(O, "POST", "/api/dev/forget", {"name": "deploy_run"})
    assert d["ok"] is False and "идёт" in d["error"] and (env.logs / "deploy_run.log").exists()
    for bad in ("../x", "deploy_a/../../x", "dev_tests_dashboard", ""):
        st, d = env(O, "POST", "/api/dev/forget", {"name": bad})
        assert d["ok"] is False, bad
    st, d = env(O, "POST", "/api/dev/forget", {"all": True})
    assert d["removed"] == ["deploy_b"] and d["busy"] == ["deploy_run"]
    assert sorted(p.name for p in env.logs.iterdir()) == ["deploy_run.log", "dev_tests_dashboard.log"]
    st, d = env(X, "POST", "/api/dev/forget", {"all": True})
    assert st == 403 and (env.logs / "deploy_run.log").exists()


def test_banner_wording():
    h = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp.html"), encoding="utf-8").read() + open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp_devtools.js"), encoding="utf-8").read()
    assert "DEVBANNER v1" in h and "Идёт выкатка " in h and "в очереди " in h
    # только что идёт — без указаний к действию
    assert "DEVBANNER v3" in h and "файлы на сервере пока не трогаю" not in h and "не меняй файлы" not in h and "ничего не правь руками" not in h
    assert "перезапуститься" not in h[h.index("DEVBANNER v1"):h.index("DEVBANNER v3")]


def test_header_buttons_do_not_float():
    """Кнопки в заголовках («🧹 Убрать завершённые», «⟳ Сверить с GitHub») — в потоке, а не float: на узком экране
    с крупным шрифтом float уезжал на первую карточку."""
    h = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp.html"), encoding="utf-8").read() + open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp_devtools.js"), encoding="utf-8").read()
    assert "DEVHD v1" in h and ".sys-hd .dev-fetch { float:right" not in h and "#dev-ops .sys-hd { display:flex" in h


def test_devpolish_tools_explained_and_refresh_always():
    """Каждый инструмент — с описанием и примером; «↻ обновить» у любого конспекта (и в «Тестировании»);
    без подписей у «Тесты» и под пустыми заметками; у счётчиков своя иконка (🔢 — коды 2FA)."""
    h = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp.html"), encoding="utf-8").read() + open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp_devtools.js"), encoding="utf-8").read()
    i = h.index("var ABOUT = {")
    about = h[i:h.index("};", i)]
    for k in ("json", "re", "enc", "jwt", "ts", "hash", "cron", "uuid"):
        assert f"\n    {k}: '" in about, k
        assert f"k === '{k}'" in h, k
    assert "Показать на примере" in h and "DEVPOLISH v1" in h
    # QA notes are now loaded from the cold reference module.
    reference = Path(__file__).with_name("miniapp_reference.js").read_text(encoding="utf-8")
    assert "🆕 только что · " in h and "(cached ? " in h
    assert "🆕 только что" in reference and "(cached ? " in reference
    assert "🧪 Тесты <span" not in h and "Пока нет заметок с тегом Dev" not in h
    meters_start = h.index('data-tab="meters"')
    meters_tab = h[meters_start:h.index("</button>", meters_start)]
    assert '<span class="tab-icon" aria-hidden="true">🧮</span>' in meters_tab
    assert '<span class="tab-label">Счётчики</span>' in meters_tab
    assert "🔢" not in meters_tab


def test_live_log_after_offset_and_running(env, monkeypatch):
    """DEVLIVE v1: after=N — только дописанное; running — идёт ли выкатка; лог начат заново — reset."""
    p = env.logs / "deploy_live.log"
    p.write_text("строка 1\n", encoding="utf-8")
    monkeypatch.setattr(D, "_dev_procs", lambda: ["python3 /tmp/deploy_live.py"])
    st, d = env(O, "GET", "/api/dev/log?name=deploy_live")
    assert d["ok"] and d["reset"] and d["text"] == "строка 1\n" and d["running"] is True
    n = d["size"]
    with open(p, "a", encoding="utf-8") as f:
        f.write("строка 2 ✅\n")
    st, d = env(O, "GET", f"/api/dev/log?name=deploy_live&after={n}")
    assert d["text"] == "строка 2 ✅\n" and not d["reset"] and d["size"] > n
    st, d2 = env(O, "GET", f"/api/dev/log?name=deploy_live&after={d['size']}")
    assert d2["text"] == "" and not d2["reset"]
    p.write_text("новый запуск\n", encoding="utf-8")                         # лог перезаписан — короче, чем было
    monkeypatch.setattr(D, "_dev_procs", lambda: [])
    st, d3 = env(O, "GET", f"/api/dev/log?name=deploy_live&after={d['size']}")
    assert d3["reset"] and d3["text"] == "новый запуск\n" and d3["running"] is False
    monkeypatch.setattr(D, "_dev_run", lambda a, cwd=None, timeout=15: (0, "active\n"))
    (env.logs / "dev_tests_dashboard.log").write_text("__START=1\n")
    st, d4 = env(O, "GET", "/api/dev/log?name=dev_tests_dashboard")
    assert d4["running"] is True

