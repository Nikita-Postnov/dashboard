import argparse
import hashlib
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from datetime import datetime
from pathlib import Path


SUITES = (
    ("01_core", (
        "test_routes.py",
        "test_quick_notes.py",
        "test_record_management.py",
        "test_record_features.py",
        "test_workspace_api.py",
        "test_storage_safety.py",
    )),
    ("02_personal", (
        "test_shop.py",
        "test_shop_edit.py",
        "test_subs_api.py",
        "test_money.py",
        "test_birthdays.py",
        "test_countdown_totp.py",
    )),
    ("03_shared", (
        "test_shared_api.py",
        "test_shared_groups.py",
        "test_shared_quantity.py",
        "test_shared_reminders_api.py",
        "test_shared_templates.py",
        "test_shared_images.py",
    )),
    ("04_contacts", (
        "test_colleagues.py",
        "test_colleague_duplicates.py",
        "test_colleague_drafts.py",
        "test_colleague_import.py",
        "test_colleague_reconcile.py",
        "test_watch_api.py",
    )),
    ("05_frontend", (
        "test_checklist_isolation.py",
        "test_quick_draft.py",
        "test_update_drafts.py",
        "test_personal_preferences.py",
        "test_recur_edit.py",
        "test_reminder_pause_until_api.py",
    )),
    ("06_other", (
        "test_words_api.py",
        "test_receipt_expenses.py",
        "test_isolation_audit.py",
        "test_attachments.py",
        "test_convert.py",
        "test_widget_push.py",
    )),
)

MISSING_SUITE = ("07_missing", (
    "test_shared_groups.py::test_shared_groups_frontend",
    "test_shared_templates.py::test_templates_and_reconciliation_frontend",
    "test_colleague_drafts.py::test_colleague_drafts_and_shared_item_order",
    "test_isolation_audit.py::test_no_undefined_names",
))


def persist(path, payload):
    temporary = path.with_suffix(".new")
    temporary.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    os.replace(temporary, path)


def parse_xml(path):
    result = {"passed": 0, "failed": 0, "errors": 0, "skipped": 0, "problems": []}
    if not path.is_file():
        result["problems"].append({
            "test": "pytest", "reason": "JUnit XML не создан",
        })
        return result
    try:
        root = ET.parse(path).getroot()
    except (OSError, ET.ParseError) as exc:
        result["problems"].append({
            "test": "pytest", "reason": "Не удалось прочитать JUnit: " + type(exc).__name__,
        })
        return result
    for case in root.iter("testcase"):
        name = str(case.get("classname") or "") + "::" + str(case.get("name") or "")
        status = "passed"
        for kind in ("error", "failure", "skipped"):
            node = case.find(kind)
            if node is not None:
                status = {"error": "errors", "failure": "failed", "skipped": "skipped"}[kind]
                if kind != "skipped":
                    result["problems"].append({
                        "test": name,
                        "reason": (str(node.get("message") or "").strip() or
                                   str(node.text or "").strip().split("\n")[0])[:300],
                        "kind": kind,
                    })
                break
        result[status] += 1
    return result


