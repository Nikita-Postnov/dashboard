"""Draft recovery and shared-item movement through the real frontend modules."""
import shutil
import subprocess
from pathlib import Path

import pytest


def test_colleague_drafts_and_shared_item_order():
    node = shutil.which('node')
    if not node:
        pytest.skip('Node.js required for frontend tests')
    root = Path(__file__).parent
    deps = subprocess.run([node, '-e', "require('jsdom'); require('fake-indexeddb');"], cwd=root,
                          capture_output=True, text=True, timeout=15)
    if deps.returncode:
        pytest.skip('Run npm ci to install the locked frontend test dependencies')
    result = subprocess.run([node, '--test', str(root / 'test_colleague_drafts.cjs'),
                             str(root / 'test_shared_item_order.cjs')], cwd=root,
                            capture_output=True, text=True, timeout=60)
    assert result.returncode == 0, result.stdout + result.stderr
