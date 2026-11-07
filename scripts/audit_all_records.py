import ast
import json
import os
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODULES = (
    "dashboard.py",
    "colleagues.py",
    "shared_templates.py",
    "shared_images.py",
    "receipt_expenses.py",
    "workspace_api.py",
    "record_management.py",
    "android_widget.py",
)
TEST_FILES = (
    "test_routes.py",
    "test_quick_notes.py",
    "test_record_management.py",
    "test_record_features.py",
    "test_shop.py",
    "test_shop_edit.py",
    "test_subs_api.py",
    "test_money.py",
    "test_birthdays.py",
    "test_countdown_totp.py",
    "test_colleagues.py",
    "test_colleague_duplicates.py",
    "test_colleague_drafts.py",
    "test_colleague_import.py",
    "test_colleague_reconcile.py",
    "test_shared_api.py",
    "test_shared_groups.py",
    "test_shared_quantity.py",
    "test_shared_reminders_api.py",
    "test_shared_templates.py",
    "test_shared_images.py",
    "test_watch_api.py",
    "test_words_api.py",
    "test_workspace_api.py",
    "test_checklist_isolation.py",
    "test_receipt_expenses.py",
    "test_recur_edit.py",
    "test_reminder_pause_until_api.py",
    "test_quick_draft.py",
    "test_update_drafts.py",
    "test_personal_preferences.py",
    "test_isolation_audit.py",
    "test_storage_safety.py",
    "test_attachments.py",
    "test_convert.py",
    "test_widget_push.py",
)
RECORDS = (
    ("Заметки", "POST /api/notes", "PUT /api/notes/{note_id}", "test_routes.py", ""),
    ("Задачи", "POST /api/todos", "PUT /api/todos/{todo_id}", "test_record_management.py", ""),
    ("Списки задач", "POST /api/todos", "PUT /api/todos/lists", "test_record_management.py", "Список создаётся при добавлении задачи"),
    ("Напоминания", "POST /api/reminders", "PATCH /api/reminders/{rid}", "test_workspace_api.py", ""),
    ("Повторяющиеся напоминания", "POST /api/reminders/recurring", "PATCH /api/reminders/{rid}", "test_recur_edit.py", ""),
    ("Покупки", "POST /api/shop", "PATCH /api/shop/{item_id}", "test_shop_edit.py", ""),
    ("Подписки", "POST /api/subs", "PATCH /api/subs/{sub_id}", "test_subs_api.py", ""),
    ("Расходы", "POST /api/expenses", "PATCH /api/expenses/{eid}", "test_money.py", ""),
    ("Чеки расходов", "POST /api/expenses/receipts", "PUT /api/expenses/receipts/{expense_id}", "test_receipt_expenses.py", ""),
    ("Счётчики", "POST /api/meters", "PATCH /api/meters/{mid}", "test_money.py", ""),
    ("Показания счётчиков", "POST /api/meters/readings", "POST /api/meters/readings", "test_money.py", "Повторная запись за тот же день заменяет показание"),
    ("Дни рождения", "POST /api/birthdays", "PUT /api/birthdays/{idx}", "test_birthdays.py", ""),
    ("Обратный отсчёт", "POST /api/countdowns", "POST /api/countdowns", "test_countdown_totp.py", "Изменение передаёт существующий id"),
    ("Чек-листы", "POST /api/checks/create", "POST /api/checks/edit", "test_checklist_isolation.py", ""),
    ("Пункты чек-листов", "POST /api/checks/add", "POST /api/checks/edit", "test_checklist_isolation.py", ""),
    ("Подпункты чек-листов", "POST /api/checks/sub_add", "POST /api/checks/sub_edit", "test_checklist_isolation.py", ""),
    ("Общие списки", "POST /api/shared", "PATCH /api/shared/{list_id}", "test_shared_api.py", ""),
    ("Пункты общих списков", "POST /api/shared/{list_id}/items", "PATCH /api/shared/items/{item_id}", "test_shared_api.py", ""),
    ("Группы общих списков", "POST /api/shared/{list_id}/groups", "PUT /api/shared/{list_id}/groups/{group_id}", "test_shared_groups.py", ""),
    ("Напоминания общих списков", "POST /api/shared/{list_id}/reminders", "PATCH /api/shared/{list_id}/reminders/{reminder_id}", "test_shared_reminders_api.py", ""),
    ("Шаблоны общих списков", "POST /api/shared/{list_id}/template", "PUT /api/shared/templates/{tid}", "test_shared_templates.py", "Изменение названия; содержимое шаблона создаётся снимком"),
    ("Коллеги", "POST /api/colleagues", "PUT /api/colleagues/{rid}", "test_colleagues.py", ""),
    ("Слова", "POST /api/words", "POST /api/words/edit", "test_words_api.py", ""),
    ("Отслеживание страниц", "POST /api/watch", "PATCH /api/watch/{wid}", "test_watch_api.py", ""),
    ("Пароли в хранилище", "POST /api/vault/item", "PUT /api/vault/item/{item_id}", "test_countdown_totp.py", "API доступен, полноценное сохранение через браузер нужно проверить отдельно"),
    ("Управление записями рабочего пространства", "POST /api/workspace/create", "POST /api/workspace/update", "test_workspace_api.py", ""),
    ("Учёт времени", "POST /api/time/stop", "", "", "Существующий завершённый интервал можно удалить, но нельзя отредактировать"),
    ("Старые заказы", "POST /api/orders/add", "", "", "Текст позиции нельзя изменить, доступны отметка и удаление"),
    ("Сохранённые места на карте", "POST /api/map/places", "POST /api/map/places", "", "Можно заменить координаты по прежнему имени, отдельного переименования нет"),
    ("Пользователи", "POST /api/users", "", "", "Можно добавить или удалить, изменение имени не предусмотрено"),
    ("Гостевые доступы", "POST /api/guests", "", "", "Можно добавить или отозвать доступ, редактируемых полей нет"),
    ("Вложения заметок", "POST /api/notes/{note_id}/attach", "", "test_attachments.py", "Изменение файла требует удаления и повторного прикрепления"),
    ("Изображения общих списков", "POST /api/shared/{lid}/items/{iid}/images", "", "test_shared_images.py", "Изменение изображения требует удаления и повторного прикрепления"),
)


