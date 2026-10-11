"""Actual receipt browser functions, including isolation and uncertain delivery."""
from pathlib import Path
import shutil
import subprocess

import pytest


def test_receipt_browser_workflow():
    node = shutil.which('node')
    if not node:
        pytest.skip('Node.js is required for browser workflow tests')
    result = subprocess.run([node, '--test', str(Path(__file__).with_name('test_receipt_expenses.cjs'))],
                            capture_output=True, text=True, timeout=40)
    assert result.returncode == 0, result.stdout + result.stderr
