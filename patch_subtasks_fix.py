#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Фикс regex подзадач:
- рендер: ловить [ ]/[x] с ОПЦИОНАЛЬНЫМ дефисом/маркером (формат Никиты — без дефиса);
- тогл: сохранять префикс (дефис не терять у markdown-заметок).
Идемпотентно, node --check снаружи.
"""
import os, tempfile

PATH = "/root/dashboard/miniapp.html"

# рендер: дефис обязателен → опционален
OLD1 = r'''  return String(html).replace(/(^|<br>|\n)\s*-\s*\[( |x|X)\]\s?/g, function (m, pre, mark) {'''
NEW1 = r'''  return String(html).replace(/(^|<br>|\n)\s*(?:[-*]\s*)?\[( |x|X)\]\s?/g, function (m, pre, mark) {'''

# тогл: захватываем префикс в группу и возвращаем его (не теряем дефис)
OLD2 = r'''  var newText = String(note.text || '').replace(/-\s*\[( |x|X)\]/g, function (m, mark) {
    k++;
    if (k !== li) return m;
    var on = (mark === 'x' || mark === 'X');
    return on ? '- [ ]' : '- [x]';
  });'''
NEW2 = r'''  var newText = String(note.text || '').replace(/((?:[-*]\s*)?)\[( |x|X)\]/g, function (m, pre, mark) {
    k++;
    if (k !== li) return m;
    var on = (mark === 'x' || mark === 'X');
    return pre + (on ? '[ ]' : '[x]');
  });'''


def main():
    src = open(PATH, encoding="utf-8").read()
    if r'((?:[-*]\s*)?)\[( |x|X)\]' in src and r'(?:[-*]\s*)?\[( |x|X)\]\s?' in src:
        print("✓ фикс regex уже применён.")
        return
    n = 0
    if OLD1 in src:
        src = src.replace(OLD1, NEW1, 1); n += 1
    if OLD2 in src:
        src = src.replace(OLD2, NEW2, 1); n += 1
    if n != 2:
        raise SystemExit(f"❌ найдено {n}/2 якорей — проверь базовый патч подзадач")
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(PATH), suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(src)
    os.replace(tmp, PATH)
    os.chmod(PATH, 0o644)
    print("✅ regex подзадач: дефис опционален, префикс сохраняется")


if __name__ == "__main__":
    main()
