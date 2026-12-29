"""⏳ Обратный отсчёт (/api/countdowns, у каждого свой) и 🔢 коды 2FA в «Паролях» (всё на устройстве)."""
import ast
import json
import os
import re
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D
from fastapi.testclient import TestClient

O, X = D._ADMIN_USER_ID, 333
HTML = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp.html"), encoding="utf-8").read()


@pytest.fixture
def cl(monkeypatch, tmp_path):
    monkeypatch.setattr(D, "_CD_PATH", str(tmp_path / "countdowns.json"))
    monkeypatch.setattr(D, "_verify_init_data", lambda s: int(s[4:]) if s.startswith("uid:") else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda u: u in (O, X))
    c = TestClient(D.app)

    def call(uid, method, path, body=None):
        r = c.request(method, path, json=body, headers={"X-Telegram-Init-Data": f"uid:{uid}"})
        return r.status_code, r.json()
    call.path = tmp_path / "countdowns.json"
    return call


def test_crud_and_isolation(cl):
    st, d = cl(O, "POST", "/api/countdowns", {"title": "  Отпуск  в  Сочи ", "date": "2026-11-01", "time": "07:30", "emoji": "🏖"})
    assert st == 200 and d["ok"] and d["items"][0] == {"title": "Отпуск в Сочи", "date": "2026-11-01", "time": "07:30",
                                                       "yearly": False, "emoji": "🏖", "id": 1}
    cl(O, "POST", "/api/countdowns", {"title": "Годовщина", "date": "2020-06-12", "yearly": True})
    cl(X, "POST", "/api/countdowns", {"title": "Мамин юбилей", "date": "2026-12-20"})
    assert [x["title"] for x in cl(O, "GET", "/api/countdowns")[1]["items"]] == ["Отпуск в Сочи", "Годовщина"]
    assert [x["title"] for x in cl(X, "GET", "/api/countdowns")[1]["items"]] == ["Мамин юбилей"]      # у гостя своё
    # гость не трогает чужое по номеру
    assert not cl(X, "DELETE", "/api/countdowns/2")[1]["ok"]
    assert not cl(X, "POST", "/api/countdowns", {"id": 2, "title": "взлом", "date": "2026-01-01"})[1]["ok"]
    # правка и удаление своего
    d = cl(O, "POST", "/api/countdowns", {"id": 1, "title": "Отпуск", "date": "2026-11-02"})[1]
    assert d["ok"] and d["items"][0]["title"] == "Отпуск" and d["items"][0]["time"] == "" and d["items"][0]["id"] == 1
    d = cl(O, "DELETE", "/api/countdowns/1")[1]
    assert d["ok"] and [x["id"] for x in d["items"]] == [2]
    raw = json.loads(cl.path.read_text(encoding="utf-8"))
    assert set(raw) == {str(O), str(X)}


@pytest.mark.parametrize("body,err", [
    ({"title": "", "date": "2026-01-01"}, "Нужно название"),
    ({"title": "x", "date": "01.01.2026"}, "Нужна дата"),
    ({"title": "x", "date": "2026-02-30"}, "Нужна дата"),
    ({"title": "x", "date": "2026-01-01", "time": "25:00"}, "Время в формате ЧЧ:ММ"),
])
def test_validation(cl, body, err):
    assert cl(O, "POST", "/api/countdowns", body)[1] == {"ok": False, "error": err}


def test_limit(cl, monkeypatch):
    monkeypatch.setattr(D, "_CD_MAX", 2)
    for i in range(2):
        assert cl(O, "POST", "/api/countdowns", {"title": f"e{i}", "date": "2026-01-01"})[1]["ok"]
    assert "Не больше 2" in cl(O, "POST", "/api/countdowns", {"title": "e3", "date": "2026-01-01"})[1]["error"]


def test_countdown_ui_wired():
    assert "COUNTDOWN v1" in HTML and 'id="cd-box"' in HTML
    details = re.search(r"window\._TODAY_DETAILS\s*=\s*(\[[^\n]+\])", HTML)
    assert details is not None
    assert {"fx-box", "cd-box"} <= set(ast.literal_eval(details.group(1)))  # раскрытие запоминается
    assert "отсчёт" in open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp_reference.js"), encoding="utf-8").read().lower()


VAULT_TOOLS = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp_vault_tools.js"), encoding="utf-8").read()


def test_totp_in_vault_client_side_only():
    assert "TOTP2FA v1" in VAULT_TOOLS and "crypto.subtle.sign('HMAC'" in VAULT_TOOLS
    assert "'2FA: ' + _totp.store(totpP)" in HTML                # ключ — полем внутри шифрованной записи
    assert "title=\"Коды 2FA\"" in HTML and "window.vaultCodes" in VAULT_TOOLS and "window.vaultImportMigration" in VAULT_TOOLS
    assert "_field('2FA', '••••••')" in HTML                                 # на экране ключ не показываем
    # сервер про 2FA ничего не знает — ни одного нового эндпоинта
    assert "totp" not in open(D.__file__, encoding="utf-8").read().lower()


