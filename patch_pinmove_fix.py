#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Фикс pin_move: pin_order=None (ключ есть, значение None) ломал sorted (TypeError)
и .get(...,1e9) возвращал None. Заменяем на устойчивый к None ключ.
Идемпотентно, ast.parse.
"""
import ast, os, tempfile

PATH = "/root/dashboard/dashboard.py"

# было: сортировка и max с .get(...,1e9) / .get(...,0) — None ломает
OLD1 = '''    _mx = max([n.get("pin_order", 0) for n in notes if n.get("pinned")] + [0])'''
NEW1 = '''    _mx = max([(n.get("pin_order") or 0) for n in notes if n.get("pinned")] + [0])'''

OLD2 = '''    pinned_sorted = sorted(pinned, key=lambda n: n.get("pin_order", 1e9))'''
NEW2 = '''    pinned_sorted = sorted(pinned, key=lambda n: n.get("pin_order") if n.get("pin_order") is not None else 1e9)'''


def main():
    src = open(PATH, encoding="utf-8").read()
    changed = False
    if OLD1 in src:
        src = src.replace(OLD1, NEW1, 1); changed = True
    if OLD2 in src:
        src = src.replace(OLD2, NEW2, 1); changed = True
    if not changed:
        if 'n.get("pin_order") if n.get("pin_order") is not None' in src:
            print("✓ фикс уже применён.")
            return
        raise SystemExit("❌ якоря не найдены — проверь, что backend-патч применён")
    ast.parse(src)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(PATH), suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(src)
    os.replace(tmp, PATH)
    print("✅ pin_move: устойчивость к pin_order=None")


if __name__ == "__main__":
    main()
