"""Five MiniApp productivity services against temporary SQLite and fake identities."""
import sqlite3
from datetime import datetime, timezone

import pytest
from fastapi import HTTPException

from miniapp_productivity import Store, Conflict, day_plan, cents, valid_day


class Records:
    def __init__(self):
        self.tasks = [
            {"id": 4, "text": "Отчет", "priority": "high", "done": False,
             "deadline_at": 1794945600},
            {"id": 5, "text": "Выполненная", "priority": "high", "done": True,
             "deadline_at": 1794945600},
            {"id": 6, "text": "Вторая задача", "priority": "high", "done": False,
             "deadline_at": 1794945600},
        ]

    def collection(self, uid, kind):
        assert uid in (10, 20)
        if kind == "todo":
            return self.tasks if uid == 10 else []
        if kind == "reminder":
            return []
        if kind == "note":
            return []
        raise AssertionError(kind)

    def get(self, uid, kind, rid):
        rows = [r for r in self.collection(uid, kind) if r["id"] == rid]
        if len(rows) != 1:
            raise HTTPException(404, "not found")
        return rows[0]

    def identity(self, uid, kind, rid):
        self.get(uid, kind, rid)
        return f"{uid}:{kind}:{rid}:stable"


class SharedCore:
    AccessDenied = PermissionError
    NotFound = LookupError

    def list_detail(self, lid, uid):
        if lid != 99 or uid not in (10, 20):
            raise PermissionError("not member")
        return {
            "title": "Совместный",
            "items": [{"id": 301, "text": "<script>bad</script>", "done": False}],
            "members": [
                {"uid": 10, "name": "Первый", "status": "active"},
                {"uid": 20, "name": "Второй", "status": "active"},
                {"uid": 30, "name": "Исключён", "status": "removed"},
            ],
        }


@pytest.fixture
def store(tmp_path):
    path = tmp_path / "reminders.db"
    return Store(path, {"_record_features": Records()})


def test_project_links_reuse_real_record_and_enforce_owner(store):
    pid = store.add_project(10, "  Разработка  NPCore ")
    assert store.link_project(10, pid, "todo", 4)["text"] == "Отчет"
    result = store.projects(10)
    assert result[0]["total"] == 1
    assert result[0]["records"][0]["id"] == 4
    assert store.projects(20) == []
    with pytest.raises(HTTPException):
        store.link_project(20, pid, "todo", 4)
    with pytest.raises(LookupError):
        store.link_project(10, 9999, "todo", 4)


def test_money_validation_and_real_expense_aggregation(store):
    assert cents("1200.50") == 120050
    for bad in ("NaN", "0", "-5", "0.001", "1e100"):
        with pytest.raises(ValueError):
            cents(bad)
    with store.connect() as c:
        c.execute("CREATE TABLE expenses("
                  "id INTEGER PRIMARY KEY,user_id INTEGER,amount REAL,"
                  "category TEXT,day TEXT)")
        c.executemany("INSERT INTO expenses(user_id,amount,category,day) VALUES(?,?,?,?)", [
            (10, 250.50, "food", "2026-11-18"),
            (10, 30.25, "transport", "2026-11-18"),
            (20, 900000, "food", "2026-11-18"),
        ])
    store.set_budget(10, "2026-11", "all", "300")
    store.set_budget(10, "2026-11", "food", "200")
    data = {r["category"]: r for r in store.budgets(10, "2026-11")}
    assert data["all"]["spent"] == 280.75
    assert data["food"]["spent"] == 250.50
    assert store.budgets(20, "2026-11") == []


def test_automation_rules_idempotent_and_scoped(store):
    with store.connect() as c:
        c.execute("CREATE TABLE expenses(user_id INTEGER,amount REAL,"
                  "category TEXT,day TEXT)")
        c.execute("INSERT INTO expenses VALUES(?,?,?,?)",
                  (10, 85, "food", "2026-11-18"))
    store.set_budget(10, "2026-11", "food", "100")
    rid = store.add_rule(10, "budget_percent", 80)
    assert store.evaluate_rules(10, "2026-11-18") == 1
    assert store.evaluate_rules(10, "2026-11-18") == 0
    assert len(store.rule_list(10)["events"]) == 1
    assert store.rule_list(20)["events"] == []
    store.set_rule_enabled(10, rid, False)
    assert store.evaluate_rules(10, "2026-11-18") == 0
    with pytest.raises(LookupError):
        store.set_rule_enabled(20, rid, True)


