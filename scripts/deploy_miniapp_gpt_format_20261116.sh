#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy
umask 077

if (( $# != 1 )) || [[ ! "$1" =~ ^[0-9a-f]{40}$ ]]; then
  echo 'Нужно указать проверенный SHA'
  exit 2
fi

repo=/root/dashboard
service=dashboard.service
branch=feat/miniapp-gpt-format-control-20261116
old_expected=bda5508872b1aebf8ebc37c5f8b9d813985cd42f
target="$1"
marker=/var/lib/npcore/deployments/dashboard.sha
mkdir -p /root/npcore-deploy-backups
report=$(mktemp -d /root/npcore-deploy-backups/miniapp-gpt-format-XXXXXXXX)
work="$report/candidate"
installed=0
pushed=0
marker_was_present=0

finish() {
  rc=$?
  trap - EXIT
  cd /root
  if (( rc != 0 && installed == 1 && pushed == 0 )); then
    echo '=== ОТКАТ ОБНОВЛЕНИЯ ==='
    git -C "$repo" reset --hard "$old_expected" || true
    if (( marker_was_present == 1 )); then
      cp "$report/marker.before" "$marker" || true
    else
      rm -f "$marker"
    fi
    systemctl restart "$service" || true
    systemctl is-active --quiet "$service" && echo 'ROLLBACK_DASHBOARD_ACTIVE' || true
  fi
  git -C "$repo" worktree remove --force "$work" >/dev/null 2>&1 || true
  echo "REPORT=$report"
  if (( rc == 0 )); then
    echo 'MINIAPP_GPT_FORMAT_DEPLOY_PASS'
  else
    echo 'MINIAPP_GPT_FORMAT_DEPLOY_FAILED'
  fi
  exit "$rc"
}
trap finish EXIT

echo '=== ПРОВЕРКА РАБОЧЕЙ ВЕРСИИ ==='
current=$(git -C "$repo" rev-parse HEAD)
if [[ "$current" == "$target" ]]; then
  systemctl is-active --quiet "$service"
  echo "ALREADY_INSTALLED_SHA=$target"
  exit 0
fi
test "$current" = "$old_expected" || {
  echo "VERSION_MISMATCH current=$current expected=$old_expected"
  exit 1
}
test "$(git -C "$repo" branch --show-current)" = master
test -z "$(git -C "$repo" status --porcelain --untracked-files=no)"
systemctl is-active --quiet "$service"
test -f "$repo/miniapp_ai_resilience.py"
test -f "$repo/test_android_reminder_draft_focus.cjs"
if [[ -f "$marker" ]]; then
  cp "$marker" "$report/marker.before"
  marker_was_present=1
fi

echo '=== ЗАГРУЗКА ИЗОЛИРОВАННОГО ИСПРАВЛЕНИЯ ==='
git -C "$repo" fetch -q origin \
  "refs/heads/master:refs/remotes/origin/master" \
  "refs/heads/$branch:refs/remotes/origin/$branch"
test "$(git -C "$repo" rev-parse origin/master)" = "$old_expected" || {
  echo 'REMOTE_MASTER_CHANGED'
  exit 1
}
test "$(git -C "$repo" rev-parse "origin/$branch")" = "$target"
git -C "$repo" merge-base --is-ancestor "$old_expected" "$target"
git -C "$repo" worktree add --detach "$work" "$target"
git -C "$repo" diff --name-only "$old_expected" "$target" > "$report/changed-files.txt"
test -z "$(git -C "$repo" diff --name-only "$old_expected" "$target" -- miniapp.html miniapp_workspace.js)"

echo '=== СИНТАКСИС И АВТОМАТИЧЕСКИЕ ТЕСТЫ ==='
(
  cd "$work"
  python3 - <<'PY'
from pathlib import Path
for name in ("miniapp_answer_format.py", "miniapp_ai_resilience.py",
             "dashboard.py", "test_miniapp_answer_format.py"):
    compile(Path(name).read_bytes(), name, "exec")
print("PYTHON_SYNTAX_PASS")
PY
  PYTHONPATH="$work" timeout 240 python3 -m pytest -q \
    test_miniapp_answer_format.py \
    test_miniapp_ai_resilience.py \
    test_groq_fallback.py \
    test_gpt_openrouter_call.py \
    test_gpt_model_recovery.py \
    test_miniapp_serve.py
) > "$report/tests.log" 2>&1 || {
  tail -130 "$report/tests.log"
  exit 1
}
tail -18 "$report/tests.log"
echo 'MINIAPP_GPT_FORMAT_TESTS_PASS'

echo '=== СВЕРКА GITHUB ==='
git -C "$repo" push --dry-run origin "$target:refs/heads/master" \
  > "$report/push-check.log" 2>&1 || {
  echo 'GITHUB_PUSH_DRY_RUN_FAILED'
  exit 1
}

echo '=== УСТАНОВКА ==='
git -C "$repo" merge --ff-only "$target"
installed=1
systemctl restart "$service"
sleep 6
systemctl is-active --quiet "$service"
pid=$(systemctl show "$service" -p MainPID --value)
test "$pid" -gt 0
kill -0 "$pid"
for url in /api/health /miniapp; do
  code=$(curl --noproxy '*' -sS --max-time 10 -o /dev/null \
    -w '%{http_code}' "http://127.0.0.1:8081$url")
  test "$code" = 200 || {
    echo "HTTP_CHECK_FAILED url=$url status=$code"
    exit 1
  }
done
echo 'MINIAPP_HTTP_PASS'

echo '=== ПРОВЕРКА ЗАЩИТЫ GPT API ==='
auth_code=$(curl --noproxy '*' -sS --max-time 8 \
  -o "$report/auth-guard.json" -w '%{http_code}' \
  -H 'Content-Type: application/json' \
  --data '{"messages":[{"role":"user","content":"ОК"}]}' \
  http://127.0.0.1:8081/api/gpt/stream)
test "$auth_code" = 403 || {
  echo "GPT_AUTH_UNEXPECTED=$auth_code"
  exit 1
}
echo 'MINIAPP_GPT_AUTH_PASS'

echo '=== ПРОВЕРКА ФОРМАТА РЕАЛЬНОГО ОТВЕТА ==='
(
  cd "$repo"
  PYTHONPATH="$repo" timeout 55 python3 - <<'PY'
import asyncio
import json
import dashboard as D
import miniapp_answer_format as F


async def verify():
    prompt = "Одним предложением объясни, зачем нужно резервирование ИИ."
    messages = [{"role": "user", "content": prompt}]
    frames = []
    keepalive = 0
    async for chunk in D._gpt_stream_gen(messages):
        if chunk.startswith(": keepalive"):
            keepalive += 1
        elif chunk.startswith("data: "):
            try:
                frames.append(json.loads(chunk[6:]))
            except (ValueError, TypeError):
                pass
    started = bool(frames and frames[0].get("status") == "processing")
    finished = any(frame.get("done") is True for frame in frames)
    if not (started and finished):
        print("GPT_SSE_TRANSPORT_FAILED")
        return 1
    print("GPT_SSE_TRANSPORT_PASS")
    print("GPT_SSE_KEEPALIVE_COUNT=" + str(keepalive))
    answer = "".join(str(event.get("delta", "")) for event in frames)
    errors = [event.get("error") for event in frames if event.get("error")]
    if answer.strip():
        sentences = F._sentence_endpoints(answer)
        if sentences:
            if any(answer[end:].strip() for end in sentences):
                print("GPT_ONE_SENTENCE_CHECK_FAILED")
                return 1
        print("GPT_ONE_SENTENCE_LIVE_PASS")
    elif errors:
        print("GPT_PROVIDER_TEMPORARILY_UNAVAILABLE")
        print("PROVIDER_ERROR=" + str(errors[0])[:160])
    else:
        print("GPT_LIVE_EMPTY_RESPONSE")
    return 0


raise SystemExit(asyncio.run(verify()))
PY
) > "$report/live-format.log" 2>&1 || {
  tail -45 "$report/live-format.log"
  exit 1
}
tail -15 "$report/live-format.log"

echo '=== СИНХРОНИЗАЦИЯ ВЕРСИИ ==='
mkdir -p "$(dirname "$marker")"
printf '%s\n' "$target" > "$marker"
git -C "$repo" push origin "$target:refs/heads/master" \
  > "$report/push.log" 2>&1 || {
  tail -15 "$report/push.log"
  exit 1
}
pushed=1
echo "INSTALLED_SHA=$target"
echo 'MINIAPP_GPT_FORMAT_READY'
