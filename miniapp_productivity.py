"""NPCore productivity: personal projects, budgets, planning, rules and assignments.

Uses existing authoritative records; only metadata and approved calendar bookings
are written to new tables in the existing reminders SQLite database.
"""
from __future__ import annotations

import calendar
import math
import re
import sqlite3
import time
from contextlib import closing
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from zoneinfo import ZoneInfo

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

MSK = ZoneInfo("Europe/Moscow")
CATEGORIES = ("all", "food", "cafe", "transport", "home", "connect",
              "health", "clothes", "gifts", "fun", "other")
RECORDS = ("note", "todo", "reminder")


class Conflict(Exception):
    pass


def valid_day(raw):
    if not isinstance(raw, str) or len(raw) != 10:
        raise ValueError("Укажи дату ГГГГ-ММ-ДД")
    try:
        value = date.fromisoformat(raw)
    except ValueError:
        raise ValueError("Неверная дата") from None
    if value.isoformat() != raw or not 2020 <= value.year <= 2100:
        raise ValueError("Дата вне допустимого диапазона")
    return value


def valid_month(raw):
    if not isinstance(raw, str) or len(raw) != 7:
        raise ValueError("Укажи месяц ГГГГ-ММ")
    valid_day(raw + "-01")
    return raw


def clean_title(raw, limit=100):
    if not isinstance(raw, str):
        raise ValueError("Укажи название")
    title = " ".join(raw.strip().split())
    if not title or len(title) > limit or any(ord(c) < 32 for c in title):
        raise ValueError("Название должно содержать 1–%s символов" % limit)
    return title


def positive_id(raw, name="номер"):
    if type(raw) is not int or raw <= 0 or raw > 2**53 - 1:
        raise ValueError("Неверный " + name)
    return raw


def cents(value):
    if isinstance(value, bool) or not isinstance(value, (str, int, float)):
        raise ValueError("Неверная сумма")
    try:
        dec = Decimal(str(value).replace(",", "."))
    except InvalidOperation:
        raise ValueError("Неверная сумма") from None
    if not dec.is_finite() or dec <= 0 or dec > 100_000_000:
        raise ValueError("Лимит должен быть больше нуля")
    if dec != dec.quantize(Decimal("0.01")):
        raise ValueError("Не больше двух знаков после запятой")
    return int(dec * 100)


