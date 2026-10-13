#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Авто-очистка выполненных задач старше N дней + их вложений.
Запускается systemd-таймером (todos-autoclean.timer), НЕ внутри dashboard.

Поведение:
  - читает конфиг из ui_prefs.json ключ 'todos_autoclean' = {enabled, days}
  - если enabled != true — выходит, ничего не делая
  - находит done-задачи с done_at старше N дней (done_at парсится как '%Y-%m-%d %H:%M', MSK)
  - задачи БЕЗ done_at НЕ трогает (страховка от сноса легаси без даты)
  - бэкапит todos.json в Data/backups/autoclean/ (хранит последние KEEP_BACKUPS)
  - удаляет записи из json и РОВНО их папки Data/attachments/todo_{id}
    (сам, не через общий GC — безопаснее в standalone-контексте)
  - логирует в stdout (journald подхватит)

Безвозвратно: у джоба нет undo. Единственная страховка — бэкап json (файлы не вернуть).
"""
import json, os, sys, shutil, glob
from datetime import datetime, timezone, timedelta

TODOS   = "/root/telegram_bot/Data/todos.json"
PREFS   = "/root/telegram_bot/Data/ui_prefs.json"
ATTACH  = "/root/telegram_bot/Data/attachments"
BKP_DIR = "/root/telegram_bot/Data/backups/autoclean"
KEEP_BACKUPS = 7
MSK = timezone(timedelta(hours=3))
FMT = "%Y-%m-%d %H:%M"


def log(msg):
    print(f"[todos-autoclean] {msg}", flush=True)


def load_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def main():
    prefs = load_json(PREFS, {})
    cfg = (prefs or {}).get("todos_autoclean") or {}
    if not cfg.get("enabled"):
        log("disabled — выходим")
        return 0
    try:
        days = int(cfg.get("days", 30))
    except Exception:
        days = 30
    days = max(1, min(3650, days))
    cutoff = datetime.now(MSK) - timedelta(days=days)
    log(f"enabled, порог {days} дн., cutoff={cutoff.strftime(FMT)}")

    data = load_json(TODOS, None)
    if not isinstance(data, dict):
        log("todos.json не dict или не читается — НИЧЕГО не делаем")
        return 0

    victims = []  # (owner, list_name, task)
    for owner, cont in data.items():
        if not isinstance(cont, dict):
            continue
        for lname, items in cont.items():
            if not isinstance(items, list):
                continue
            for t in items:
                if not (isinstance(t, dict) and t.get("done")):
                    continue
                da = t.get("done_at")
                if not da:
                    continue  # нет даты — не трогаем
                try:
                    dt = datetime.strptime(str(da)[:16], FMT).replace(tzinfo=MSK)
                except Exception:
                    continue  # кривая дата — не трогаем
                if dt < cutoff:
                    victims.append((owner, lname, t))

    if not victims:
        log("нет задач старше порога — выходим")
        return 0

    log(f"под удаление: {len(victims)} задач")

    # бэкап json ПЕРЕД правкой
    os.makedirs(BKP_DIR, exist_ok=True)
    stamp = datetime.now(MSK).strftime("%Y%m%d_%H%M%S")
    bkp = os.path.join(BKP_DIR, f"todos_{stamp}.json")
    try:
        shutil.copy2(TODOS, bkp)
        log(f"бэкап: {bkp}")
    except Exception as e:
        log(f"НЕ смог сделать бэкап ({e}) — прерываемся, ничего не удаляем")
        return 1

    # удаляем записи
    vic_ids = set()
    for owner, lname, t in victims:
        vic_ids.add(t.get("id"))
    for owner, cont in data.items():
        if not isinstance(cont, dict):
            continue
        for lname, items in list(cont.items()):
            if not isinstance(items, list):
                continue
            cont[lname] = [i for i in items
                           if not (isinstance(i, dict) and i.get("done")
                                   and i.get("id") in vic_ids and i.get("done_at"))]

    try:
        with open(TODOS, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
    except Exception as e:
        log(f"ошибка записи todos.json ({e}) — вложения НЕ трогаем")
        return 1

    # удаляем ровно папки этих задач
    freed = 0
    folders = 0
    for tid in vic_ids:
        if tid is None:
            continue
        p = os.path.join(ATTACH, f"todo_{tid}")
        if os.path.isdir(p):
            for root, _, files in os.walk(p):
                for fn in files:
                    try:
                        freed += os.path.getsize(os.path.join(root, fn))
                    except Exception:
                        pass
            shutil.rmtree(p, ignore_errors=True)
            folders += 1

    log(f"удалено задач={len(vic_ids)}, папок={folders}, освобождено={freed/1048576:.1f} МБ")

    # ретеншн бэкапов
    baks = sorted(glob.glob(os.path.join(BKP_DIR, "todos_*.json")))
    for old in baks[:-KEEP_BACKUPS]:
        try:
            os.remove(old)
            log(f"удалён старый бэкап: {os.path.basename(old)}")
        except Exception:
            pass

    return 0


if __name__ == "__main__":
    sys.exit(main())
