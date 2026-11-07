#!/usr/bin/env bash
set -Eeuo pipefail

umask 077

repo=/root/dashboard
branch=audit/all-records-crud-20261107
target=/root/npcore-audit-deps

if [[ "$(id -u)" != "0" ]]; then
    echo "ОШИБКА: нужны права root"
    exit 2
fi
if [[ ! -d "$repo/.git" ]]; then
    echo "ОШИБКА: репозиторий NPCore не найден"
    exit 2
fi
if pgrep -af '[/]usr/bin/python3 .*audit_records_worker.py' >/dev/null; then
    echo "ПОДГОТОВКА ОТМЕНЕНА: аудит ещё выполняется"
    exit 2
fi
if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
    echo "ОШИБКА: необходимы установленные Node.js и npm. Системные пакеты скрипт не меняет."
    exit 2
fi
if ! command -v timeout >/dev/null 2>&1; then
    echo "ОШИБКА: утилита timeout не найдена"
    exit 2
fi

echo "=== ПРОВЕРКА ФИКСИРОВАННОГО PACKAGE-LOCK ==="
git -C "$repo" fetch --no-tags origin "$branch"
sha=$(git -C "$repo" rev-parse FETCH_HEAD)
if [[ -e "$target" ]]; then
    if [[ -f "$target/ready.json" && -d "$target/node_modules/jsdom" && -d "$target/node_modules/fake-indexeddb" && -d "$target/pydeps/pyflakes" ]] && /usr/bin/python3 - "$target/ready.json" "$sha" "$repo" <<'PY'
import hashlib
import json
import pathlib
import subprocess
import sys
ready, ref, repo = pathlib.Path(sys.argv[1]), sys.argv[2], sys.argv[3]
result = json.loads(ready.read_text(encoding="utf-8"))
locked = subprocess.check_output(["git", "-C", repo, "show", ref + ":package-lock.json"])
sys.exit(0 if result.get("lock_sha256") == hashlib.sha256(locked).hexdigest() else 1)
PY
    then
        echo "Зависимости уже подготовлены: $target"
        exit 0
    fi
    echo "ОШИБКА: каталог $target уже существует, но его версия или содержимое не подтверждены"
    echo "Существующие файлы оставлены без изменений"
    exit 2
fi

work=$(mktemp -d /root/npcore-audit-deps.build.XXXXXX)
cleanup() {
    if [[ -n "${work:-}" && -d "$work" ]]; then
        rm -rf -- "$work"
    fi
}
trap cleanup EXIT
git -C "$repo" show "$sha:package.json" > "$work/package.json"
git -C "$repo" show "$sha:package-lock.json" > "$work/package-lock.json"

echo "=== NODE.JS: ТОЛЬКО ЗАВИСИМОСТИ ТЕСТОВ ==="
echo "Установка только в $work, без npm-скриптов, из зафиксированного lock-файла."
timeout 300s npm ci --prefix "$work" \
    --ignore-scripts --no-audit --no-fund --no-progress \
    --cache "$work/.npm-cache"

echo "=== PYTHON: PYFLAKES В ОТДЕЛЬНОМ КАТАЛОГЕ ==="
python=/usr/bin/python3
if ! "$python" -m pip --version >/dev/null 2>&1; then
    "$python" -m venv "$work/pip-venv"
    python="$work/pip-venv/bin/python"
fi
timeout 180s "$python" -m pip install \
    --disable-pip-version-check --no-deps \
    --target "$work/pydeps" \
    'pyflakes==3.3.2'

echo "=== ПРОВЕРКА ЗАВИСИМОСТЕЙ ==="
NODE_PATH="$work/node_modules" node -e "require('jsdom'); require('fake-indexeddb'); console.log('Node.js: OK')"
PYTHONPATH="$work/pydeps" /usr/bin/python3 -m pyflakes --version
/usr/bin/python3 - "$work" "$sha" <<'PY'
import hashlib
import json
import pathlib
import sys
from datetime import datetime, timezone
folder = pathlib.Path(sys.argv[1])
data = {
    "lock_sha256": hashlib.sha256((folder / "package-lock.json").read_bytes()).hexdigest(),
    "reference_commit": sys.argv[2],
    "pyflakes": "3.3.2",
    "created_at": datetime.now(timezone.utc).isoformat(),
}
(folder / "ready.json").write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
PY

mv -- "$work" "$target"
work=""
chmod 700 "$target"
echo "=== ЗАВИСИМОСТИ ПОДГОТОВЛЕНЫ ==="
echo "ПУТЬ: $target"
echo "Рабочий NPCore не менялся"
git -C "$repo" rev-parse --short HEAD
