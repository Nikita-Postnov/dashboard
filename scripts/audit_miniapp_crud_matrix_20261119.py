#!/usr/bin/env python3
"""Read-only audit orchestrator. Tests use temporary fixtures, never live user CRUD.

Run from an isolated worktree of the deployed MiniApp revision. Results are
evidence of covered test scenarios, NOT proof of complete browser CRUD.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
from pathlib import Path
import subprocess
import sys
import xml.etree.ElementTree as ET

SUITES = [
    "test_creation_attachments.py",
    "test_record_features.py",
    "test_workspace_api.py",
    "test_miniapp_productivity.py",
    "test_miniapp_next.py",
    "test_shared_widget_integration.py",
    "test_birthdays.py",
    "test_shop.py",
    "test_colleagues.py",
    "test_shared_api.py",
    "test_receipt_expenses.py",
    "test_storage_transfer.py",
    "test_yandex_disk.py",
    "test_meme_search.py",
    "test_screenshot_bridge.py",
    "test_miniapp_audit_missing_crud.py",
    "test_miniapp_audit_words_vault_tools.py",
    "test_miniapp_audit_ops_sections.py",
    "test_miniapp_audit_watch_real_sqlite.py",
]

# Every entry is a named, real UI tab. Modules are representative test evidence,
# not a claim that every behavior of that tab is covered.
TABS = [
    ("today", "Сегодня", ["test_miniapp_productivity.py"]),
    ("reminders", "Напоминания", ["test_creation_attachments.py", "test_workspace_api.py", "test_record_features.py"]),
    ("notes", "Заметки", ["test_creation_attachments.py", "test_workspace_api.py", "test_record_features.py"]),
    ("memes", "Мемы", ["test_meme_search.py"]),
    ("todos", "Задачи", ["test_creation_attachments.py", "test_workspace_api.py", "test_record_features.py"]),
    ("map", "Карта", ["test_miniapp_audit_missing_crud.py"]),
    ("shop", "Купить", ["test_shop.py"]),
    ("subs", "Подписки", ["test_miniapp_audit_missing_crud.py"]),
    ("expenses", "Расходы", ["test_receipt_expenses.py"]),
    ("meters", "Счётчики", ["test_miniapp_audit_missing_crud.py"]),
    ("calculator", "Калькулятор", []),
    ("colleagues", "Коллеги", ["test_colleagues.py"]),
    ("shared", "Общие", ["test_shared_api.py", "test_shared_widget_integration.py"]),
    ("watch", "Слежение", ["test_miniapp_audit_ops_sections.py", "test_miniapp_audit_watch_real_sqlite.py"]),
    ("words", "Словарь", ["test_miniapp_audit_words_vault_tools.py"]),
    ("spell", "Правописание", ["test_miniapp_audit_words_vault_tools.py"]),
    ("translator", "Переводчик", ["test_miniapp_audit_words_vault_tools.py"]),
    ("checks", "Тренировка", ["test_record_features.py"]),
    ("checks2", "Чек-лист", ["test_record_features.py"]),
    ("calendar", "Календарь", ["test_miniapp_productivity.py"]),
    ("birthdays", "Дни рождения", ["test_birthdays.py"]),
    ("search", "Поиск", ["test_miniapp_next.py"]),
    ("help", "Команды", ["test_miniapp_audit_ops_sections.py"]),
    ("qa", "Тестирование", ["test_miniapp_audit_ops_sections.py"]),
    ("dev", "Разработка", ["test_miniapp_audit_ops_sections.py"]),
    ("system", "Система", ["test_miniapp_audit_ops_sections.py"]),
    ("vault", "Пароли", ["test_miniapp_audit_words_vault_tools.py"]),
    ("gpt", "GPT", ["test_miniapp_next.py"]),
    ("storage", "Хранилище", ["test_storage_transfer.py", "test_yandex_disk.py", "test_screenshot_bridge.py"]),
    ("game", "Игра", []),
]

# The extra module holds tests for several tabs; do not count the same cases as
# coverage for each unrelated tab.
EXTRA_PREFIX = {
    "map": "test_map_",
    "meters": "test_meter_",
    "subs": "test_subscription_",
    "words": "test_words_",
    "vault": "test_vault_",
    "spell": "test_spell_",
    "translator": "test_translator_",
    "watch": "test_watch_",
    "help": "test_help_",
    "qa": "test_qa_",
    "dev": "test_dev_",
    "system": "test_system_",
}

# Each listed test has been reviewed for the specific operation shown.
# Four green checks here mean an API/logic cycle only, not a browser E2E cycle.
CRUD = {
    "watch": {
        "create": ["test_watch_real_sqlite_crud_and_owner_isolation"],
        "read": ["test_watch_real_sqlite_crud_and_owner_isolation"],
        "edit": ["test_watch_real_sqlite_crud_and_owner_isolation"],
        "delete": ["test_watch_real_sqlite_crud_and_owner_isolation"],
    },
    "words": {
        "create": ["test_words_create_read_edit_delete_and_owner_restriction"],
        "read": ["test_words_create_read_edit_delete_and_owner_restriction"],
        "edit": ["test_words_create_read_edit_delete_and_owner_restriction"],
        "delete": ["test_words_create_read_edit_delete_and_owner_restriction"],
    },
    "vault": {
        "create": ["test_vault_ciphertext_create_read_edit_delete_with_temp_db"],
        "read": ["test_vault_ciphertext_create_read_edit_delete_with_temp_db"],
        "edit": ["test_vault_ciphertext_create_read_edit_delete_with_temp_db"],
        "delete": ["test_vault_ciphertext_create_read_edit_delete_with_temp_db"],
    },
    "map": {
        "create": ["test_map_create_read_edit_delete_and_other_user_isolation"],
        "read": ["test_map_create_read_edit_delete_and_other_user_isolation"],
        "edit": ["test_map_create_read_edit_delete_and_other_user_isolation"],
        "delete": ["test_map_create_read_edit_delete_and_other_user_isolation"],
    },
    "meters": {
        "create": ["test_meter_create_read_edit_reading_delete_and_scope"],
        "read": ["test_meter_create_read_edit_reading_delete_and_scope"],
        "edit": ["test_meter_create_read_edit_reading_delete_and_scope"],
        "delete": ["test_meter_create_read_edit_reading_delete_and_scope"],
    },
    "subs": {
        "create": ["test_subscription_create_read_edit_delete_and_isolation"],
        "read": ["test_subscription_create_read_edit_delete_and_isolation"],
        "edit": ["test_subscription_create_read_edit_delete_and_isolation"],
        "delete": ["test_subscription_create_read_edit_delete_and_isolation"],
    },
    "shop": {
        "create": ["test_create_and_list"],
        "read": ["test_create_and_list"],
        "update_status": ["test_toggle_marks_bought"],
        "delete": ["test_delete_and_undo"],
    },
    "birthdays": {
        "create": ["test_create_inherits_context"],
        "read": ["test_list_only_owner"],
        "edit": ["test_update_with_foreign_interleaved"],
        "delete": ["test_delete_with_foreign"],
    },
    "colleagues": {
        "create": ["test_crud_is_private_and_stale_edit_keeps_data"],
        "read": ["test_crud_is_private_and_stale_edit_keeps_data"],
        "edit": ["test_crud_is_private_and_stale_edit_keeps_data"],
        "delete": ["test_crud_is_private_and_stale_edit_keeps_data"],
    },
    "shared": {
        "create": ["test_full_flow"],
        "read": ["test_full_flow"],
        "edit": ["test_full_flow"],
        "delete": ["test_full_flow"],
    },
}

def testcases(path):
    found = {}
    if not path.is_file():
        return found
    for test in ET.parse(path).getroot().iter("testcase"):
        name = test.get("name", "")
        module = test.get("classname", "").split(".")[-1] + ".py"
        if module not in SUITES:
            module = Path(test.get("file", "")).name or module
        outcome = "passed"
        for tag in ("failure", "error", "skipped"):
            if test.find(tag) is not None:
                outcome = tag
                break
        found.setdefault(module, []).append({"name": name, "status": outcome})
    return found

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    out = Path(args.output)
    out.mkdir(parents=True, exist_ok=True)
    if len(TABS) != 30 or len({tab[0] for tab in TABS}) != 30:
        raise RuntimeError("The 30-tab manifest is inconsistent")
    absent = [name for name in SUITES if not Path(name).is_file()]
    if absent:
        print("Missing files:", ", ".join(absent), file=sys.stderr)
        return 2
    env = os.environ.copy()
    env.pop("PYTHONPATH", None)
    env.pop("LD_PRELOAD", None)
    env.pop("LD_LIBRARY_PATH", None)
    xml = out / "pytest.xml"
    with (out / "pytest.log").open("w", encoding="utf-8") as log:
        try:
            completed = subprocess.run(
                [sys.executable, "-m", "pytest", "-q",
                 "--junitxml=" + str(xml), *SUITES],
                stdout=log, stderr=subprocess.STDOUT,
                timeout=360, env=env, check=False,
            )
            pytest_code = completed.returncode
        except subprocess.TimeoutExpired:
            pytest_code = 124
    with (out / "node.log").open("w", encoding="utf-8") as log:
        try:
            completed = subprocess.run(
                ["node", "--test", "test_miniapp_next.cjs",
                 "test_calculator.cjs", "test_miniapp_audit_game.cjs"],
                stdout=log, stderr=subprocess.STDOUT,
                timeout=90, env=env, check=False,
            )
            node_code = completed.returncode
        except subprocess.TimeoutExpired:
            node_code = 124
    cases = testcases(xml)
    status = {}
    for key, label, modules in TABS:
        collected = [t for module in modules for t in cases.get(module, [])]
        if key in EXTRA_PREFIX:
            collected = [item for item in collected
                         if item["name"].startswith(EXTRA_PREFIX[key])]
        failures = [t["name"] for t in collected if t["status"] in ("failure", "error")]
        skipped = [t["name"] for t in collected if t["status"] == "skipped"]
        passed = sum(t["status"] == "passed" for t in collected)
        js_test = key in ("calculator", "game")
        if failures or (js_test and node_code != 0):
            mark = "FAIL"
        elif passed == 0 and not (js_test and node_code == 0):
            mark = "NOT_COVERED"
        else:
            mark = "PARTIAL"  # Passing tests never proves full UI/CRUD.
        evidence = {}
        names_passed = {t["name"].split("[", 1)[0] for t in collected if t["status"] == "passed"}
        for action, known_tests in CRUD.get(key, {}).items():
            evidence[action] = "PASS" if all(t in names_passed for t in known_tests) else "NOT_COVERED"
        status[key] = {
            "label": label, "status": mark, "pytest_passed": passed,
            "pytest_failed": failures, "pytest_skipped": skipped,
            "modules": modules, "backend_crud_evidence": evidence,
            "browser_crud": "NOT_TESTED",
            "javascript_evidence": "PASS" if js_test and node_code == 0 else
                                   "FAIL" if js_test else "NOT_ASSESSED",
            "limitations": (
                "Real SQLite storage and HTTP CRUD tested; external page retrieval and scheduled notification remain untested."
                if key == "watch" else
                "External NP Runner launch only, not game functionality."
                if key == "game" else
                "Unit arithmetic and conversion tests, not touch UI."
                if key == "calculator" else ""
            ),
        }
    report = {
        "generated_utc": dt.datetime.now(dt.timezone.utc).isoformat(),
        "pytest_exit": pytest_code, "node_exit": node_code,
        "selected_suites": SUITES, "tabs": status,
        "warning": "Only representative isolated unit/API scenarios were executed. "
                   "This is NOT a complete 30-tab functional/browser CRUD audit.",
    }
    (out / "matrix.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    rows = [
        "# MiniApp CRUD audit — intermediate matrix",
        "",
        f"Pytest exit code: `{pytest_code}`; Node exit code: `{node_code}`.",
        "",
        "| Tab | Pytest passed | JS tests | Status | Backend CRUD evidence |",
        "|---|---:|---|---|---|",
    ]
    for key, item in status.items():
        action = ", ".join(f"{name}: {flag}" for name, flag in item["backend_crud_evidence"].items()) or "Not yet assessed"
        rows.append(f"| {item['label']} | {item['pytest_passed']} | {item['javascript_evidence']} | {item['status']} | {action} |")
    rows.extend([
        "",
        "PARTIAL means the selected tests passed but full CRUD and browser interactions are not established.",
        "NOT_COVERED means this selected suite provides no direct evidence; it is not a product failure.",
        "Browser CRUD was not executed; no live user data were intentionally changed.",
        "Watch SQLite CRUD tested without external network; NP Runner game service was not exercised.",
    ])
    (out / "matrix.md").write_text("\n".join(rows) + "\n", encoding="utf-8")
    print("\n".join(rows))
    print("\nFiles:", out / "matrix.json", out / "matrix.md", out / "pytest.log", out / "node.log")
    print("SUMMARY:", {"pytest": pytest_code, "node": node_code,
                       "partial": sum(x["status"] == "PARTIAL" for x in status.values()),
                       "not_covered": sum(x["status"] == "NOT_COVERED" for x in status.values()),
                       "failed_tabs": sum(x["status"] == "FAIL" for x in status.values())})
    return 0 if pytest_code == 0 and node_code == 0 else 1

if __name__ == "__main__":
    raise SystemExit(main())
