#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
base="${1:-/root/npcore-workspace-probe-20261115}"
file="$base/test_workspace.cjs"
previous="$base/regression-sharded-20261115"
report="$base/regression-remaining-20261115"
mkdir -p "$report"
: > "$report/summary.txt"
exec > >(tee -a "$report/summary.txt") 2>&1
echo "START $(date -Is)"
test -f "$file"
export NODE_PATH="${NODE_PATH:-/root/dashboard/node_modules}"
test -d "$NODE_PATH"
echo "=== VERIFY FINISHED FIRST GROUP AND TARGETED RETEST ==="
awk '/^# pass /{p=$3} /^# fail /{f=$3} /^# skipped /{s=$3} END{exit !(p==43 && f==3 && s==135)}' "$previous/group-1.tap"
grep -q '^not ok 39 - today blocks can be hidden' "$previous/group-1.tap"
grep -q '^not ok 40 - unchanged workspace preferences' "$previous/group-1.tap"
grep -q '^not ok 41 - offline today settings stay' "$previous/group-1.tap"
awk '/^# pass /{p=$3} /^# fail /{f=$3} /^# skipped /{s=$3} END{exit !(p==3 && f==0 && s==178)}' "$base/today-probe.log"
for i in 39 40 41; do grep -q "^ok $i - " "$base/today-probe.log"; done
for i in 2 3 4; do test -s "$previous/group-$i.pattern"; test -s "$previous/group-$i.expected"; done
echo "VERIFIED GROUP_1=43_PASS_3_RETESTED PASS=46 FAIL=0"
echo "=== DISCOVER CURRENT TEST COUNT ==="
timeout --kill-after=5s 240s node --test --test-name-pattern='^__NPCORE_DISCOVERY_NEVER_MATCH__$' "$file" > "$report/discovery.tap" 2>&1
awk '/^# tests /{n=$3} END{exit !(n==181)}' "$report/discovery.tap"
echo "DISCOVERED=181; ORIGINAL GROUP PATTERNS RETAINED"
passed_total=46
for i in 2 3 4; do
  expected=$(cat "$previous/group-$i.expected")
  case "$i:$expected" in 2:46|3:46|4:43) ;; *) echo "INCORRECT_GROUP_SIZE $i:$expected"; exit 1;; esac
  pattern=$(cat "$previous/group-$i.pattern")
  logfile="$report/group-$i.tap"
  echo "=== GROUP $i START $(date -Is) EXPECTED=$expected ==="
  result=0
  timeout --kill-after=10s 3600s node --test --test-name-pattern="$pattern" "$file" > "$logfile" 2>&1 || result=$?
  passed=$(awk '/^# pass /{n=$3} END{print n+0}' "$logfile")
  failed=$(awk '/^# fail /{n=$3} END{print n+0}' "$logfile")
  skipped=$(awk '/^# skipped /{n=$3} END{print n+0}' "$logfile")
  echo "GROUP $i EXIT=$result PASS=$passed FAIL=$failed SKIP=$skipped EXPECTED=$expected"
  if (( result != 0 || failed != 0 || passed != expected || skipped != 181-expected )); then
    echo "FAILED_GROUP=$i"
    grep -E '^not ok |^# (tests|pass|fail|skipped|duration_ms) ' "$logfile" | tail -n 25 || true
    exit 1
  fi
  passed_total=$((passed_total+passed))
done
if (( passed_total != 181 )); then
  echo "COVERAGE_ERROR VERIFIED_PASS=$passed_total"
  exit 1
fi
echo "SUCCESS VERIFIED 181 PASS, 0 FAIL, 0 UNTESTED (GROUP_1=43+3 TARGETED RETEST)"
echo "END $(date -Is)"