def collect_routes():
    result = {}
    for filename in MODULES:
        file = ROOT / filename
        tree = ast.parse(file.read_text(encoding="utf-8"), filename=filename)
        routes = {}
        for node in ast.walk(tree):
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            for decorator in node.decorator_list:
                if not isinstance(decorator, ast.Call) or not isinstance(decorator.func, ast.Attribute):
                    continue
                method = decorator.func.attr.upper()
                if method not in {"POST", "PUT", "PATCH", "DELETE", "GET"}:
                    continue
                if not decorator.args or not isinstance(decorator.args[0], ast.Constant):
                    continue
                path = decorator.args[0].value
                if isinstance(path, str):
                    routes[method + " " + path] = node.name
        result[filename] = routes
    return result


def testcase_results(xml_path):
    if not xml_path.is_file():
        return {}, 0
    tree = ET.parse(xml_path)
    modules = {}
    count = 0
    for case in tree.iter("testcase"):
        cls = case.get("classname", "")
        mod = cls.split(".")[0]
        if not mod.endswith(".py"):
            mod += ".py"
        stat = modules.setdefault(mod, {"passed": 0, "failed": 0, "skipped": 0})
        if case.find("failure") is not None or case.find("error") is not None:
            stat["failed"] += 1
        elif case.find("skipped") is not None:
            stat["skipped"] += 1
        else:
            stat["passed"] += 1
        count += 1
    return modules, count


