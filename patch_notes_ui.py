#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
miniapp.html: (1) сортировка pin по pin_order; (2) кнопки вверх/вниз у закреплённых
в режиме pin; (3) pinMove; (4) onNotesSort шлёт режим на сервер; (5) loadNotes
подтягивает режим с сервера. Идемпотентно, node --check снаружи.
"""
import os, tempfile

PATH = "/root/dashboard/miniapp.html"

ANCHOR_SORT = "  else if (_noteSort === 'pin') a.sort((x, y) => (y.pinned ? 1 : 0) - (x.pinned ? 1 : 0) || dt(y).localeCompare(dt(x)));\n"
NEW_SORT = (
    "  else if (_noteSort === 'pin') a.sort((x, y) => "
    "(y.pinned ? 1 : 0) - (x.pinned ? 1 : 0) || "
    "((x.pinned && y.pinned) ? ((x.pin_order || 1e9) - (y.pin_order || 1e9)) : 0) || "
    "dt(y).localeCompare(dt(x)));\n"
)

ANCHOR_BTN = (
    "    '<button class=\"icon-btn' + (n.pinned ? ' pinned' : '') + "
    "'\" onclick=\"togglePin(' + n.id + ')\" title=\"\\u0417\\u0430\\u043a\\u0440"
    "\\u0435\\u043f\\u0438\\u0442\\u044c\">' + _icon('pin') + '</button>' +\n"
)
NEW_BTN = ANCHOR_BTN + "    _pinMoveBtns(n) +\n"

# JS-код функций пишем через список строк — избегаем ада экранирования.
ANCHOR_FN = "async function togglePin(id) {\n"
_js_lines = [
    "function _pinMoveBtns(n) {",
    "  if (!n.pinned || _noteSort !== 'pin') return '';",
    "  var pinned = (window._notesCache || []).filter(function (x) { return x.pinned; });",
    "  pinned.sort(function (a, b) { return (a.pin_order || 1e9) - (b.pin_order || 1e9); });",
    "  var i = pinned.findIndex(function (x) { return x.id === n.id; });",
    "  var up = '', down = '';",
    "  if (i > 0) {",
    "    up = '<button class=\"icon-btn\" data-pm=\"' + n.id + ':up\" onclick=\"pinMoveEv(this)\" title=\"\\u0412\\u0432\\u0435\\u0440\\u0445\">\\u2191</button>';",
    "  }",
    "  if (i >= 0 && i < pinned.length - 1) {",
    "    down = '<button class=\"icon-btn\" data-pm=\"' + n.id + ':down\" onclick=\"pinMoveEv(this)\" title=\"\\u0412\\u043d\\u0438\\u0437\">\\u2193</button>';",
    "  }",
    "  return up + down;",
    "}",
    "window.pinMoveEv = pinMoveEv;",
    "function pinMoveEv(btn) {",
    "  var v = String(btn.getAttribute('data-pm') || '').split(':');",
    "  if (v.length === 2) pinMove(parseInt(v[0], 10), v[1]);",
    "}",
    "window.pinMove = pinMove;",
    "async function pinMove(id, dir) {",
    "  try {",
    "    var r = await fetch('/api/notes/' + id + '/pin_move', { method: 'PATCH',",
    "      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dir: dir }) });",
    "    var d = await r.json();",
    "    if (d.ok) { await loadNotes(); }",
    "  } catch (e) { if (typeof toast === 'function') toast('\\u041e\\u0448\\u0438\\u0431\\u043a\\u0430'); }",
    "}",
    "async function togglePin(id) {",
]
NEW_FN = "\n".join(_js_lines) + "\n"

ANCHOR_ONSORT = (
    "function onNotesSort() {\n"
    "  _noteSort = document.getElementById('notes-sort').value;\n"
    "  try { localStorage.setItem(_NOTE_SORT_KEY, _noteSort); } catch (e) {}\n"
    "  renderNotes();\n"
    "}\n"
)
NEW_ONSORT = (
    "function onNotesSort() {\n"
    "  _noteSort = document.getElementById('notes-sort').value;\n"
    "  try { localStorage.setItem(_NOTE_SORT_KEY, _noteSort); } catch (e) {}\n"
    "  try { fetch('/api/notes/sort', { method: 'POST',\n"
    "    headers: { 'Content-Type': 'application/json' },\n"
    "    body: JSON.stringify({ sort: _noteSort }) }); } catch (e) {}\n"
    "  renderNotes();\n"
    "}\n"
)

ANCHOR_LOAD = "    window._notesCache = notes;\n"
NEW_LOAD = (
    "    window._notesCache = notes;\n"
    "    try {\n"
    "      var _sr = await fetch('/api/notes/sort');\n"
    "      var _sd = await _sr.json();\n"
    "      if (_sd && _sd.ok && _sd.sort && _sd.sort !== _noteSort) {\n"
    "        _noteSort = _sd.sort;\n"
    "        try { localStorage.setItem(_NOTE_SORT_KEY, _noteSort); } catch (e) {}\n"
    "        _restoreNotesSort();\n"
    "      }\n"
    "    } catch (e) {}\n"
)


def main():
    src = open(PATH, encoding="utf-8").read()
    if "pinMove" in src:
        print("✓ pinMove уже есть — пропускаю.")
        return
    checks = [("SORT", ANCHOR_SORT), ("BTN", ANCHOR_BTN), ("FN", ANCHOR_FN),
              ("ONSORT", ANCHOR_ONSORT), ("LOAD", ANCHOR_LOAD)]
    for name, a in checks:
        if src.count(a) != 1:
            raise SystemExit(f"❌ якорь {name} count={src.count(a)} (нужно 1)")
    src = src.replace(ANCHOR_SORT, NEW_SORT, 1)
    src = src.replace(ANCHOR_BTN, NEW_BTN, 1)
    src = src.replace(ANCHOR_FN, NEW_FN, 1)
    src = src.replace(ANCHOR_ONSORT, NEW_ONSORT, 1)
    src = src.replace(ANCHOR_LOAD, NEW_LOAD, 1)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(PATH), suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(src)
    os.replace(tmp, PATH)
    os.chmod(PATH, 0o644)
    print("✅ miniapp.html: pin_order + кнопки вверх/вниз + pinMove + серверный режим")


if __name__ == "__main__":
    main()
