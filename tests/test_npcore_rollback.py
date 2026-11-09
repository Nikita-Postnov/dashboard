"""Проверки контроля отката Dashboard без перезапуска systemd."""
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import npcore_rollback as rb


class RollbackTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.repo = self.root / "dashboard"
        self.repo.mkdir()
        self.deploy = self.root / "deploy"
        self.deploy.mkdir()

        def git(*argv):
            return subprocess.check_output(["git", "-C", str(self.repo), *argv], text=True).strip()

        self.git = git
        self.git("init", "-q")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "user.name", "Test")
        (self.repo / "dashboard.py").write_text("print('old')\n")
        self.git("add", "dashboard.py")
        self.git("commit", "-qm", "old")
        self.old = self.git("rev-parse", "HEAD")
        (self.repo / "archive_backup_scheduler.py").write_text("print('scheduler')\n")
        (self.repo / "dashboard.py").write_text("print('new')\n")
        self.git("add", ".")
        self.git("commit", "-qm", "new")
        self.new = self.git("rev-parse", "HEAD")
        (self.deploy / "dashboard-before-test.sha").write_text(self.old)
        (self.deploy / "dashboard.sha").write_text(self.new)

    def fake_system(self, *args, timeout=12):
        if args[0] == "systemctl":
            return 0, ""
        if args[0] == "crontab":
            return 0, "* * * * * /root/dashboard/archive_backup_scheduler.py"
        result = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
        return result.returncode, result.stdout.strip()

    @patch.object(rb.os, "geteuid", return_value=0)
    def test_refuses_rollback_that_would_break_archive_cron(self, _):
        with patch.object(rb, "run_command", side_effect=self.fake_system):
            with self.assertRaisesRegex(RuntimeError, "планировщик"):
                rb.validate(self.old, self.repo, self.deploy)
        self.assertEqual(self.git("rev-parse", "HEAD"), self.new)

    @patch.object(rb.os, "geteuid", return_value=0)
    def test_accepts_compatible_previous_version(self, _):
        # New checkpoint contains the scheduler; a newer commit may be rolled back to it.
        compatible = self.new
        (self.repo / "dashboard.py").write_text("print('newer')\n")
        self.git("add", ".")
        self.git("commit", "-qm", "newer")
        newest = self.git("rev-parse", "HEAD")
        (self.deploy / "dashboard-before-test.sha").write_text(compatible)
        (self.deploy / "dashboard.sha").write_text(newest)
        with patch.object(rb, "run_command", side_effect=self.fake_system):
            self.assertEqual(rb.validate(compatible, self.repo, self.deploy), newest)

    @patch.object(rb.os, "geteuid", return_value=0)
    def test_refuses_dirty_tree(self, _):
        (self.repo / "dashboard.py").write_text("dirty\n")
        with patch.object(rb, "run_command", side_effect=self.fake_system):
            with self.assertRaisesRegex(RuntimeError, "незакоммиченные"):
                rb.validate(self.old, self.repo, self.deploy)

    @patch.object(rb.os, "geteuid", return_value=0)
    def test_refuses_unknown_checkpoint(self, _):
        (self.deploy / "dashboard-before-test.sha").unlink()
        with patch.object(rb, "run_command", side_effect=self.fake_system):
            with self.assertRaises(RuntimeError):
                rb.validate(self.old, self.repo, self.deploy)

    def test_short_sha_cannot_be_used(self):
        with self.assertRaises(ValueError):
            rb.validate(self.old[:8], self.repo, self.deploy)


if __name__ == "__main__":
    unittest.main()
