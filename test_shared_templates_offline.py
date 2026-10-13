import json
import re
import shutil
import subprocess
from pathlib import Path
import pytest
import shared_templates as T


def test_bundled_presets_match_server_catalog():
    html=Path(__file__).with_name('miniapp.html').read_text()
    match=re.search(r'// SHARED-PRESETS:START\s+var localPresets=(.*?);\s+// SHARED-PRESETS:END',html,re.S)
    assert match and json.loads(match[1])==T.preset_catalog()


def test_first_offline_opening_personal_cache_and_visible_drafts():
    node=shutil.which('node')
    if not node:pytest.skip('Node.js required')
    root=Path(__file__).parent
    result=subprocess.run([node,'--test',str(root/'test_shared_templates_offline.cjs')],cwd=root,capture_output=True,text=True,timeout=60)
    assert result.returncode==0,result.stdout+result.stderr
