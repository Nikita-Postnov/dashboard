from pathlib import Path
import shutil
import subprocess

import pytest


def test_fetch_auth():
    if not shutil.which("node"):
        pytest.skip("Node.js is required for client-side checks")
    subprocess.run(["node", "--test", str(Path(__file__).with_suffix(".cjs"))], check=True)
