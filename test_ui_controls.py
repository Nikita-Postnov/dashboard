"""Unified controls, record gallery navigation and spell verdict presentation."""
import shutil
import subprocess
from pathlib import Path

import pytest


def test_controls_gallery_and_spell_frontend():
    node = shutil.which('node')
    if not node:
        pytest.skip('Node.js required for frontend tests')
    root = Path(__file__).parent
    dependencies = subprocess.run([node, '-e', "require('jsdom');"], cwd=root,
                                  capture_output=True, text=True, timeout=15)
    if dependencies.returncode:
        pytest.skip('Run npm ci to install the locked frontend test dependencies')
    result = subprocess.run([node, '--test', str(root / 'test_miniapp_controls.cjs'),
                             str(root / 'test_record_gallery.cjs'), str(root / 'test_spell_verdicts.cjs'),
                             str(root / 'test_button_layout.cjs')],
                            cwd=root, capture_output=True, text=True, timeout=120)
    assert result.returncode == 0, result.stdout + result.stderr
