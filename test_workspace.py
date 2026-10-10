"""Run full-document workspace scenarios when the locked JS test dependencies exist."""
import shutil
import subprocess
from pathlib import Path

import pytest


def test_workspace_frontend():
    node = shutil.which('node')
    if not node:
        pytest.skip('Node is not installed')
    root = Path(__file__).parent
    dependencies = subprocess.run([node, '-e', "require('jsdom'); require('fake-indexeddb');"],
                                  cwd=root, capture_output=True, text=True, check=False)
    if dependencies.returncode:
        pytest.skip('Run npm ci to install the locked frontend test dependencies')
    result = subprocess.run([node, '--test', str(root / 'test_workspace.cjs')], cwd=root,
                            capture_output=True, text=True, timeout=120, check=False)
    assert result.returncode == 0, result.stdout + result.stderr