def test_shared_assignment_rejects_nonmembers_and_stale_assignees(store):
    core = SharedCore()
    store.assign(10, 99, 301, 20, "2026-11-20", core)
    assert store.assignments(10, 99, core)["items"][0]["assigned_uid"] == 20
    with pytest.raises(ValueError):
        store.assign(10, 99, 301, 30, None, core)
    with pytest.raises(HTTPException) as denied:
        store.assign(40, 99, 301, 10, None, core)
    assert denied.value.status_code == 403
    store.assign(20, 99, 301, None, None, core)
    assert store.assignments(10, 99, core)["items"][0]["assigned_uid"] is None


def test_day_planner_avoids_busy_calendar_windows():
    date = "2026-11-18"
    tasks = [{"id": 1, "text": "Отчет", "priority": "high", "done": False},
             {"id": 2, "text": "Выполнено", "priority": "high", "done": True}]
    now = datetime(2026, 11, 18, 5, 0, tzinfo=timezone.utc)
    out = day_plan(tasks, [(9*60,60), (10*60,30)], date, now=now)
    assert [x["todo_id"] for x in out] == [1]
    assert out[0]["time"] == "10:30"


def test_day_plan_overview_shows_existing_reminders_and_calendar_without_writing(tmp_path):
    import personal_calendar

    class DayRecords(Records):
        def collection(self, uid, kind):
            if kind == "reminder":
                if uid == 20:
                    return [{"id": 99, "text": "Чужое напоминание",
                             "datetime_local": "2026-11-23T12:00", "status": "active"}]
                return [
                    {"id": 1, "text": "Встреча", "datetime_local": "2026-11-23T10:00",
                     "status": "active"},
                    {"id": 2, "text": "<script>не исполнять</script>",
                     "datetime_local": "2026-11-23T14:30", "status": "active"},
                    {"id": 3, "text": "На паузе",
                     "datetime_local": "2026-11-23T15:00", "status": "paused"},
                    {"id": 4, "text": "На другой день",
                     "datetime_local": "2026-11-24T09:00", "status": "active"},
                ]
            return super().collection(uid, kind)

    path = tmp_path / "reminders.db"
    personal_calendar.create(path, 10, "Моя запись", "2026-11-23T16:00")
    personal_calendar.create(path, 20, "Чужое событие", "2026-11-23T17:00")
    store = Store(path, {"_record_features": DayRecords()})
    result = store.plan_overview(10, "2026-11-23")
    assert result["reminder_count"] == 2
    assert result["calendar_count"] == 1
    assert [(item["kind"], item["time"]) for item in result["scheduled"]] == [
        ("reminder", "10:00"), ("reminder", "14:30"), ("calendar", "16:00")]
    assert all("Чужое" not in item["text"] and "паузе" not in item["text"]
               for item in result["scheduled"])
    assert store.plan(10, "2026-11-23") == result["items"]
    with sqlite3.connect(path) as connection:
        assert connection.execute(
            "SELECT COUNT(*) FROM np_personal_calendar_events").fetchone()[0] == 2
    other = store.plan_overview(20, "2026-11-23")
    assert other["reminder_count"] == 1 and other["calendar_count"] == 1
    assert "Моя запись" not in str(other["scheduled"])
    # A paused reminder at 15:00 must not block booking an actual task.
    booked = store.book(10, "2026-11-23", 4, "15:00")
    assert booked["existing"] is False


