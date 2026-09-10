#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
miniapp.html: запоминать режим Секундомер/Таймер (_tmMode) между сессиями
через localStorage. Идемпотентно, node --check снаружи.
"""
import os, tempfile

PATH = "/root/dashboard/miniapp.html"

# 1. инициализация: читать из localStorage (дефолт 'watch')
ANCHOR_INIT = "var _tmMode = 'watch';\n"
NEW_INIT = (
    "var _tmMode = (function () {\n"
    "  try { var v = localStorage.getItem('tm_mode_v1'); return (v === 'timer' || v === 'watch') ? v : 'watch'; }\n"
    "  catch (e) { return 'watch'; }\n"
    "})();\n"
)

# 2. tmSetMode: сохранять при переключении
ANCHOR_SET = "window.tmSetMode = function (m) { _tmMode = m; _tmPaint(); };\n"
NEW_SET = (
    "window.tmSetMode = function (m) {\n"
    "  _tmMode = m;\n"
    "  try { localStorage.setItem('tm_mode_v1', m); } catch (e) {}\n"
    "  _tmPaint();\n"
    "};\n"
)


def main():
    src = open(PATH, encoding="utf-8").read()
    if "tm_mode_v1" in src:
        print("✓ сохранение режима таймера уже есть — пропускаю.")
        return
    for name, a in (("INIT", ANCHOR_INIT), ("SET", ANCHOR_SET)):
        if src.count(a) != 1:
            raise SystemExit(f"❌ якорь {name} count={src.count(a)}")
    src = src.replace(ANCHOR_INIT, NEW_INIT, 1)
    src = src.replace(ANCHOR_SET, NEW_SET, 1)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(PATH), suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(src)
    os.replace(tmp, PATH)
    os.chmod(PATH, 0o644)
    print("✅ miniapp.html: режим Секундомер/Таймер запоминается между сессиями")


if __name__ == "__main__":
    main()