def main():
    run = "--run" in sys.argv[1:]
    route_map = collect_routes()
    route_set = {route for routes in route_map.values() for route in routes}
    report = {
        "at": datetime.now().astimezone().isoformat(),
        "version": subprocess.run(
            ["git", "rev-parse", "HEAD"], cwd=ROOT,
            text=True, capture_output=True, check=False
        ).stdout.strip(),
        "tests_run": False,
        "records": [],
    }
    for name, create, edit, test, note in RECORDS:
        has_create = create in route_set
        has_edit = bool(edit) and edit in route_set
        report["records"].append({
            "name": name,
            "create": create,
            "edit": edit,
            "has_create_route": has_create,
            "has_edit_route": has_edit,
            "test_file": test,
            "has_test_file": bool(test) and (ROOT / test).is_file(),
            "note": note,
        })
    if run:
        with tempfile.TemporaryDirectory(prefix="npcore-records-audit-") as temp:
            folder = Path(temp)
            xml = folder / "pytest.xml"
            command = [
                sys.executable, "-m", "pytest", "-q", "--disable-warnings",
                "--tb=short", "-p", "no:cacheprovider",
                "--junitxml", str(xml),
                *TEST_FILES,
            ]
            env = os.environ.copy()
            env["PYTHONDONTWRITEBYTECODE"] = "1"
            env["TMPDIR"] = str(folder)
            started = time.monotonic()
            try:
                result = subprocess.run(
                    command, cwd=ROOT, env=env, capture_output=True,
                    text=True, timeout=420, check=False
                )
                report["pytest_returncode"] = result.returncode
                output = result.stdout + "\n" + result.stderr
            except subprocess.TimeoutExpired as error:
                report["pytest_returncode"] = 124
                def safe(value):
                    if not value:
                        return ""
                    return value.decode("utf-8", "replace") if isinstance(value, bytes) else value
                output = safe(error.stdout) + "\n" + safe(error.stderr) + "\nТесты превысили лимит 420 секунд"
            report["duration_seconds"] = round(time.monotonic() - started, 2)
            report["tests_run"] = True
            report["tests_by_file"], report["testcases"] = testcase_results(xml)
            report["test_output_tail"] = "\n".join(output.splitlines()[-90:])
    report_path = Path(os.environ.get("NPCORE_RECORDS_AUDIT_REPORT", "/tmp/npcore-records-audit.json"))
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print("=== РЕВИЗИЯ СОЗДАНИЯ И РЕДАКТИРОВАНИЯ ===")
    for entry in report["records"]:
        a = "ДА" if entry["has_create_route"] else "НЕТ"
        b = "ДА" if entry["has_edit_route"] else "НЕТ"
        test = "ЕСТЬ" if entry["has_test_file"] else "НЕТ"
        print(f'{entry["name"]}: создание={a}; изменение={b}; профильный тест={test}')
        if entry["note"]:
            print("  " + entry["note"])
    if run:
        print("=== ПРОГОН ПРОФИЛЬНЫХ ТЕСТОВ ===")
        print("Тестов:", report.get("testcases", 0))
        print("Секунд:", report["duration_seconds"])
        print("Код завершения:", report["pytest_returncode"])
        print(report["test_output_tail"])
    print("ОТЧЁТ:", report_path)
    missing = [entry["name"] for entry in report["records"] if not entry["has_create_route"]]
    limited = [entry["name"] for entry in report["records"] if not entry["has_edit_route"]]
    print("РАЗДЕЛОВ В РЕЕСТРЕ:", len(report["records"]))
    print("РАЗДЕЛОВ С ОГРАНИЧЕНИЯМИ РЕДАКТИРОВАНИЯ:", len(limited))
    if limited:
        print("ПОЛНЫЙ CRUD НЕ ПОДТВЕРЖДЁН:", "; ".join(limited))
    if missing:
        print("ОШИБКА: не найдены маршруты создания:", ", ".join(missing))
    if run and report["pytest_returncode"] != 0:
        return 1
    return 2 if missing else 0


if __name__ == "__main__":
    raise SystemExit(main())
