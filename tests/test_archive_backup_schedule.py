"""Regression tests for independently configurable tar.gz archive scheduling."""
import json
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import archive_backup_scheduler as scheduler
import install_archive_backup_schedule as installer


class ArchiveScheduleTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.config = root / "sysnotify_config.json"
        self.state = root / "state.json"
        self.lock = root / "archive.lock"
        self.script = root / "backup.sh"
        self.script.write_text("#!/bin/bash\nexit 0\n", encoding="utf-8")

    def at(self, day, hour, minute):
        return datetime(2026, 11, day, hour, minute, tzinfo=ZoneInfo("Europe/Moscow"))

    def run_at(self, when, prime=False):
        return scheduler.run(when, self.config, self.state, self.lock,
                             self.script, prime_only=prime)

    def test_valid_time_rejects_noncanonical_and_out_of_range(self):
        for value in ("00:00", "23:59", "03:09"):
            self.assertTrue(scheduler.valid_time(value))
        for value in ("24:00", "03:60", "3:00", "03:00:00", "", None):
            self.assertFalse(scheduler.valid_time(value))

    def test_default_and_custom_schedule(self):
        self.assertEqual(scheduler.configured_time(self.config), "03:00")
        self.config.write_text('{"archive_backup_time":"08:45","backup":{"h":2,"m":9}}')
        self.assertEqual(scheduler.configured_time(self.config), "08:45")
        self.config.write_text('{"archive_backup_time":"25:00"}')
        with self.assertRaises(ValueError):
            scheduler.configured_time(self.config)

    def test_prime_before_due_runs_once_and_does_not_repeat(self):
        self.assertEqual(self.run_at(self.at(9, 2, 59), prime=True), "primed")
        with patch.object(scheduler.subprocess, "run") as process:
            process.return_value.returncode = 0
            self.assertEqual(self.run_at(self.at(9, 3, 0)), "completed")
            self.assertEqual(self.run_at(self.at(9, 3, 1)), "not due")
            self.assertEqual(self.run_at(self.at(10, 3, 0)), "completed")
            self.assertEqual(process.call_count, 2)

    def test_initial_after_due_skips_same_day(self):
        with patch.object(scheduler.subprocess, "run") as process:
            process.return_value.returncode = 0
            self.assertEqual(self.run_at(self.at(9, 9, 0)), "not due")
            self.assertEqual(self.run_at(self.at(10, 3, 1)), "completed")
            self.assertEqual(process.call_count, 1)

    def test_custom_time_not_legacy_0300(self):
        self.config.write_text('{"archive_backup_time":"17:15"}')
        self.assertEqual(self.run_at(self.at(9, 9, 0), prime=True), "primed")
        with patch.object(scheduler.subprocess, "run") as process:
            process.return_value.returncode = 0
            self.assertEqual(self.run_at(self.at(9, 17, 14)), "not due")
            self.assertEqual(self.run_at(self.at(9, 17, 15)), "completed")
            self.assertEqual(process.call_count, 1)

    def test_past_time_change_does_not_send_immediately(self):
        self.config.write_text('{"archive_backup_time":"17:15"}')
        self.run_at(self.at(9, 9, 0), prime=True)
        self.config.write_text('{"archive_backup_time":"08:30"}')
        with patch.object(scheduler.subprocess, "run") as process:
            process.return_value.returncode = 0
            self.assertEqual(self.run_at(self.at(9, 9, 1)), "not due")
            self.assertEqual(self.run_at(self.at(10, 8, 30)), "completed")
            self.assertEqual(process.call_count, 1)

    def test_moving_time_later_preserves_completed_day(self):
        self.config.write_text('{"archive_backup_time":"08:30"}')
        self.run_at(self.at(9, 8, 0), prime=True)
        with patch.object(scheduler.subprocess, "run") as process:
            process.return_value.returncode = 0
            self.assertEqual(self.run_at(self.at(9, 8, 30)), "completed")
            self.config.write_text('{"archive_backup_time":"17:00"}')
            self.assertEqual(self.run_at(self.at(9, 17, 0)), "not due")
            self.assertEqual(self.run_at(self.at(10, 17, 0)), "completed")
            self.assertEqual(process.call_count, 2)

    def test_failed_job_does_not_mark_date(self):
        self.run_at(self.at(9, 2, 0), prime=True)
        with patch.object(scheduler.subprocess, "run") as process:
            process.return_value.returncode = 1
            with self.assertRaises(RuntimeError):
                self.run_at(self.at(9, 3, 0))
            self.assertEqual(json.loads(self.state.read_text())["last_date"], "")
            process.return_value.returncode = 0
            self.assertEqual(self.run_at(self.at(9, 3, 1)), "completed")


class CronInstallTests(unittest.TestCase):
    def test_keeps_unrelated_jobs(self):
        original = "0 2 * * 0 /root/weekly.sh\n" + installer.OLD_JOB + "\n30 4 * * * /root/cleanup.sh\n"
        lines, old, new = installer._review(original)
        self.assertTrue(old)
        self.assertFalse(new)
        changed = "\n".join(installer.NEW_JOB if x == installer.OLD_JOB else x for x in lines) + "\n"
        self.assertIn("0 2 * * 0 /root/weekly.sh", changed)
        self.assertIn("30 4 * * * /root/cleanup.sh", changed)
        self.assertNotIn(installer.OLD_JOB, changed)
        _, old, new = installer._review(changed)
        self.assertFalse(old)
        self.assertTrue(new)

    def test_refuses_unknown_archive_job(self):
        with self.assertRaises(RuntimeError):
            installer._review("30 3 * * * /root/telegram_bot/backup.sh\n")

    def test_refuses_multiple_schedule_entries(self):
        with self.assertRaises(RuntimeError):
            installer._review(installer.OLD_JOB + "\n" + installer.NEW_JOB + "\n")


if __name__ == "__main__":
    unittest.main()