def test_booking_is_idempotent_and_owner_scoped(store):
    first = store.book(10, "2026-11-19", 4, "09:30")
    assert first["existing"] is False
    second = store.book(10, "2026-11-19", 4, "09:30")
    assert second["existing"] is True
    assert second["event_id"] == first["event_id"]
    with sqlite3.connect(store.path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM np_personal_calendar_events").fetchone()[0] == 1
    with pytest.raises(HTTPException):
        store.book(20, "2026-11-19", 4, "11:00")
    with pytest.raises(Conflict):
        store.book(10, "2026-11-19", 6, "09:45")


def test_validators_reject_bad_dates_and_cross_user_limit(store):
    for bad in ("2026-02-30", "209", "2026-13-02"):
        with pytest.raises(ValueError):
            valid_day(bad)
    with pytest.raises(ValueError):
        store.set_budget(10, "2026-11", "fake", 10)
    with pytest.raises(ValueError):
        store.add_rule(10, "unknown", 100)


def test_goals_contributions_are_idempotent_and_owner_scoped(store):
    goal_id = store.add_goal(10, "Новый ноутбук", "100000")
    token = "a" * 32
    added = store.contribute_goal(10, goal_id, "500.50", token)
    assert added == {"saved": 500.50, "existing": False}
    repeated = store.contribute_goal(10, goal_id, "500.50", token)
    assert repeated == {"saved": 500.50, "existing": True}
    assert store.goals(10)[0]["target"] == 100000.0
    assert store.goals(20) == []
    with pytest.raises(LookupError):
        store.contribute_goal(20, goal_id, "20", "b" * 32)
    with pytest.raises(ValueError):
        store.contribute_goal(10, goal_id, "20", "not-uuid")
    store.archive_goal(10, goal_id)
    assert store.goals(10) == []


def test_project_unlink_and_delete_preserve_original_task(store):
    project_id = store.add_project(10, "Рабочие задачи")
    store.link_project(10, project_id, "todo", 4)
    with pytest.raises(LookupError):
        store.delete_project(20, project_id)
    store.unlink_project(10, project_id, "todo", 4)
    assert store.projects(10)[0]["records"] == []
    store.delete_project(10, project_id)
    assert store.projects(10) == []
    assert store.env["_record_features"].get(10, "todo", 4)["text"] == "Отчет"


def test_http_gate_does_not_use_owner_fallback(store):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from miniapp_productivity import register

    app = FastAPI()
    register(app, {"DB_PATH": store.path, "_record_features": store.env["_record_features"],
                   "_shared": SharedCore, "_gate_uid_ok": lambda uid: uid in (10, 20)})
    with TestClient(app) as client:
        for route in ("/api/productivity/projects", "/api/productivity/rules",
                      "/api/productivity/goals", "/api/productivity/plan?day=2026-11-18"):
            r = client.get(route)
            assert r.status_code == 403


def test_http_scoped_api_does_not_leak_another_users_projects(store):
    from fastapi import FastAPI, Request
    from fastapi.testclient import TestClient
    from miniapp_productivity import register

    pid = store.add_project(10, "Private project 10")
    app = FastAPI()

    @app.middleware("http")
    async def signed_user(request: Request, call_next):
        request.state.uid = 20
        return await call_next(request)

    register(app, {"DB_PATH": store.path, "_record_features": store.env["_record_features"],
                   "_shared": SharedCore, "_gate_uid_ok": lambda uid: uid in (10, 20)})
    with TestClient(app) as client:
        r = client.get("/api/productivity/projects")
        assert r.status_code == 200
        assert r.json() == {"ok": True, "items": []}
        assert "Private project 10" not in r.text
        assert r.headers["cache-control"] == "no-store"
        denied = client.post(f"/api/productivity/projects/{pid}/links",
                             json={"type": "todo", "id": 4})
        assert denied.status_code in (404, 422)


def test_rule_deletion_and_scheduler_users_are_scoped(store):
    first = store.add_rule(10, "high_overdue", 1)
    second = store.add_rule(20, "high_overdue", 1)
    assert store.scheduled_users() == [10, 20]
    with pytest.raises(LookupError):
        store.delete_rule(20, first)
    store.set_rule_enabled(20, second, False)
    assert store.scheduled_users() == [10]
    store.delete_rule(10, first)
    assert store.scheduled_users() == []
    assert store.rule_list(10)["rules"] == []
    assert len(store.rule_list(20)["rules"]) == 1


def test_daily_summary_schedule_disabled_and_dedup(store):
    from miniapp_productivity import MSK
    rid = store.add_rule(10, "daily_summary", 480, False)
    now = datetime(2026, 11, 18, 8, 0, tzinfo=MSK)
    assert store.evaluate_rules(10, now=now) == 0
    store.set_rule_enabled(10, rid, True)
    assert store.evaluate_rules(10, now=now.replace(hour=7)) == 0
    assert store.evaluate_rules(10, now=now) == 1
    assert store.evaluate_rules(10, now=now) == 0
    assert store.evaluate_rules(20, now=now) == 0
    assert "2" in store.rule_list(10)["events"][0]["message"]
    assert store.evaluate_rules(10, now=now.replace(day=19)) == 1


def test_daily_summary_validation(store):
    for value in (-1, 1440, True, "480"):
        with pytest.raises(ValueError):
            store.add_rule(10, "daily_summary", value)
    with pytest.raises(ValueError):
        store.add_rule(10, "daily_summary", 480, "false")


def test_rule_edit_preview_and_history(store):
    from miniapp_productivity import MSK
    now = datetime(2026, 11, 20, 10, 0, tzinfo=MSK)
    rid = store.add_rule(10, "daily_summary", 480, False)
    assert store.preview_rule(10, "daily_summary", 480, now)["matched"] == 1
    assert store.rule_list(10)["events"] == []
    assert store.preview_rule(20, "all_overdue", 1, now)["matched"] == 0
    with pytest.raises(LookupError):
        store.edit_rule(20, rid, "daily_summary", 600)
    store.edit_rule(10, rid, "daily_summary", 600)
    assert store.rule_list(10)["rules"][0]["enabled"] == 0
    store.set_rule_enabled(10, rid, True)
    assert store.evaluate_rules(10, now=now) == 1
    store.edit_rule(10, rid, "daily_summary", 540)
    assert store.evaluate_rules(10, now=now) == 0
    assert len(store.rule_list(10)["events"]) == 1


def test_custom_budget_threshold_and_cap(store):
    for threshold in (0, 201, True):
        with pytest.raises(ValueError):
            store.add_rule(10, "budget_percent", threshold)
    for _ in range(50):
        store.add_rule(10, "budget_percent", 95, False)
    with pytest.raises(ValueError):
        store.add_rule(10, "budget_percent", 95)
    assert len(store.rule_list(10)["rules"]) == 50
    assert store.add_rule(20, "budget_percent", 95) > 0


def test_private_reminder_is_transactional_and_never_routed_to_owner_group(store):
    from miniapp_productivity import MSK
    now = datetime(2026, 11, 20, 10, 0, tzinfo=MSK)
    with store.connect() as c:
        c.execute("CREATE TABLE reminders(id INTEGER PRIMARY KEY,chat_id INTEGER,user_id INTEGER,"
                  "thread_id INTEGER,text TEXT,kind TEXT,interval_seconds INTEGER,weekday_time_hhmm TEXT,"
                  "next_run_utc_ts INTEGER,enabled INTEGER,created_at_utc_ts INTEGER,source TEXT)")
    wakes = []
    store.env["_wake_bot"] = lambda: wakes.append(True)
    rid = store.add_rule(10, "all_overdue", 1, False, "private_reminder")
    assert store.preview_rule(10, "all_overdue", 1, now)["matched"] == 2
    assert store.evaluate_rules(10, now=now) == 0
    store.set_rule_enabled(10, rid, True)
    assert store.evaluate_rules(10, now=now) == 2
    assert store.evaluate_rules(10, now=now) == 0
    assert store.evaluate_rules(20, now=now) == 0
    with store.connect() as c:
        rows = c.execute("SELECT chat_id,user_id,thread_id,kind FROM reminders").fetchall()
        assert [tuple(row) for row in rows] == [(10, 10, None, "once")]
    assert wakes == [True]
    assert store.rule_list(10)["rules"][0]["action"] == "private_reminder"
    with pytest.raises(ValueError):
        store.add_rule(10, "all_overdue", 1, True, "other_user")


def test_private_reminder_failure_does_not_consume_event(store):
    from miniapp_productivity import MSK
    now = datetime(2026, 11, 20, 10, 0, tzinfo=MSK)
    store.add_rule(10, "daily_summary", 480, True, "private_reminder")
    with pytest.raises(sqlite3.OperationalError):
        store.evaluate_rules(10, now=now)
    assert store.rule_list(10)["events"] == []


def test_dayplans_task_metadata_validation_and_history():
    import pytest
    import task_fields
    import record_history
    plain = task_fields.normalize({"text": "ordinary"})
    assert "plan_day" not in plain and "plan_time" not in plain
    plan = task_fields.normalize({"plan_day": "2026-12-15", "plan_time": "09:30",
                                  "deadline_at": "2026-12-15T09:00"})
    assert plan["plan_day"] == "2026-12-15"
    assert plan["plan_time"] == "09:30"
    assert plan["deadline_at"] == int(task_fields.datetime(2026, 12, 15, 9,
                                     tzinfo=task_fields.MSK).timestamp())
    assert task_fields.normalize({"plan_day": "2026-12-15", "plan_time": ""})["plan_time"] is None
    assert "plan_day" not in task_fields.normalize({"text": "changed"}, partial=True)
    for payload in ({"plan_day": "2026-02-30"}, {"plan_day": "2026-12-15", "plan_time": "24:00"},
                    {"plan_time": "10:00"}, {"plan_day": 42}):
        with pytest.raises(ValueError):
            task_fields.normalize(payload)
    state = record_history.state(dict(plan, text="Plan"), "todo", "Plans")
    assert state["plan_day"] == plan["plan_day"] and state["plan_time"] == plan["plan_time"]


def test_dayplans_navigation_and_reminder_lifecycle_wiring():
    from pathlib import Path
    root = Path(__file__).parent
    html = (root / "miniapp.html").read_text()
    server = (root / "dashboard.py").read_text()
    queue = (root / "workspace_api.py").read_text()
    script = (root / "miniapp_productivity.js").read_text()
    assert 'data-tab="dayplans"' in html and 'id="dayplans-list"' in html
    assert "window.loadDayPlans?.()" in html
    assert '_HIDEABLE_TABS = frozenset(("dayplans",' in server
    assert 'await asyncio.to_thread(env[\'_todo_sync_reminder\'], uid, saved)' in queue
    assert '"/api/todo_done/{todo_id}"' in server
    assert "deadline_at:deadline" in script and "expected_plan" in script


def test_claim_shared_item_is_atomic_and_uses_authenticated_actor(tmp_path, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from fastapi import FastAPI, Request
    from fastapi.testclient import TestClient
    from miniapp_productivity import register
    from qa_bot_snapshot import shared_core as core
    monkeypatch.setattr(core, "DB_PATH", tmp_path / "shared.db")
    monkeypatch.setattr(core, "USERS_PATH", tmp_path / "users.json")
    core.USERS_PATH.write_text('{"10":{"name":"Первый"},"20":{"name":"Второй"},"30":{"name":"Чужой"}}')
    core.init_db()
    lid = core.create_list(10, "Покупки")
    core.invite(lid, 10, 20)
    core.respond_invite(lid, 20, True)
    iid = core.add_items(lid, 10, ["Хлеб"])[0]
    st = Store(core.DB_PATH, {})
    st.connect().close()
    before = core.list_rev(lid, 10)
    def take(user):
        try:
            st.claim(user, lid, iid, core)
            return user
        except Conflict:
            return None
    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(take, [10, 20]))
    winner, = [u for u in outcomes if u]
    assert outcomes.count(None) == 1
    assert core.list_rev(lid, 10) == before + 1
    assert st.assignments(10, lid, core)["items"][0]["assigned_uid"] == winner
    st.claim(winner, lid, iid, core)
    assert core.list_rev(lid, 10) == before + 1

    app = FastAPI()
    @app.middleware("http")
    async def signed(request: Request, call_next):
        request.state.uid = int(request.headers.get("X-Test-Uid", "0"))
        return await call_next(request)
    register(app, {"DB_PATH": str(core.DB_PATH), "_shared": lambda: core,
                   "_gate_uid_ok": lambda uid: uid in (10, 20, 30)})
    with TestClient(app) as client:
        route = "/api/productivity/assignments/claim"
        body = {"list_id": lid, "item_id": iid, "assigned_uid": 30}
        loser = 20 if winner == 10 else 10
        assert client.post(route, json=body, headers={"X-Test-Uid": str(loser)}).status_code == 409
        assert client.post(route, json=body, headers={"X-Test-Uid": "30"}).status_code == 403
        assert client.post(route, json=body).status_code == 403
        core.set_done(iid, 10, True)
        assert client.post(route, json=body, headers={"X-Test-Uid": str(winner)}).status_code == 409
        new = core.add_items(lid, 10, ["Сыр"])[0]
        assert client.post(route, json=dict(body, item_id=new), headers={"X-Test-Uid": "10"}).json()["ok"]
        assignees = {x["id"]: x["assigned_uid"] for x in st.assignments(10, lid, core)["items"]}
        assert assignees[new] == 10
        assert client.post(route, json=dict(body, item_id=99999), headers={"X-Test-Uid": "10"}).status_code == 404
