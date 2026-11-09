"""Изолированные проверки системного центра без доступа к работающему VPS."""
import json
import sqlite3
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

import system_center as center


class SystemCenterTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def write_event(self, status, ts):
        b = self.root / "backups"
        b.mkdir(exist_ok=True)
        event = {"status": status, "finished_at": ts.isoformat(), "date": "2026-11-09",
                 "file_count": 6, "size_bytes": 200, "telegram_message_id": 777}
        (b / "archive_backup_status.json").write_text(json.dumps(event))
        with (b / "archive_backup_history.jsonl").open("a") as f:
            f.write(json.dumps(event) + "\n")
        return b

    def test_backup_unverified_is_not_green(self):
        b = self.root / "backups"
        self.assertEqual(center.backup_info(backup_dir=b)["state"], "warning")

    def test_confirmed_backup_freshness(self):
        now = datetime(2026, 11, 9, tzinfo=timezone.utc)
        b = self.write_event("success", now - timedelta(hours=2))
        self.assertEqual(center.backup_info(now=now, backup_dir=b)["state"], "ok")
        self.assertEqual(center.backup_info(now=now+timedelta(days=2), backup_dir=b)["state"], "warning")

    def test_failed_archive_is_red_and_retains_history(self):
        now = datetime(2026, 11, 9, tzinfo=timezone.utc)
        b = self.write_event("success", now - timedelta(hours=1))
        self.write_event("failed", now)
        info = center.backup_info(now=now, backup_dir=b)
        self.assertEqual(info["state"], "error")
        self.assertEqual(len(info["history"]), 2)

    def test_metrics_forecast_needs_history(self):
        p = self.root / "metrics.jsonl"
        self.assertEqual(center.disk_forecast(path=p)["state"], "unknown")

    def test_forecast_warns_on_predictable_growth(self):
        p = self.root / "metrics.jsonl"
        now = 1783740000
        points = [{"ts": now - (100-i)*3600, "disk": 50 + i*0.3} for i in range(101)]
        p.write_text("\n".join(json.dumps(row) for row in points))
        data = center.disk_forecast(path=p, now=now)
        self.assertEqual(data["state"], "warning")
        self.assertIn("90%", data["message"])
        self.assertLess(data["days_to_90"], 14)

    def test_overview_reflects_real_failures(self):
        b = {"state": "error", "message": "ошибка", "history": []}
        r = {"state": "ok", "current": "abc", "history": []}
        info = center.overview([{"name": "united_bot", "active": True}],
                               {"tg": {"ok": True}}, b, r)
        self.assertEqual(info["state"], "error")
        self.assertEqual(next(x for x in info["items"] if x["key"] == "backup")["state"], "error")

    def test_restoration_rehearsal_uses_only_temporary_copy(self):
        backup = self.root / "backups"
        day = backup / "2026-11-09"
        day.mkdir(parents=True)
        original = day / "reminders.db"
        with sqlite3.connect(original) as conn:
            conn.execute("CREATE TABLE reminders (id INTEGER PRIMARY KEY, text TEXT)")
            conn.execute("INSERT INTO reminders (text) VALUES ('проверка')")
        unchanged = original.read_bytes()
        result = center.verify_restore_sample(backup_dir=backup)
        self.assertTrue(result["ok"])
        self.assertEqual(original.read_bytes(), unchanged)
        self.assertEqual(result["date"], "2026-11-09")

    def test_restore_rehearsal_rejects_broken_snapshot(self):
        backup = self.root / "backups"
        day = backup / "2026-11-09"
        day.mkdir(parents=True)
        (day / "reminders.db").write_bytes(b"not-a-db")
        self.assertFalse(center.verify_restore_sample(backup_dir=backup)["ok"])

    def test_events_are_structured_and_no_raw_logs(self):
        b = {"history": [{"status": "failed", "finished_at": "2026-11-09T09:00:00+00:00",
                          "error": "secret token"}]}
        r = {"history": []}
        events = center.recent_events(b, r, aiops=self.root / "nonexistent")
        self.assertEqual(len(events), 1)
        self.assertNotIn("secret", str(events))


if __name__ == "__main__":
    unittest.main()
