"""Run full-document workspace scenarios when the locked JS test dependencies exist."""
import shutil
import json
import re
import subprocess
import os
import time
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
    # Discover registered cases without running their callbacks, including generated names.
    discovery = """
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const names=[],file=process.argv[1];
vm.runInNewContext(fs.readFileSync(file,'utf8'),{
 require: name=>name==='node:test'?(name)=>names.push(name):require(name),
 __dirname:path.dirname(file),setTimeout,clearTimeout,console
},{filename:file,timeout:10000});
process.stdout.write(JSON.stringify(names));
"""
    found = subprocess.run([node, '-e', discovery, str(root / 'test_workspace.cjs')],
                           cwd=root, capture_output=True, text=True, timeout=30, check=False)
    assert found.returncode == 0, found.stdout + found.stderr
    names = json.loads(found.stdout)
    assert names and len(names) == len(set(names)), 'Workspace cases must have unique names'
    # A fresh process per batch bounds accumulated JSDOM memory on the VPS.
    # Retain a deadline for each batch and verify every discovered case actually passed.
    batch_size = 8
    total_batches = (len(names) + batch_size - 1) // batch_size
    print(f"Workspace: {len(names)} JS-тестов, {total_batches} пакетов", flush=True)
    for offset in range(0, len(names), batch_size):
        batch_number = offset // batch_size + 1
        batch_started = time.monotonic()
        print(
            f"Workspace: пакет {batch_number}/{total_batches}, "
            f"тесты {offset + 1}-{min(offset + batch_size, len(names))}, запуск",
            flush=True,
        )
        batch = names[offset:offset + batch_size]
        #НП: Оставляем CSS для проверок оформления и геометрии.
        css_required = any(
            name in ('My Today screen saves from a separate full-width final button below the compact option', 'ordinary desktop focus keeps modal geometry stable and stale scrolling is ignored')
            for name in batch
        )
        environment = os.environ.copy()
        # Функциональные сценарии запускаются без тяжёлой таблицы стилей:
        # отрисовку CSS отдельно проверяют два профильных сценария.
        if not css_required:
            environment["NP_WORKSPACE_FAST"] = "1"
        else:
            environment.pop("NP_WORKSPACE_FAST", None)
        environment.pop("NP_BENCH_NO_CSS", None)
        pattern = '^(?:' + '|'.join(re.escape(name) for name in batch) + ')$'
        try:
            result = subprocess.run(
                [node, '--test', '--test-reporter=tap', '--test-name-pattern', pattern,
                 str(root / 'test_workspace.cjs')],
                cwd=root, capture_output=True, text=True, timeout=240,
                check=False, env=environment)
        except subprocess.TimeoutExpired as error:
            output = (error.stdout or b'') + (error.stderr or b'')
            pytest.fail('Workspace batch ' + str(batch_number) +
                        ' timed out after 240 seconds. Last output:\n' +
                        output.decode('utf-8', errors='replace')[-12000:])
        output = result.stdout + result.stderr
        assert result.returncode == 0, output
        passed = re.search(r'^# pass (\d+)\s*$', result.stdout, re.MULTILINE)
        assert passed and int(passed.group(1)) == len(batch), output
        print(
            f"Workspace: пакет {batch_number}/{total_batches} готов, "
            f"{len(batch)} тестов, "
            f"{time.monotonic() - batch_started:.1f} с",
            flush=True,
        )
