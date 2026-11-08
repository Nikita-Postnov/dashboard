"""#НП: Автономная проверка новых редакторов на копии исходного кода."""
import argparse
import json
import os
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from datetime import datetime
from pathlib import Path


REGRESSION_GROUPS = (
    ("01_core", (
        "test_routes.py", "test_quick_notes.py", "test_record_management.py",
        "test_record_features.py", "test_workspace_api.py", "test_storage_safety.py",
    )),
    ("02_personal", (
        "test_shop.py", "test_shop_edit.py", "test_subs_api.py",
        "test_money.py", "test_birthdays.py", "test_countdown_totp.py",
    )),
    ("03_shared", (
        "test_shared_api.py", "test_shared_groups.py", "test_shared_quantity.py",
        "test_shared_reminders_api.py", "test_shared_templates.py", "test_shared_images.py",
    )),
    ("04_contacts", (
        "test_colleagues.py", "test_colleague_duplicates.py", "test_colleague_drafts.py",
        "test_colleague_import.py", "test_colleague_reconcile.py", "test_watch_api.py",
    )),
    ("05_frontend", (
        "test_checklist_isolation.py", "test_quick_draft.py", "test_update_drafts.py",
        "test_personal_preferences.py", "test_recur_edit.py",
        "test_reminder_pause_until_api.py",
    )),
    ("06_other", (
        "test_words_api.py", "test_receipt_expenses.py", "test_isolation_audit.py",
        "test_attachments.py", "test_convert.py", "test_widget_push.py",
    )),
)

def save(path, data):
    temporary = path.with_suffix(".partial")
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(temporary, path)


def collect(xml):
    result = {"passed": 0, "failed": 0, "errors": 0, "skipped": 0, "problems": []}
    if not xml.exists():
        return result
    for case in ET.parse(xml).getroot().iter("testcase"):
        status = "passed"
        for node, key in (("failure", "failed"), ("error", "errors"), ("skipped", "skipped")):
            issue = case.find(node)
            if issue is None:
                continue
            status = key
            if node != "skipped":
                result["problems"].append({
                    "name": str(case.get("classname")) + "::" + str(case.get("name")),
                    "details": (issue.get("message") or issue.text or "")[:800],
                })
            break
        result[status] += 1
    return result


def run(name, command, cwd, report, env, timeout=180):
    log = report / (name + ".log")
    started = time.monotonic()
    with log.open("wb") as output:
        try:
            proc = subprocess.run(
                command, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                stdout=output, stderr=subprocess.STDOUT, timeout=timeout, check=False,
            )
            code = proc.returncode
        except subprocess.TimeoutExpired:
            code = 124
            output.write(b"\nTIMEOUT\n")
    return {"name": name, "returncode": code, "duration_seconds": round(time.monotonic() - started, 2), "log": str(log)}


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--repo", required=True)
    p.add_argument("--sha", required=True)
    p.add_argument("--report", required=True)
    args = p.parse_args()
    report = Path(args.report).resolve()
    report.mkdir(parents=True, exist_ok=True)
    os.chmod(report, 0o700)
    status_path = report / "status.json"
    status = {"state": "подготовка", "commit": args.sha, "groups": [], "started": datetime.now().astimezone().isoformat()}
    save(status_path, status)
    with tempfile.TemporaryDirectory(prefix="npcore-edit-tests-") as td:
        base = Path(td)
        code = base / "code"
        code.mkdir()
        (base / "tmp").mkdir()
        archive = base / "code.tar"
        result = run("snapshot", ["git", "-C", args.repo, "archive", "--format=tar",
                                    "--output", str(archive), args.sha],
                     base, report, os.environ.copy(), 60)
        if result["returncode"]:
            status.update(state="ошибка извлечения", groups=[result])
            save(status_path, status)
            return 2
        result = run("unpack", ["/usr/bin/tar", "-xf", str(archive), "-C", str(code)],
                     base, report, os.environ.copy(), 60)
        archive.unlink(missing_ok=True)
        if result["returncode"]:
            status.update(state="ошибка распаковки", groups=[result])
            save(status_path, status)
            return 2

        env = os.environ.copy()
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        env["TMPDIR"] = str(base / "tmp")
        env["NODE_PATH"] = "/root/npcore-audit-deps/node_modules"
        env["PYTHONPATH"] = str(code) + os.pathsep + "/root/npcore-audit-deps/pydeps"

        status["state"] = "компиляция Python"
        save(status_path, status)
        syntax = run("syntax", [sys.executable, "-c",
                     "import ast, pathlib; "
                     "[ast.parse(pathlib.Path(p).read_text(encoding='utf-8'),p) "
                     "for p in ('dashboard.py','record_edit_gaps.py','test_record_edit_gaps.py',"
                     "'attachment_replace.py','test_attachment_replace.py',"
                     "'shared_images.py','test_shared_images.py')]"],
                     code, report, env, 45)
        status["groups"].append(syntax)
        save(status_path, status)
        if syntax["returncode"]:
            status["state"] = "ошибка синтаксиса"
            save(status_path, status)
            return 1

        status["state"] = "Python API"
        save(status_path, status)
        xml = report / "api.xml"
        api = run("api", [sys.executable, "-m", "pytest", "-q", "--tb=short",
                          "-p", "no:cacheprovider", "--disable-warnings",
                          "--junitxml", str(xml),
                          "test_record_edit_gaps.py", "test_attachment_replace.py",
                          "test_routes.py", "test_money.py", "test_shop_edit.py",
                          "test_workspace_api.py"],
                  code, report, env, 240)
        api.update(collect(xml))
        status["groups"].append(api)
        save(status_path, status)

        status["state"] = "MiniApp JavaScript"
        save(status_path, status)
        node = run("miniapp", ["/usr/bin/env", "node", "--test",
                   "test_record_edit_ui.cjs", "test_shared_images.cjs"],
                   code, report, env, 90)
        status["groups"].append(node)
        save(status_path, status)

        status["state"] = "полная регрессия NPCore"
        save(status_path, status)
        regression = []
        for name, modules in REGRESSION_GROUPS:
            status["state"] = "полная регрессия " + name
            save(status_path, status)
            xml = report / (name + ".xml")
            result = run(
                name,
                [sys.executable, "-m", "pytest", "-q", "--tb=short",
                 "-p", "no:cacheprovider", "--disable-warnings",
                 "--junitxml", str(xml), *modules],
                code, report, env, 240,
            )
            result.update(collect(xml))
            regression.append(result)
            status["groups"].append(result)
            save(status_path, status)
            print(name, "пройдено", result["passed"], "ошибки",
                  result["failed"] + result["errors"], "пропуски",
                  result["skipped"], "код", result["returncode"], flush=True)

        all_cases = [api, *regression]
        all_ok = (
            node["returncode"] == 0
            and all(result["returncode"] == 0 and
                    result["failed"] == 0 and result["errors"] == 0 and
                    result["skipped"] == 0 and
                    (result["passed"] > 0) for result in all_cases)
        )
        status["state"] = "завершён успешно" if all_ok else "завершён с ошибками"
        status["ended"] = datetime.now().astimezone().isoformat()
        status["regression_passed"] = sum(x["passed"] for x in regression)
        status["regression_failed"] = sum(x["failed"] + x["errors"] for x in regression)
        status["regression_skipped"] = sum(x["skipped"] for x in regression)
        save(status_path, status)
        print(status["state"], flush=True)
        return 0 if all_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
