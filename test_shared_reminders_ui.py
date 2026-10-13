"""Run DOM interactions for the production shared-reminder dialog."""
import shutil
import subprocess
from pathlib import Path

import pytest


def test_personal_reminder_dialog():
    if not shutil.which('node'):
        pytest.skip('Node.js is required for DOM checks')
    root = Path(__file__).parent
    if not (root / 'node_modules/jsdom').exists():
        pytest.skip('npm install is required for DOM checks')
    result = subprocess.run(['node', '--test', 'test_shared_reminders.cjs', 'test_shared_broadcasts.cjs'], cwd=root,
                            capture_output=True, text=True, timeout=40)
    assert result.returncode == 0, result.stdout + result.stderr
