#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
base="${1:-/root/npcore-workspace-probe-20261115}"
file="$base/test_workspace.cjs"
report="$base/regression-sharded-20261115"
mkdir -p "$report"
: > "$report/summary.txt"
exec > >(tee -a "$report/summary.txt") 2>&1
echo "START $(date -Is)"
test -f "$file"
export NODE_PATH="${NODE_PATH:-/root/dashboard/node_modules}"
test -d "$NODE_PATH"
echo "TEST_FILE $file"
echo "NODE_PATH $NODE_PATH"
echo "=== DISCOVER TESTS WITHOUT EXECUTING CALLBACKS ==="
timeout --kill-after=5s 180s node --test --test-name-pattern='^__NPCORE_DISCOVERY_NEVER_MATCH__$' "$file" > "$report/discovery.tap" 2>&1
python3 - "$report" <<'PY'
import pathlib, re, sys
out = pathlib.Path(sys.argv[1])
lines = (out / "discovery.tap").read_text(encoding="utf-8").splitlines()
names = [line[len("# Subtest: "):] for line in lines if line.startswith("# Subtest: ")]
if len(names) != 181 or len(set(names)) != len(names):
    raise SystemExit(f"Unexpected test discovery: total={len(names)}, unique={len(set(names))}; expected 181")
group_size = 46
for index, start in enumerate(range(0, len(names), group_size), 1):
    subset = names[start:start+group_size]
    pattern = "^(?:" + "|".join(re.escape(x) for x in subset) + ")$"
    (out / f"group-{index}.pattern").write_text(pattern, encoding="utf-8")
    (out / f"group-{index}.expected").write_text(str(len(subset)), encoding="ascii")
print(f"DISCOVERED={len(names)} GROUPS={(len(names)+group_size-1)//group_size} SIZE={group_size}", flush=True)
PY
passed_total=0
group_total=0
for pattern_file in "$report"/group-*.pattern; do
    group_total=$((group_total+1))
    expected=$(cat "$report/group-$group_total.expected")
    pattern=$(cat "$pattern_file")
    logfile="$report/group-$group_total.tap"
    echo "=== GROUP $group_total START $(date -Is) EXPECTED=$expected ==="
    result=0
    timeout --kill-after=10s 2400s node --test --test-name-pattern="$pattern" "$file" > "$logfile" 2>&1 || result=$?
    passed=$(awk '/^# pass /{n=$3} END{print n+0}' "$logfile")
    failed=$(awk '/^# fail /{n=$3} END{print n+0}' "$logfile")
    skipped=$(awk '/^# skipped /{n=$3} END{print n+0}' "$logfile")
    echo "GROUP $group_total EXIT=$result PASS=$passed FAIL=$failed SKIP=$skipped EXPECTED=$expected"
    if (( result != 0 || failed != 0 || passed != expected || skipped != 181-expected )); then
        echo "FAILED_GROUP=$group_total"
        grep -E '^not ok |^# (tests|pass|fail|skipped|duration_ms) ' "$logfile" | tail -n 25 || true
        exit 1
    fi
    passed_total=$((passed_total+passed))
done
if (( passed_total != 181 || group_total != 4 )); then
    echo "COVERAGE_ERROR PASS=$passed_total GROUPS=$group_total"
    exit 1
fi
echo "SUCCESS 181 PASS, 0 FAIL, 0 UNTESTED"
echo "END $(date -Is)"
