#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
miniapp.html: чекбоксы-подзадачи в заметках. Строки "- [ ] x" / "- [x] x"
рендерятся кликабельными чекбоксами (A1: тап по квадрату — переключить,
не открывая редактор). Сохранение через PUT /api/notes/{id}.
Идемпотентно, node --check снаружи.
"""
import os, tempfile

PATH = "/root/dashboard/miniapp.html"

# 1. в _noteCard: прогнать текст через _subtaskHtml(.., n.id)
ANCHOR = "  var _nInner = (n.pinned ? '\\ud83d\\udccc ' : '') + _mdHtml(escHtml(_nt));\n"
NEW = "  var _nInner = (n.pinned ? '\\ud83d\\udccc ' : '') + _subtaskHtml(_mdHtml(escHtml(_nt)), n.id);\n"

# 2. функции перед function _noteCard(
ANCHOR_FN = "function _noteCard(n) {\n"
_fn = [
    "// Чекбоксы-подзадачи: строки '- [ ] текст' / '- [x] текст' → кликабельный чекбокс.",
    "// idx — порядковый номер чекбокса в заметке (по вхождениям), для точного тогла.",
    "function _subtaskHtml(html, noteId) {",
    "  var idx = -1;",
    "  // html уже экранирован escHtml: '- [ ]' → '- [ ]' (скобки целы), в начале строки.",
    "  return String(html).replace(/(^|<br>|\\n)\\s*-\\s*\\[( |x|X)\\]\\s?/g, function (m, pre, mark) {",
    "    idx++;",
    "    var on = (mark === 'x' || mark === 'X');",
    "    var box = on ? '\\u2611' : '\\u2610';",
    "    var st = on ? 'opacity:.55;' : '';",
    "    return pre + '<span class=\"subtask\" data-ni=\"' + noteId + '\" data-li=\"' + idx",
    "      + '\" onclick=\"_toggleSubtask(this,event)\" style=\"cursor:pointer;user-select:none;'",
    "      + st + '\">' + box + ' </span>';",
    "  });",
    "}",
    "window._toggleSubtask = _toggleSubtask;",
    "async function _toggleSubtask(el, ev) {",
    "  if (ev) { ev.stopPropagation(); ev.preventDefault(); }",
    "  var id = parseInt(el.getAttribute('data-ni'), 10);",
    "  var li = parseInt(el.getAttribute('data-li'), 10);",
    "  var note = (window._notesCache || []).find(function (x) { return x.id === id; });",
    "  if (!note) return;",
    "  // переключаем li-й чекбокс в исходном тексте",
    "  var k = -1;",
    "  var newText = String(note.text || '').replace(/-\\s*\\[( |x|X)\\]/g, function (m, mark) {",
    "    k++;",
    "    if (k !== li) return m;",
    "    var on = (mark === 'x' || mark === 'X');",
    "    return on ? '- [ ]' : '- [x]';",
    "  });",
    "  if (newText === note.text) return;",
    "  note.text = newText;  // оптимистично в кэше",
    "  renderNotes();",
    "  try {",
    "    await fetch('/api/notes/' + id, { method: 'PUT',",
    "      headers: { 'Content-Type': 'application/json' },",
    "      body: JSON.stringify({ text: newText, tags: note.tags || [] }) });",
    "  } catch (e) { if (typeof toast === 'function') toast('\\u041e\\u0448\\u0438\\u0431\\u043a\\u0430'); }",
    "}",
    "function _noteCard(n) {",
]
NEW_FN = "\n".join(_fn) + "\n"


def main():
    src = open(PATH, encoding="utf-8").read()
    if "_subtaskHtml" in src:
        print("✓ подзадачи уже есть — пропускаю.")
        return
    for name, a in (("ANCHOR", ANCHOR), ("FN", ANCHOR_FN)):
        if src.count(a) != 1:
            raise SystemExit(f"❌ якорь {name} count={src.count(a)}")
    src = src.replace(ANCHOR, NEW, 1)
    src = src.replace(ANCHOR_FN, NEW_FN, 1)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(PATH), suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(src)
    os.replace(tmp, PATH)
    os.chmod(PATH, 0o644)
    print("✅ miniapp.html: чекбоксы-подзадачи в заметках")


if __name__ == "__main__":
    main()
