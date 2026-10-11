import shutil
import subprocess
from pathlib import Path

import pytest


def test_shared_order_browser_workflow():
    node=shutil.which('node')
    if not node:
        pytest.skip('Node.js required for browser tests')
    result=subprocess.run([node,'--test',str(Path(__file__).with_name('test_shared_order.cjs'))],capture_output=True,text=True,timeout=40)
    assert result.returncode==0,result.stdout+result.stderr