def day_plan(tasks, busy, day, now=None, already=()):
    """Propose 30-min blocks without writing records or bypassing existing calendar."""
    day = valid_day(day).isoformat()
    current = now or datetime.now(MSK)
    if current.tzinfo is not None:
        current = current.astimezone(MSK)
    start = 9 * 60
    if current.date().isoformat() == day:
        start = max(start, ((current.hour * 60 + current.minute + 14) // 15) * 15)
    end = 20 * 60
    periods = []
    for begin, length in busy:
        if type(begin) is not int or type(length) is not int:
            continue
        periods.append((max(0, begin), min(1440, begin + max(0, length))))
    periods.sort()

    def deadline(item):
        value = item.get("deadline_at")
        if type(value) is int and 946684800 <= value <= 4102444800:
            return datetime.fromtimestamp(value, MSK).date().isoformat()
        return None

    candidate = []
    used = set(already)
    for task in tasks:
        tid = task.get("id")
        if type(tid) is not int or tid <= 0 or task.get("done") or tid in used:
            continue
        due = deadline(task)
        priority = task.get("priority") == "high"
        if due and due < day:
            score = 0
        elif due == day:
            score = 1
        elif priority:
            score = 2
        else:
            continue
        candidate.append((score, due or "9999-12-31", tid, task))
    candidate.sort(key=lambda row: row[:3])
    result = []
    for score, due, tid, task in candidate[:20]:
        slot = start
        while slot + 30 <= end:
            overlap = next(((a, b) for a, b in periods
                            if slot < b and slot + 30 > a), None)
            if overlap is None:
                break
            slot = max(slot + 15, ((overlap[1] + 14) // 15) * 15)
        if slot + 30 > end:
            break
        periods.append((slot, slot + 30))
        periods.sort()
        result.append({"todo_id": tid, "text": str(task.get("text") or "")[:180],
                       "time": f"{slot // 60:02d}:{slot % 60:02d}",
                       "duration": 30,
                       "reason": ("Просрочено" if score == 0 else
                                  "Срок сегодня" if score == 1 else
                                  "Высокая важность")})
    return result


class Store:
    def __init__(self, path, env):
        self.path = str(path)
        self.env = env

    def connect(self):
        c = sqlite3.connect(self.path, timeout=10)
        c.row_factory = sqlite3.Row
        try:
            c.execute("PRAGMA busy_timeout=10000")
            c.executescript("""
                CREATE TABLE IF NOT EXISTS np_projects (
                  id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL,
                  title TEXT NOT NULL, created_ts INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS np_project_links (
                  project_id INTEGER NOT NULL, kind TEXT NOT NULL,
                  record_id INTEGER NOT NULL, identity TEXT NOT NULL,
                  PRIMARY KEY(project_id,kind,record_id));
                CREATE TABLE IF NOT EXISTS np_budgets (
                  uid INTEGER NOT NULL, month TEXT NOT NULL, category TEXT NOT NULL,
                  limit_cents INTEGER NOT NULL, PRIMARY KEY(uid,month,category));
                CREATE TABLE IF NOT EXISTS np_rules (
                  id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL,
                  kind TEXT NOT NULL, threshold INTEGER NOT NULL,
                  enabled INTEGER NOT NULL DEFAULT 1);
                CREATE TABLE IF NOT EXISTS np_rule_actions (
                  uid INTEGER NOT NULL, rule_id INTEGER NOT NULL, action TEXT NOT NULL,
                  PRIMARY KEY(uid,rule_id));
                CREATE TABLE IF NOT EXISTS np_rule_reminders (
                  uid INTEGER NOT NULL, rule_id INTEGER NOT NULL, day TEXT NOT NULL,
                  PRIMARY KEY(uid,rule_id,day));
                CREATE TABLE IF NOT EXISTS np_financial_goals (
                  id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL,
                  title TEXT NOT NULL, target_cents INTEGER NOT NULL,
                  saved_cents INTEGER NOT NULL DEFAULT 0,
                  active INTEGER NOT NULL DEFAULT 1, created_ts INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS np_goal_contributions (
                  uid INTEGER NOT NULL, goal_id INTEGER NOT NULL,
                  request_id TEXT NOT NULL, amount_cents INTEGER NOT NULL,
                  created_ts INTEGER NOT NULL, UNIQUE(uid,goal_id,request_id));
                CREATE TABLE IF NOT EXISTS np_rule_events (
                  id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL,
                  rule_id INTEGER NOT NULL, event_key TEXT NOT NULL,
                  message TEXT NOT NULL, created_ts INTEGER NOT NULL,
                  UNIQUE(uid,rule_id,event_key));
                CREATE TABLE IF NOT EXISTS np_shared_assignments (
                  list_id INTEGER NOT NULL, item_id INTEGER NOT NULL,
                  assigned_uid INTEGER NOT NULL, due_on TEXT,
                  actor_uid INTEGER NOT NULL, updated_ts INTEGER NOT NULL,
                  PRIMARY KEY(list_id,item_id));
                CREATE TABLE IF NOT EXISTS np_plan_bookings (
                  uid INTEGER NOT NULL, todo_id INTEGER NOT NULL, day TEXT NOT NULL,
                  record_identity TEXT NOT NULL, event_id INTEGER NOT NULL,
                  PRIMARY KEY(uid,todo_id,day));
            """)
            c.commit()
            return c
        except Exception:
            c.close()
            raise

    def record(self, uid, kind, rid):
        if kind not in RECORDS:
            raise ValueError("Выбери заметку, задачу или напоминание")
        positive_id(rid, "записи")
        records = self.env["_record_features"]
        item = records.get(uid, kind, rid)
        identity = records.identity(uid, kind, rid)
        return item, identity

    def projects(self, uid):
        with closing(self.connect()) as c:
            projects = [dict(row) for row in c.execute(
                "SELECT id,title FROM np_projects WHERE uid=? ORDER BY id DESC", (uid,))]
            for project in projects:
                items = c.execute(
                    "SELECT kind,record_id,identity FROM np_project_links WHERE project_id=?",
                    (project["id"],)).fetchall()
                project["records"] = []
                for entry in items:
                    try:
                        row, identity = self.record(uid, entry["kind"], entry["record_id"])
                    except (HTTPException, ValueError, KeyError):
                        continue
                    if identity != entry["identity"]:
                        continue
                    project["records"].append({
                        "type": entry["kind"], "id": entry["record_id"],
                        "text": str(row.get("text") or "")[:160],
                        "done": bool(row.get("done")),
                    })
                project["total"] = len(project["records"])
                project["completed"] = sum(x["done"] for x in project["records"])
        return projects

    def add_project(self, uid, title):
        title = clean_title(title)
        with closing(self.connect()) as c:
            with c:
                cur = c.execute(
                    "INSERT INTO np_projects(uid,title,created_ts) VALUES(?,?,?)",
                    (uid, title, int(time.time())))
            return cur.lastrowid

    def link_project(self, uid, project_id, kind, record_id):
        positive_id(project_id, "проекта")
        item, identity = self.record(uid, kind, record_id)
        with closing(self.connect()) as c:
            with c:
                if not c.execute(
                    "SELECT 1 FROM np_projects WHERE id=? AND uid=?",
                    (project_id, uid)).fetchone():
                    raise LookupError("Проект не найден")
                c.execute(
                    "INSERT INTO np_project_links(project_id,kind,record_id,identity) "
                    "VALUES(?,?,?,?) ON CONFLICT(project_id,kind,record_id) "
                    "DO UPDATE SET identity=excluded.identity",
                    (project_id, kind, record_id, identity))
        return {"text": str(item.get("text") or "")[:160]}

    def unlink_project(self, uid, project_id, kind, record_id):
        positive_id(project_id, "проекта")
        positive_id(record_id, "записи")
        if kind not in RECORDS:
            raise ValueError("Неизвестный тип записи")
        with closing(self.connect()) as c:
            with c:
                if not c.execute(
                    "SELECT 1 FROM np_projects WHERE id=? AND uid=?",
                    (project_id, uid)).fetchone():
                    raise LookupError("Проект не найден")
                changed = c.execute(
                    "DELETE FROM np_project_links "
                    "WHERE project_id=? AND kind=? AND record_id=?",
                    (project_id, kind, record_id)).rowcount
        if not changed:
            raise LookupError("Связь не найдена")

    def delete_project(self, uid, project_id):
        positive_id(project_id, "проекта")
        with closing(self.connect()) as c:
            with c:
                result = c.execute(
                    "DELETE FROM np_projects WHERE id=? AND uid=?",
                    (project_id, uid)).rowcount
                if not result:
                    raise LookupError("Проект не найден")
                c.execute("DELETE FROM np_project_links WHERE project_id=?",
                          (project_id,))

    def budgets(self, uid, month):
        month = valid_month(month)
        with closing(self.connect()) as c:
            limits = {row["category"]: row["limit_cents"] for row in c.execute(
                "SELECT category,limit_cents FROM np_budgets WHERE uid=? AND month=?",
                (uid, month))}
            next_month = (date.fromisoformat(month + "-01").replace(day=28) +
                          timedelta(days=4)).replace(day=1).strftime("%Y-%m")
            end = next_month + "-01"
            rows = c.execute(
                "SELECT category,COALESCE(SUM(amount),0) AS spent FROM expenses "
                "WHERE user_id=? AND day>=? AND day<? GROUP BY category",
                (uid, month + "-01", end),
            ).fetchall() if c.execute(
                "SELECT 1 FROM sqlite_master WHERE name='expenses'"
            ).fetchone() else []
        by_cat = {r["category"]: int((Decimal(str(r["spent"])) * 100).
                    quantize(Decimal("1"))) for r in rows}
        by_cat["all"] = sum(v for k, v in by_cat.items() if k != "all")
        return [{"category": cat, "limit": limits[cat] / 100,
                 "spent": by_cat.get(cat, 0) / 100,
                 "percent": round(100 * by_cat.get(cat, 0) / limits[cat], 1)}
                for cat in CATEGORIES if cat in limits]

    def set_budget(self, uid, month, category, amount):
        valid_month(month)
        if category not in CATEGORIES:
            raise ValueError("Неизвестная категория")
        limit = cents(amount)
        with closing(self.connect()) as c:
            with c:
                c.execute("INSERT INTO np_budgets(uid,month,category,limit_cents) "
                          "VALUES(?,?,?,?) ON CONFLICT(uid,month,category) "
                          "DO UPDATE SET limit_cents=excluded.limit_cents",
                          (uid, month, category, limit))

    def goals(self, uid):
        with closing(self.connect()) as c:
            rows = c.execute(
                "SELECT id,title,target_cents,saved_cents,created_ts "
                "FROM np_financial_goals WHERE uid=? AND active=1 ORDER BY id DESC",
                (uid,)).fetchall()
        return [{"id": r["id"], "title": r["title"],
                 "target": r["target_cents"] / 100,
                 "saved": r["saved_cents"] / 100,
                 "percent": round(100 * r["saved_cents"] / r["target_cents"], 1)}
                for r in rows]

    def add_goal(self, uid, title, target):
        title = clean_title(title)
        amount = cents(target)
        with closing(self.connect()) as c:
            with c:
                cur = c.execute(
                    "INSERT INTO np_financial_goals(uid,title,target_cents,created_ts) "
                    "VALUES(?,?,?,?)", (uid, title, amount, int(time.time())))
            return cur.lastrowid

    def contribute_goal(self, uid, goal_id, amount, request_id):
        positive_id(goal_id, "цели")
        value = cents(amount)
        if not isinstance(request_id, str) or not re.fullmatch(
            r"[a-f0-9]{32}", request_id
        ):
            raise ValueError("Не указан идентификатор операции")
        with closing(self.connect()) as c:
            with c:
                row = c.execute(
                    "SELECT saved_cents FROM np_financial_goals "
                    "WHERE id=? AND uid=? AND active=1",
                    (goal_id, uid)).fetchone()
                if not row:
                    raise LookupError("Финансовая цель не найдена")
                changed = c.execute(
                    "INSERT OR IGNORE INTO np_goal_contributions"
                    "(uid,goal_id,request_id,amount_cents,created_ts) "
                    "VALUES(?,?,?,?,?)",
                    (uid, goal_id, request_id, value, int(time.time()))).rowcount
                if changed:
                    c.execute(
                        "UPDATE np_financial_goals SET saved_cents=saved_cents+? "
                        "WHERE id=? AND uid=?", (value, goal_id, uid))
                saved = c.execute(
                    "SELECT saved_cents FROM np_financial_goals WHERE id=? AND uid=?",
                    (goal_id, uid)).fetchone()[0]
        return {"saved": saved / 100, "existing": not bool(changed)}

    def archive_goal(self, uid, goal_id):
        positive_id(goal_id, "цели")
        with closing(self.connect()) as c:
            with c:
                result = c.execute(
                    "UPDATE np_financial_goals SET active=0 WHERE uid=? AND id=? "
                    "AND active=1", (uid, goal_id)).rowcount
        if not result:
            raise LookupError("Финансовая цель не найдена")

    def rule_list(self, uid):
        with closing(self.connect()) as c:
            rules = [dict(r) for r in c.execute(
                "SELECT r.id,r.kind,r.threshold,r.enabled,COALESCE(a.action,'journal') AS action "
                "FROM np_rules r LEFT JOIN np_rule_actions a ON a.uid=r.uid AND a.rule_id=r.id "
                "WHERE r.uid=? ORDER BY r.id DESC",
                (uid,))]
            events = [dict(r) for r in c.execute(
                "SELECT rule_id,message,created_ts FROM np_rule_events "
                "WHERE uid=? ORDER BY id DESC LIMIT 30", (uid,))]
        return {"rules": rules, "events": events}

    @staticmethod
    def validate_rule(kind, threshold):
        if kind not in ("budget_percent", "high_overdue", "daily_summary", "all_overdue"):
            raise ValueError("Неизвестное правило")
        if type(threshold) is not int or (
            kind == "budget_percent" and not 1 <= threshold <= 200
        ) or (kind in ("high_overdue", "all_overdue") and threshold != 1) or (
            kind == "daily_summary" and not 0 <= threshold < 1440):
            raise ValueError("Неверное условие")

    def add_rule(self, uid, kind, threshold, enabled=True, action="journal"):
        self.validate_rule(kind, threshold)
        self.validate_action(action)
        if type(enabled) is not bool:
            raise ValueError("Неверное состояние правила")
        with closing(self.connect()) as c, c:
            c.execute("BEGIN IMMEDIATE")
            if c.execute("SELECT COUNT(*) FROM np_rules WHERE uid=?", (uid,)).fetchone()[0] >= 50:
                raise ValueError("Можно создать не более 50 правил")
            cur = c.execute(
                "INSERT INTO np_rules(uid,kind,threshold,enabled) VALUES(?,?,?,?)",
                (uid, kind, threshold, int(enabled)))
            c.execute("INSERT INTO np_rule_actions(uid,rule_id,action) VALUES(?,?,?)", (uid, cur.lastrowid, action))
        return cur.lastrowid

    @staticmethod
    def validate_action(action):
        if action not in ("journal", "private_reminder"):
            raise ValueError("Неизвестное действие")

    def edit_rule(self, uid, rule_id, kind, threshold, action=None):
        positive_id(rule_id, "правила")
        self.validate_rule(kind, threshold)
        if action is not None:
            self.validate_action(action)
        with closing(self.connect()) as c, c:
            if not c.execute(
                "UPDATE np_rules SET kind=?,threshold=? WHERE uid=? AND id=?",
                (kind, threshold, uid, rule_id)).rowcount:
                raise LookupError("Правило не найдено")
            if action is not None:
                c.execute("INSERT INTO np_rule_actions(uid,rule_id,action) VALUES(?,?,?) "
                          "ON CONFLICT(uid,rule_id) DO UPDATE SET action=excluded.action", (uid, rule_id, action))

    def set_rule_enabled(self, uid, rule_id, enabled):
        positive_id(rule_id, "правила")
        if type(enabled) is not bool:
            raise ValueError("Укажи включено или выключено")
        with closing(self.connect()) as c:
            with c:
                n = c.execute(
                    "UPDATE np_rules SET enabled=? WHERE uid=? AND id=?",
                    (int(enabled), uid, rule_id)).rowcount
        if not n:
            raise LookupError("Правило не найдено")

    def delete_rule(self, uid, rule_id):
        positive_id(rule_id, "правила")
        with closing(self.connect()) as c, c:
            if not c.execute("DELETE FROM np_rules WHERE uid=? AND id=?",
                             (uid, rule_id)).rowcount:
                raise LookupError("Правило не найдено")
            c.execute("DELETE FROM np_rule_events WHERE uid=? AND rule_id=?",
                      (uid, rule_id))
            c.execute("DELETE FROM np_rule_actions WHERE uid=? AND rule_id=?", (uid, rule_id))
            c.execute("DELETE FROM np_rule_reminders WHERE uid=? AND rule_id=?", (uid, rule_id))

    def scheduled_users(self):
        with closing(self.connect()) as c:
            return [r[0] for r in c.execute(
                "SELECT DISTINCT uid FROM np_rules WHERE enabled=1 ORDER BY uid")]

    @staticmethod
    def rule_candidates(kind, threshold, today, minute, budgets, tasks):
        candidates = []
        if kind == "budget_percent":
            for budget in budgets:
                if budget["percent"] >= threshold:
                    candidates.append((today[:7] + ":" + budget["category"],
                        "Расходы «%s»: %.0f%% лимита за %s" %
                        (budget["category"], budget["percent"], today[:7])))
        elif kind == "daily_summary" and minute >= threshold:
            count = sum(not task.get("done") for task in tasks)
            candidates.append((today, f"Сводка на день: незавершённых задач — {count}"))
        elif kind in ("high_overdue", "all_overdue"):
            for task in tasks:
                due, tid = task.get("deadline_at"), task.get("id")
                if task.get("done") or (kind == "high_overdue" and task.get("priority") != "high"):
                    continue
                if type(tid) is not int or tid <= 0:
                    continue
                if type(due) is int and 946684800 <= due <= 4102444800 and datetime.fromtimestamp(due, MSK).date().isoformat() < today:
                    candidates.append((today + ":" + str(tid),
                        ("Просрочена важная задача №%s" if kind == "high_overdue" else "Просрочена задача №%s") % tid))
        return candidates

    def preview_rule(self, uid, kind, threshold, now=None):
        self.validate_rule(kind, threshold)
        now = (now or datetime.now(MSK)).astimezone(MSK)
        today = now.date().isoformat()
        budgets = self.budgets(uid, today[:7]) if kind == "budget_percent" else []
        tasks = self.env["_record_features"].collection(uid, "todo") if kind != "budget_percent" else []
        matches = self.rule_candidates(kind, threshold, today, now.hour * 60 + now.minute, budgets, tasks)
        return {"matched": len(matches), "examples": [msg for _, msg in matches[:5]]}

    def evaluate_rules(self, uid, today=None, now=None):
        now = (now or datetime.now(MSK)).astimezone(MSK)
        minute = now.hour * 60 + now.minute
        today = valid_day(today or now.date().isoformat()).isoformat()
        with closing(self.connect()) as c:
            rules = c.execute(
                "SELECT r.id,r.kind,r.threshold,COALESCE(a.action,'journal') AS action "
                "FROM np_rules r LEFT JOIN np_rule_actions a ON a.uid=r.uid AND a.rule_id=r.id "
                "WHERE r.uid=? AND r.enabled=1",
                (uid,)).fetchall()
            if not rules:
                return 0
            budgets = self.budgets(uid, today[:7]) if any(r["kind"] == "budget_percent" for r in rules) else []
            tasks = self.env["_record_features"].collection(uid, "todo") if any(r["kind"] != "budget_percent" for r in rules) else []
            fired = 0
            wake = False
            with c:
                for rule in rules:
                    fresh = []
                    for key, msg in self.rule_candidates(rule["kind"], rule["threshold"], today, minute, budgets, tasks):
                        inserted = c.execute(
                            "INSERT OR IGNORE INTO np_rule_events "
                            "(uid,rule_id,event_key,message,created_ts) "
                            "SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM np_rules WHERE uid=? AND id=? AND enabled=1 AND kind=? AND threshold=? "
                            "AND COALESCE((SELECT action FROM np_rule_actions WHERE uid=? AND rule_id=?),'journal')=?)",
                            (uid, rule["id"], key, msg, int(now.timestamp()), uid, rule["id"], rule["kind"], rule["threshold"], uid, rule["id"], rule["action"])).rowcount
                        if inserted:
                            fresh.append(msg)
                            fired += 1
                    if fresh and rule["action"] == "private_reminder":
                        reserved = c.execute("INSERT OR IGNORE INTO np_rule_reminders(uid,rule_id,day) VALUES(?,?,?)",
                                             (uid, rule["id"], today)).rowcount
                        if reserved:
                            positive_id(uid, "пользователя")
                            text = "Автоматизация MiniApp: " + "; ".join(fresh[:5])
                            if len(fresh) > 5:
                                text += f"; ещё событий: {len(fresh)-5}"
                            ts = int(now.timestamp())
                            c.execute("INSERT INTO reminders(chat_id,user_id,thread_id,text,kind,interval_seconds,"
                                      "weekday_time_hhmm,next_run_utc_ts,enabled,created_at_utc_ts,source) "
                                      "VALUES(?,?,NULL,?,'once',NULL,NULL,?,1,?,'tg')",
                                      (uid, uid, text[:1000], ts + 30, ts))
                            wake = True
            if wake and callable(self.env.get("_wake_bot")):
                self.env["_wake_bot"]()
            return fired

    @staticmethod
    def shared_detail(core, list_id, uid):
        try:
            return core.list_detail(list_id, uid)
        except (core.AccessDenied, PermissionError) as exc:
            raise HTTPException(403, "Нет доступа к общему списку") from exc
        except (core.NotFound, LookupError) as exc:
            raise HTTPException(404, "Общий список не найден") from exc

    def assignments(self, uid, list_id, core):
        positive_id(list_id, "списка")
        detail = self.shared_detail(core, list_id, uid)
        members = [m for m in detail["members"] if m["status"] == "active"]
        active = {m["uid"] for m in members}
        item_ids = {x["id"] for x in detail["items"]}
        with closing(self.connect()) as c:
            rows = [dict(r) for r in c.execute(
                "SELECT item_id,assigned_uid,due_on FROM np_shared_assignments "
                "WHERE list_id=?", (list_id,))]
        assigned = {r["item_id"]: r for r in rows if
                    r["item_id"] in item_ids and r["assigned_uid"] in active}
        return {"id": list_id, "title": detail["title"],
                "members": members, "items": [
                    dict(item, assigned_uid=assigned.get(item["id"], {}).get("assigned_uid"),
                         due_on=assigned.get(item["id"], {}).get("due_on"))
                    for item in detail["items"]]}

    def assign(self, uid, list_id, item_id, assignee, due_on, core):
        positive_id(list_id, "списка")
        positive_id(item_id, "пункта")
        if assignee is not None:
            positive_id(assignee, "исполнителя")
        if due_on not in (None, ""):
            due_on = valid_day(due_on).isoformat()
        else:
            due_on = None
        detail = self.shared_detail(core, list_id, uid)
        if item_id not in {i["id"] for i in detail["items"]}:
            raise LookupError("Пункт не найден")
        active = {m["uid"] for m in detail["members"] if m["status"] == "active"}
        if assignee is not None and assignee not in active:
            raise ValueError("Исполнитель не является участником")
        with closing(self.connect()) as c:
            with c:
                if assignee is None:
                    c.execute("DELETE FROM np_shared_assignments "
                              "WHERE list_id=? AND item_id=?", (list_id, item_id))
                else:
                    c.execute(
                        "INSERT INTO np_shared_assignments"
                        "(list_id,item_id,assigned_uid,due_on,actor_uid,updated_ts)"
                        "VALUES(?,?,?,?,?,?) ON CONFLICT(list_id,item_id) "
                        "DO UPDATE SET assigned_uid=excluded.assigned_uid,"
                        "due_on=excluded.due_on,actor_uid=excluded.actor_uid,"
                        "updated_ts=excluded.updated_ts",
                        (list_id, item_id, assignee, due_on, uid, int(time.time())))

    def claim(self, uid, list_id, item_id, core):
        """Take only a still-open, unassigned item; use the authenticated actor."""
        positive_id(list_id, "списка")
        positive_id(item_id, "пункта")
        # Store and shared_core use the same reminders database.
        with closing(self.connect()) as c, c:
            c.execute("BEGIN IMMEDIATE")
            try:
                core._require(c, list_id, uid)
            except core.AccessDenied as exc:
                raise HTTPException(403, "Нет доступа к общему списку") from exc
            item = c.execute("SELECT done FROM shared_items WHERE list_id=? AND id=?",
                             (list_id, item_id)).fetchone()
            if item is None:
                raise LookupError("Пункт не найден")
            if item["done"]:
                raise Conflict("Пункт уже выполнен")
            old = c.execute("SELECT a.assigned_uid, m.status FROM np_shared_assignments a "
                            "LEFT JOIN shared_members m ON a.list_id=m.list_id AND a.assigned_uid=m.uid "
                            "WHERE a.list_id=? AND a.item_id=?", (list_id, item_id)).fetchone()
            if old and old["status"] == "active":
                if old["assigned_uid"] == uid:
                    return
                raise Conflict("Другой участник уже занимается этим пунктом")
            c.execute("INSERT INTO np_shared_assignments "
                      "(list_id,item_id,assigned_uid,due_on,actor_uid,updated_ts) VALUES(?,?,?,NULL,?,?) "
                      "ON CONFLICT(list_id,item_id) DO UPDATE SET assigned_uid=excluded.assigned_uid,"
                      "due_on=NULL,actor_uid=excluded.actor_uid,updated_ts=excluded.updated_ts",
                      (list_id, item_id, uid, uid, int(time.time())))
            core._bump(c, list_id)

    def plan(self, uid, day):
        """Backward-compatible list of suggested tasks."""
        return self.plan_overview(uid, day)["items"]

    def plan_overview(self, uid, day):
        """Read-only overview of scheduled reminders/events and task suggestions.

        Reminders are existing commitments, not new tasks to book. Only active
        reminders reserve 15 minutes. Calendar events reserve one hour.
        """
        day = valid_day(day)
        iso_day = day.isoformat()
        tasks = self.env["_record_features"].collection(uid, "todo")
        import personal_calendar
        events = personal_calendar.list_month(self.path, uid, day.year, day.month)
        busy = []
        scheduled = []
        for event in events:
            when = str(event.get("datetime") or "")
            if when[:10] != iso_day or len(when) < 16:
                continue
            try:
                hour, minute = map(int, when[11:16].split(":"))
            except ValueError:
                continue
            if not (0 <= hour <= 23 and 0 <= minute <= 59):
                continue
            busy.append((hour * 60 + minute, 60))
            scheduled.append({"kind": "calendar", "time": f"{hour:02d}:{minute:02d}",
                              "text": str(event.get("text") or "Событие")[:180]})
        with closing(self.connect()) as c:
            existing = [r["todo_id"] for r in c.execute(
                "SELECT todo_id FROM np_plan_bookings WHERE uid=? AND day=?",
                (uid, iso_day))]
        reminders = self.env["_record_features"].collection(uid, "reminder")
        for rem in reminders:
            if rem.get("status") == "paused":
                continue
            when = str(rem.get("datetime_local") or "")
            if when[:10] != iso_day or len(when) < 16:
                continue
            try:
                hour, minute = map(int, when[11:16].split(":"))
            except ValueError:
                continue
            if not (0 <= hour <= 23 and 0 <= minute <= 59):
                continue
            busy.append((hour * 60 + minute, 15))
            scheduled.append({"kind": "reminder", "time": f"{hour:02d}:{minute:02d}",
                              "text": str(rem.get("text") or "Напоминание")[:180]})
        scheduled.sort(key=lambda item: (item["time"], item["kind"], item["text"]))
        return {
            "items": day_plan(tasks, busy, iso_day, already=existing),
            "scheduled": scheduled,
            "reminder_count": sum(item["kind"] == "reminder" for item in scheduled),
            "calendar_count": sum(item["kind"] == "calendar" for item in scheduled),
        }

    def book(self, uid, day, todo_id, start_time):
        day = valid_day(day).isoformat()
        positive_id(todo_id, "задачи")
        if not isinstance(start_time, str) or len(start_time) != 5:
            raise ValueError("Неверное время")
        try:
            hh, mm = map(int, start_time.split(":"))
        except ValueError:
            raise ValueError("Неверное время") from None
        if not 9 <= hh <= 19 or not 0 <= mm < 60 or hh * 60 + mm + 30 > 1200:
            raise ValueError("Время должно быть между 09:00 и 19:30")
        task, identity = self.record(uid, "todo", todo_id)
        if task.get("done"):
            raise Conflict("Задача уже выполнена")
        begin_minutes = hh * 60 + mm
        for reminder in self.env["_record_features"].collection(uid, "reminder"):
            if reminder.get("status") == "paused":
                continue
            when = str(reminder.get("datetime_local") or "")
            if when[:10] != day or len(when) < 16:
                continue
            try:
                rh, rm = map(int, when[11:16].split(":"))
            except ValueError:
                continue
            rem_start = rh * 60 + rm
            if begin_minutes < rem_start + 15 and begin_minutes + 30 > rem_start:
                raise Conflict("Время занято напоминанием")
        # Initialize the metadata tables before writing a calendar booking.
        with closing(self.connect()) as initialized:
            initialized.execute("SELECT 1 FROM np_plan_bookings LIMIT 1")
        import personal_calendar
        c = personal_calendar._connect(self.path)
        try:
            start = day + "T" + start_time
            stop = (datetime.strptime(start, "%Y-%m-%dT%H:%M") +
                    timedelta(minutes=30)).strftime("%Y-%m-%dT%H:%M")
            with c:
                previous = c.execute(
                    "SELECT event_id FROM np_plan_bookings "
                    "WHERE uid=? AND todo_id=? AND day=?",
                    (uid, todo_id, day)).fetchone()
                if previous:
                    same_event = c.execute(
                        "SELECT 1 FROM np_personal_calendar_events "
                        "WHERE id=? AND user_id=?",
                        (previous["event_id"], uid)).fetchone()
                    if same_event:
                        return {"event_id": previous["event_id"], "existing": True}
                    c.execute(
                        "DELETE FROM np_plan_bookings "
                        "WHERE uid=? AND todo_id=? AND day=?",
                        (uid, todo_id, day))
                collisions = c.execute(
                    "SELECT 1 FROM np_personal_calendar_events "
                    "WHERE user_id=? AND datetime_local < ? AND "
                    "datetime(datetime_local, '+60 minutes') > datetime(?) LIMIT 1",
                    (uid, stop, start)).fetchone()
                if collisions:
                    raise Conflict("Время занято событием календаря")
                cur = c.execute(
                    "INSERT INTO np_personal_calendar_events"
                    "(user_id,text,datetime_local,created_at) VALUES(?,?,?,?)",
                    (uid, "📌 " + clean_title(str(task.get("text") or "Задача")[:275], 275),
                     start, int(time.time())))
                c.execute(
                    "INSERT INTO np_plan_bookings(uid,todo_id,day,record_identity,event_id) "
                    "VALUES(?,?,?,?,?)", (uid, todo_id, day, identity, cur.lastrowid))
                return {"event_id": cur.lastrowid, "existing": False}
        finally:
            c.close()


def register(app, env):
    store = Store(env["DB_PATH"], env)

    @app.get("/miniapp/workout.js")
    async def workout_script(request: Request):
        from pathlib import Path
        path = Path(__file__).resolve().parent / "miniapp_modules" / "workout.js"
        return env["_app_html_response"](
            request, str(path), media_type="application/javascript; charset=utf-8",
            cache="no-cache",
        )

    def uid(request):
        value = getattr(request.state, "uid", None)
        if type(value) is not int or value <= 0 or not env["_gate_uid_ok"](value):
            raise HTTPException(403, "Нет подтверждённого пользователя")
        return value

    import asyncio
    import logging
    worker = None

    def tick():
        for user in store.scheduled_users():
            try:
                if env["_gate_uid_ok"](user):
                    store.evaluate_rules(user)
            except Exception:
                logging.getLogger(__name__).warning("Automation check failed")

    @app.on_event("startup")
    async def start_automation():
        nonlocal worker
        async def loop():
            while True:
                await asyncio.sleep(60)
                try:
                    await asyncio.to_thread(tick)
                except Exception:
                    logging.getLogger(__name__).warning("Automation scheduler failed")
        if worker is None or worker.done():
            worker = asyncio.create_task(loop())

    @app.on_event("shutdown")
    async def stop_automation():
        nonlocal worker
        if worker is not None:
            worker.cancel()
            await asyncio.gather(worker, return_exceptions=True)
            worker = None

    def fail(exc):
        status = (403 if isinstance(exc, PermissionError) else
                  404 if isinstance(exc, LookupError) else
                  409 if isinstance(exc, Conflict) else 422)
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=status,
                            headers={"Cache-Control": "no-store"})

    @app.get("/api/productivity/projects")
    async def projects(request: Request):
        user = uid(request)
        return JSONResponse({"ok": True, "items": store.projects(user)},
                            headers={"Cache-Control": "no-store"})

    @app.post("/api/productivity/projects")
    async def project_create(request: Request, body: dict):
        user = uid(request)
        try:
            return {"ok": True, "id": store.add_project(user, body.get("title"))}
        except ValueError as exc:
            return fail(exc)

    @app.post("/api/productivity/projects/{project_id}/links")
    async def project_link(project_id: int, request: Request, body: dict):
        user = uid(request)
        try:
            return {"ok": True, **store.link_project(
                user, project_id, body.get("type"), body.get("id"))}
        except (ValueError, LookupError, HTTPException) as exc:
            if isinstance(exc, HTTPException):
                raise
            return fail(exc)

    @app.delete("/api/productivity/projects/{project_id}/links/{kind}/{record_id}")
    async def project_unlink(project_id: int, kind: str, record_id: int, request: Request):
        user = uid(request)
        try:
            store.unlink_project(user, project_id, kind, record_id)
            return {"ok": True}
        except (ValueError, LookupError) as exc:
            return fail(exc)

    @app.delete("/api/productivity/projects/{project_id}")
    async def project_delete(project_id: int, request: Request):
        user = uid(request)
        try:
            store.delete_project(user, project_id)
            return {"ok": True}
        except (ValueError, LookupError) as exc:
            return fail(exc)

    @app.get("/api/productivity/budgets")
    async def budgets(request: Request, month: str):
        user = uid(request)
        try:
            return {"ok": True, "items": store.budgets(user, month),
                    "categories": list(CATEGORIES)}
        except ValueError as exc:
            return fail(exc)

    @app.put("/api/productivity/budgets")
    async def budget_update(request: Request, body: dict):
        user = uid(request)
        try:
            store.set_budget(user, body.get("month"), body.get("category"),
                             body.get("limit"))
            return {"ok": True}
        except ValueError as exc:
            return fail(exc)

    @app.get("/api/productivity/goals")
    async def goals(request: Request):
        return JSONResponse({"ok": True, "items": store.goals(uid(request))},
                            headers={"Cache-Control": "no-store"})

    @app.post("/api/productivity/goals")
    async def goal_create(request: Request, body: dict):
        user = uid(request)
        try:
            return {"ok": True, "id": store.add_goal(
                user, body.get("title"), body.get("target"))}
        except ValueError as exc:
            return fail(exc)

    @app.post("/api/productivity/goals/{goal_id}/contributions")
    async def goal_contribute(goal_id: int, request: Request, body: dict):
        user = uid(request)
        try:
            return {"ok": True, **store.contribute_goal(
                user, goal_id, body.get("amount"), body.get("request_id"))}
        except (ValueError, LookupError) as exc:
            return fail(exc)

    @app.delete("/api/productivity/goals/{goal_id}")
    async def goal_archive(goal_id: int, request: Request):
        user = uid(request)
        try:
            store.archive_goal(user, goal_id)
            return {"ok": True}
        except (ValueError, LookupError) as exc:
            return fail(exc)

    @app.get("/api/productivity/rules")
    async def rules(request: Request):
        return JSONResponse({"ok": True, **store.rule_list(uid(request))}, headers={"Cache-Control": "no-store"})

    @app.post("/api/productivity/rules")
    async def rule_create(request: Request, body: dict):
        user = uid(request)
        try:
            rule_id = store.add_rule(user, body.get("kind"), body.get("threshold"), body.get("enabled", True), body.get("action", "journal"))
            return {"ok": True, "id": rule_id}
        except ValueError as exc:
            return fail(exc)

    @app.post("/api/productivity/rules/preview")
    async def rule_preview(request: Request, body: dict):
        user = uid(request)
        try:
            return JSONResponse({"ok": True, **store.preview_rule(user, body.get("kind"), body.get("threshold"))},
                                headers={"Cache-Control": "no-store"})
        except ValueError as exc:
            return fail(exc)

    @app.put("/api/productivity/rules/{rule_id}")
    async def rule_edit(rule_id: int, request: Request, body: dict):
        try:
            store.edit_rule(uid(request), rule_id, body.get("kind"), body.get("threshold"), body.get("action"))
            return {"ok": True}
        except (ValueError, LookupError) as exc:
            return fail(exc)

    @app.patch("/api/productivity/rules/{rule_id}")
    async def rule_toggle(rule_id: int, request: Request, body: dict):
        user = uid(request)
        try:
            store.set_rule_enabled(user, rule_id, body.get("enabled"))
            return {"ok": True}
        except (ValueError, LookupError) as exc:
            return fail(exc)

    @app.delete("/api/productivity/rules/{rule_id}")
    async def rule_delete(rule_id: int, request: Request):
        try:
            store.delete_rule(uid(request), rule_id)
            return {"ok": True}
        except (ValueError, LookupError) as exc:
            return fail(exc)

    @app.post("/api/productivity/rules/check")
    async def rule_check(request: Request):
        user = uid(request)
        return {"ok": True, "new_events": store.evaluate_rules(user)}

    @app.get("/api/productivity/assignments")
    async def assignments(request: Request, list_id: int):
        user = uid(request)
        return {"ok": True, **store.assignments(user, list_id, env["_shared"]())}

    @app.put("/api/productivity/assignments")
    async def assignment_update(request: Request, body: dict):
        user = uid(request)
        try:
            store.assign(user, body.get("list_id"), body.get("item_id"),
                         body.get("assigned_uid"), body.get("due_on"), env["_shared"]())
            return {"ok": True}
        except (ValueError, LookupError) as exc:
            return fail(exc)

    @app.post("/api/productivity/assignments/claim")
    async def assignment_claim(request: Request, body: dict):
        user = uid(request)
        try:
            await asyncio.to_thread(store.claim, user, body.get("list_id"), body.get("item_id"), env["_shared"]())
            return {"ok": True}
        except (ValueError, LookupError, Conflict) as exc:
            return fail(exc)

    @app.get("/api/productivity/plan")
    async def plan(request: Request, day: str):
        user = uid(request)
        try:
            return {"ok": True, **store.plan_overview(user, day)}
        except ValueError as exc:
            return fail(exc)

    @app.post("/api/productivity/plan/book")
    async def plan_book(request: Request, body: dict):
        user = uid(request)
        try:
            return {"ok": True, **store.book(user, body.get("day"),
                                           body.get("todo_id"), body.get("time"))}
        except (ValueError, Conflict, LookupError) as exc:
            return fail(exc)
