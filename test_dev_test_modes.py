#НП: Проверяем два режима запуска тестов без выполнения systemd-команд.
from unittest.mock import patch

import dashboard as D


def test_dashboard_full_and_fast_modes():
    calls = []

    def fake_run(args, cwd=None, timeout=15):
        calls.append(args)
        return 0, ""

    with (
        patch.object(D, "_dev_run", side_effect=fake_run),
        patch.object(D, "_dev_tests_state", return_value={"running": False}),
    ):
        assert D._dev_tests_start("dashboard", "full") == {"ok": True}
        full_command = calls[-1][-1]
        calls.clear()

        assert D._dev_tests_start("dashboard", "fast") == {"ok": True}
        fast_command = calls[-1][-1]

    assert "NP_WORKSPACE_FAST=1" not in full_command
    assert "NP_WORKSPACE_FAST=1" in fast_command


def test_invalid_fast_mode_is_rejected():
    assert D._dev_tests_start("telegram_bot", "fast")["ok"] is False
    assert D._dev_tests_start("dashboard", "unknown")["ok"] is False


def test_concurrent_run_is_rejected():
    with patch.object(
        D, "_dev_tests_state", return_value={"running": True}
    ):
        assert D._dev_tests_start("dashboard", "fast")["ok"] is False


def test_workspace_progress_visible_only_while_running(tmp_path):
    #НП: Показываем текущий JS-пакет только во время проверки.
    log = tmp_path / "dev_tests_dashboard.log"
    log.write_text(
        "__START=123\n"
        "Workspace: 173 JS-тестов, 15 пакетов\n"
        "Workspace: пакет 7/15, тесты 73-84, запуск\n",
        encoding="utf-8",
    )

    with (
        patch.object(D, "_DEV_LOG_DIR", str(tmp_path)),
        patch.object(D, "_dev_run", return_value=(0, "active\n")),
    ):
        state = D._dev_tests_state("dashboard")
        assert state["running"] is True
        assert state["progress"] == "Workspace: пакет 7/15"

    log.write_text(
        log.read_text(encoding="utf-8")
        + "Workspace: пакет 7/15 готов, 12 тестов, 29.3 с\n"
        + "1 passed in 450.0s\n"
        + "__RC=0\n",
        encoding="utf-8",
    )

    with (
        patch.object(D, "_DEV_LOG_DIR", str(tmp_path)),
        patch.object(D, "_dev_run", return_value=(0, "inactive\n")),
    ):
        state = D._dev_tests_state("dashboard")
        assert state["running"] is False
        assert not state.get("progress")
        assert state["rc"] == 0
