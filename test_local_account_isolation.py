"""Run the actual browser storage/chat functions in isolated account contexts."""
from pathlib import Path
import shutil
import subprocess

import pytest


def test_local_account_isolation():
    node = shutil.which('node')
    if not node:
        pytest.skip('Node.js is required for browser storage tests')
    subprocess.run([node, '--test', str(Path(__file__).with_suffix('.cjs'))],
                   check=True, capture_output=True, text=True, timeout=30)