def test_ga_sync_review_flow():
    """GA-экспорт из галереи: сверка с записями, ключ дописывается в существующие."""
    h = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp.html"), encoding="utf-8").read() + VAULT_TOOLS
    for s in ("window.vaultGaImport", "window.vaultGaApply", "_gaScore", "_gaNorm", "multiple",
              "⤓ Из Google Authenticator", "уже есть в", "Новая запись"):
        assert s in h, s
    i = h.index("window.vaultGaApply")
    body = h[i:i + 3000]
    assert "Сервис:логин" in h and "одна почта не повод" in h      # реальный экспорт GA: «Google:почта»
    assert "issuer: ''" in body and "_vfSplit(x).k !== '2FA'" in body   # старый ключ заменяется, поля целы


def test_no_inline_secret_lookalikes():
    """Скан секретов в vps-infra (gitpush.sh) не должен спотыкаться о код MiniApp."""
    import re
    rx = re.compile(r'\b(?:password|passwd|secret|token|api_key)\s*[=:]\s*["\'][^"\']{8,}["\']', re.I)
    allow = ("placeholder", "example", "your_", "redacted", "xxx", "os.environ", "getenv", "dummy", "fake", "test")
    d = os.path.dirname(os.path.abspath(__file__))
    for name in ("miniapp.html", "dashboard.py", "miniapp_vault_tools.js"):
        bad = [i for i, l in enumerate(open(os.path.join(d, name), encoding="utf-8"), 1)
               if rx.search(l) and not any(a in l.lower() for a in allow)]
        assert not bad, f"{name}: строки {bad}"


def test_codes_screen_no_hint():
    """Подпись «Нажми на код — скопируется…» под кодами убрана по просьбе."""
    h = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp.html"), encoding="utf-8").read() + VAULT_TOOLS
    assert "Нажми на код" not in h


def test_totp_manage_menu():
    """⋯ у кода на экране 🔢: открыть запись / убрать 2FA (пустую запись — удалить целиком)."""
    h = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp.html"), encoding="utf-8").read() + VAULT_TOOLS
    for s in ("TOTPMANAGE v1", "window._totpMenu", "async function _totpRemove", "🗑 Убрать 2FA", "✏️ Открыть запись",
              "Удалить запись целиком?", "x.it.id);"):
        assert s in h, s
    assert "⋯ открывает запись или убирает 2FA" in open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp_reference.js"), encoding="utf-8").read()


def test_totp_form_no_caption():
    """Под полем «Ключ 2FA» нет подписи «Сейчас код… сверь с сайтом» — только ошибка при кривом ключе."""
    h = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp.html"), encoding="utf-8").read() + VAULT_TOOLS
    assert "сверь с сайтом" not in h and "QR со страницы включения 2FA или ключ вручную" not in h
    assert "Не похоже на ключ 2FA" in h


def test_totp_add_by_qr():
    """«📷 Добавить по QR» на экране кодов — как в Google Authenticator: QR со страницы включения 2FA (камера,
    скриншот или ключ вручную) → код сразу на экране, ключ сохраняется в найденную запись или новую."""
    h = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp.html"), encoding="utf-8").read() + VAULT_TOOLS
    for s in ("TOTPADD v1", "window.vaultTotpAdd", "function _totpAddText", "function _totpAddKey",
              'onclick="vaultTotpAdd()">📷 Добавить по QR', "📷 Новый код 2FA", "💾 Сохранить", "class=\"ga-name\"",
              "window._gaNameSync", "✅ Ключ 2FA добавлен в запись", "✅ Сохранено новой записью",
              "поддерживаются только коды по времени", "В QR-коде нет ключа 2FA"):
        assert s in h, s
    i = h.index("function _totpAddText")
    body = h[i:i + 900]
    assert "otpauth-migration" in body and "vaultImportMigration" in body      # экспорт GA — в массовую сверку
    assert "window._gaSingle = true" in body and "_gaReview()" in body
    assert "window._gaSingle = false" in h[h.index("window.vaultGaImport"):h.index("window.vaultGaImport") + 300]


def test_countdown_peek_full_title_and_no_emoji_caption():
    """Заголовок «⏳ Обратный отсчёт»: название ближайшего события целиком (режет только CSS, если не влезает),
    срок всегда виден; у поля эмодзи нет подписи «Эмодзи (необязательно)»."""
    h = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp.html"), encoding="utf-8").read()
    assert "CDPEEK v1" in h and "title.slice(0, 18)" not in h and 'class="cd-peek-t"' in h and 'class="cd-peek-d"' in h
    assert "Эмодзи (необязательно)" not in h and 'id="cd-emoji"' in h
    assert '<span class="cd-h">⏳ Обратный отсчёт</span>' in h

