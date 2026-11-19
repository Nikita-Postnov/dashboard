"""MiniApp role labels must not mutate stored roles or authorization rules."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def test_user_role_label_is_presentation_only():
    html = (ROOT / "miniapp.html").read_text(encoding="utf-8")
    lines = [line for line in html.splitlines() if "var roleLbl = u.role === 'owner'" in line]
    assert len(lines) == 1
    line = lines[0]
    assert "'Пользователь'" in line
    assert "'админ'" not in line.lower()
    assert "u.role === 'owner'" in line
    assert "\\u0432\\u043b\\u0430\\u0434\\u0435\\u043b\\u0435\\u0446" in line
    assert "var delBtn = u.role === 'owner'" in html
    assert "fetch('/api/users')" in html


def test_user_role_identifiers_and_api_are_unchanged():
    source = (ROOT / "dashboard.py").read_text(encoding="utf-8")
    assert '"role": "admin"' in source
    assert '"role": v.get("role", "admin")' in source
    assert 'x["role"] != "owner"' in source
    assert '@app.get("/api/users")' in source
    assert '@app.post("/api/users")' in source
