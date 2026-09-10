#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
dashboard.py: (1) /api/notes/{id}/pin_move (up/down) — порядок закреплённых;
(2) togglePin присваивает pin_order при закреплении;
(3) /api/notes/sort GET/POST — режим сортировки per-uid (между устройствами).
Идемпотентно, ast.parse, атомарная запись.
"""
import ast, os, tempfile

PATH = "/root/dashboard/dashboard.py"

# --- 1. togglePin: при закреплении присвоить pin_order (в конец) ---
ANCHOR_PIN = '''    note["pinned"] = not note.get("pinned", False)
    _write_json(_NOTES_PATH, notes)
    return {"ok": True, "id": note_id, "pinned": note["pinned"]}
'''
NEW_PIN = '''    note["pinned"] = not note.get("pinned", False)
    if note["pinned"] and "pin_order" not in note:
        # новому закреплённому — порядковый номер в конец группы
        _mx = max([n.get("pin_order", 0) for n in notes if n.get("pinned")] + [0])
        note["pin_order"] = _mx + 1
    _write_json(_NOTES_PATH, notes)
    return {"ok": True, "id": note_id, "pinned": note["pinned"]}


@app.patch("/api/notes/{note_id}/pin_move")
async def api_note_pin_move(note_id: int, body: dict, request: Request = None):
    """Двигает закреплённую заметку вверх/вниз среди закреплённых (swap pin_order)."""
    _uid = getattr(request.state, "uid", _ADMIN_USER_ID) if request is not None else _ADMIN_USER_ID
    direction = str(body.get("dir", "")).strip()
    if direction not in ("up", "down"):
        return {"ok": False, "error": "bad dir"}
    notes = _read_json(_NOTES_PATH)
    if not isinstance(notes, list):
        return {"ok": False, "error": "notes.json corrupted"}
    # закреплённые владельца, отсортированные по текущему pin_order
    pinned = [n for n in notes if n.get("pinned") and _note_owned(n, _uid)]
    # нормализуем pin_order (у кого нет — по текущему порядку в файле)
    pinned_sorted = sorted(pinned, key=lambda n: n.get("pin_order", 1e9))
    for i, n in enumerate(pinned_sorted):
        n["pin_order"] = i + 1
    idx = next((i for i, n in enumerate(pinned_sorted) if n.get("id") == note_id), None)
    if idx is None:
        return {"ok": False, "error": "not found or not pinned"}
    swap = idx - 1 if direction == "up" else idx + 1
    if swap < 0 or swap >= len(pinned_sorted):
        return {"ok": True, "id": note_id, "moved": False}  # уже с краю
    a, b = pinned_sorted[idx], pinned_sorted[swap]
    a["pin_order"], b["pin_order"] = b["pin_order"], a["pin_order"]
    _write_json(_NOTES_PATH, notes)
    return {"ok": True, "id": note_id, "moved": True}


# ── Режим сортировки заметок (per-uid, между устройствами) ────────────
_UIPREFS_PATH = "/root/telegram_bot/Data/ui_prefs.json"


@app.get("/api/notes/sort")
async def api_notes_sort_get(request: Request = None):
    _uid = getattr(request.state, "uid", _ADMIN_USER_ID) if request is not None else _ADMIN_USER_ID
    prefs = _read_json(_UIPREFS_PATH)
    if not isinstance(prefs, dict):
        prefs = {}
    val = (prefs.get(str(_uid)) or {}).get("notes_sort", "new")
    return {"ok": True, "sort": val}


@app.post("/api/notes/sort")
async def api_notes_sort_set(body: dict, request: Request = None):
    _uid = getattr(request.state, "uid", _ADMIN_USER_ID) if request is not None else _ADMIN_USER_ID
    val = str(body.get("sort", "")).strip()
    if val not in ("new", "old", "pin", "tag"):
        return {"ok": False, "error": "bad sort"}
    prefs = _read_json(_UIPREFS_PATH)
    if not isinstance(prefs, dict):
        prefs = {}
    entry = prefs.get(str(_uid), {})
    entry["notes_sort"] = val
    prefs[str(_uid)] = entry
    _write_json(_UIPREFS_PATH, prefs)
    return {"ok": True, "sort": val}
'''


def main():
    src = open(PATH, encoding="utf-8").read()
    if "pin_move" in src:
        print("✓ pin_move уже есть — пропускаю.")
        return
    if src.count(ANCHOR_PIN) != 1:
        raise SystemExit(f"❌ якорь toggle_pin count={src.count(ANCHOR_PIN)}")
    src = src.replace(ANCHOR_PIN, NEW_PIN, 1)
    ast.parse(src)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(PATH), suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(src)
    os.replace(tmp, PATH)
    print("✅ dashboard.py: pin_move + notes/sort + pin_order при закреплении")


if __name__ == "__main__":
    main()