def test_suite(directory, output, name, modules, extras):
    log = output / (name + ".log")
    xml = output / (name + ".xml")
    command = [
        sys.executable, "-m", "pytest",
        "-q", "--disable-warnings", "--tb=short",
        "-p", "no:cacheprovider", "--junitxml", str(xml),
        *modules,
    ]
    env = os.environ.copy()
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env["TMPDIR"] = str(directory.parent / "tmp")
    env.update(extras)
    start = time.monotonic()
    with log.open("wb") as stream:
        process = subprocess.Popen(
            command,
            cwd=directory,
            env=env,
            stdout=stream,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        try:
            code = process.wait(timeout=200)
            timed_out = False
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            code = process.wait()
            timed_out = True
            stream.write(b"\nTIMEOUT: group exceeded 200 seconds\n")
    tests = parse_xml(xml)
    tests.update({
        "name": name,
        "modules": modules,
        "returncode": code,
        "timeout": timed_out,
        "duration_seconds": round(time.monotonic() - start, 2),
        "log": str(log),
        "junit": str(xml),
        "ok": code == 0 and not timed_out and
              tests["failed"] == 0 and tests["errors"] == 0 and
              tests["skipped"] == 0 and xml.is_file(),
    })
    return tests


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", required=True)
    parser.add_argument("--sha", required=True)
    parser.add_argument("--report", required=True)
    parser.add_argument("--only", default="all",
                        choices=["all", *(name for name, _ in SUITES), MISSING_SUITE[0]])
    args = parser.parse_args()
    repo = Path(args.repo).resolve()
    report = Path(args.report).resolve()
    report.mkdir(parents=True, exist_ok=True)
    os.chmod(report, 0o700)
    state_file = report / "status.json"
    state = {
        "started_at": datetime.now().astimezone().isoformat(),
        "status": "подготовка",
        "commit": args.sha,
        "groups": [],
    }
    persist(state_file, state)
    with tempfile.TemporaryDirectory(prefix="npcore-records-isolated-") as scratch:
        temp = Path(scratch)
        directory = temp / "code"
        directory.mkdir()
        (temp / "tmp").mkdir()
        archive = temp / "snapshot.tar"
        with (report / "snapshot.log").open("wb") as log:
            result = subprocess.run(
                ["git", "-C", str(repo), "archive", "--format=tar",
                 "--output", str(archive), args.sha],
                stdout=log, stderr=subprocess.STDOUT,
                timeout=90, check=False,
            )
            if result.returncode:
                state["status"] = "ошибка подготовки копии"
                state["exit_code"] = result.returncode
                persist(state_file, state)
                return 2
            result = subprocess.run(
                ["/usr/bin/tar", "-xf", str(archive), "-C", str(directory)],
                stdout=log, stderr=subprocess.STDOUT,
                timeout=90, check=False,
            )
            if result.returncode:
                state["status"] = "ошибка распаковки копии"
                state["exit_code"] = result.returncode
                persist(state_file, state)
                return 2
        archive.unlink()
        inventory = report / "inventory.json"
        with (report / "inventory.log").open("wb") as log:
            command = [
                sys.executable, str(directory / "scripts/audit_all_records.py")
            ]
            result = subprocess.run(
                command, cwd=directory,
                env={
                    **os.environ,
                    "NPCORE_RECORDS_AUDIT_REPORT": str(inventory),
                    "PYTHONDONTWRITEBYTECODE": "1",
                },
                stdout=log, stderr=subprocess.STDOUT,
                timeout=40, check=False,
            )
            state["inventory_exit_code"] = result.returncode
        if result.returncode != 0:
            state["status"] = "ошибка проверки API"
            persist(state_file, state)
            return 2
        extras = {}
        deps = Path("/root/npcore-audit-deps")
        marker = deps / "ready.json"
        if marker.is_file():
            try:
                info = json.loads(marker.read_text(encoding="utf-8"))
                locked = hashlib.sha256((directory / "package-lock.json").read_bytes()).hexdigest()
                if info.get("lock_sha256") == locked and (deps / "node_modules/jsdom").is_dir() and (deps / "node_modules/fake-indexeddb").is_dir() and (deps / "pydeps/pyflakes").is_dir():
                    extras["NODE_PATH"] = str(deps / "node_modules")
                    extras["PYTHONPATH"] = str(deps / "pydeps") + os.pathsep + os.environ.get("PYTHONPATH", "")
                    state["dependencies"] = "подготовлены и проверены по package-lock.json"
                else:
                    state["dependencies"] = "отсутствуют или версия package-lock.json не совпадает"
            except (OSError, ValueError) as error:
                state["dependencies"] = "ошибка чтения зависимостей: " + type(error).__name__
        else:
            state["dependencies"] = "не подготовлены"
        selected = ([MISSING_SUITE] if args.only == MISSING_SUITE[0]
                    else [(name, modules) for name, modules in SUITES
                          if args.only in ("all", name)])
        state["expected_groups"] = len(selected)
        persist(state_file, state)
        for name, modules in selected:
            state["status"] = "проверка " + name
            persist(state_file, state)
            result = test_suite(directory, report, name, list(modules), extras)
            state["groups"].append(result)
            persist(state_file, state)
            print(
                name,
                "успешно:", result["passed"],
                "ошибки:", result["failed"] + result["errors"],
                "код:", result["returncode"],
                flush=True,
            )
    groups = state["groups"]
    state["status"] = ("завершён с ошибками или пропусками"
                       if any(not g["ok"] for g in groups) else "завершён успешно")
    state["ended_at"] = datetime.now().astimezone().isoformat()
    state["passed"] = sum(group["passed"] for group in groups)
    state["failed"] = sum(group["failed"] for group in groups)
    state["errors"] = sum(group["errors"] for group in groups)
    state["skipped"] = sum(group["skipped"] for group in groups)
    persist(state_file, state)
    print("ИТОГ:", state["status"], "пройдено", state["passed"],
          "ошибки", state["failed"] + state["errors"], flush=True)
    return 0 if state["status"] == "завершён успешно" else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print("АУДИТ ПРЕРВАН:", type(exc).__name__, str(exc)[:400], flush=True)
        raise
