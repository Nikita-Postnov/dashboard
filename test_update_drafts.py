import pathlib
import shutil
import subprocess

import pytest


def test_update_preserves_unsaved_drafts():
    node = shutil.which("node")
    if node is None:
        pytest.skip("Node.js is required for MiniApp interaction tests")
    test_path = pathlib.Path(__file__).with_suffix(".cjs")
    result = subprocess.run(
        [node, "--test", str(test_path)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=30,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr
