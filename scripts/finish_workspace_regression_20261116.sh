#!/usr/bin/env bash
# Постнов Никита
# Продолжение регрессии после исправления теста 109 без повторного запуска успешных групп.
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
base=/root/npcore-workspace-probe-20261115
report="$base/regression-remaining-20261115"
previous="$base/regression-sharded-20261115"
targeted="$base/focus109-probe.log"
file="$base/test_workspace.cjs"
out="$report/final-20261116"
mkdir -p "$out"
exec > >(tee -a "$out/summary.txt") 2>&1
echo "START $(date -Is)"
test -s "$file"
test -s "$report/group-2.tap"
test -s "$report/group-3.tap"
test -s "$previous/group-1.tap"
test -s "$base/today-probe.log"
test -s "$previous/group-4.pattern"
test "$(cat "$previous/group-4.expected")" = 43
test -d /root/dashboard/node_modules
export NODE_PATH=/root/dashboard/node_modules

# Постнов Никита
# Подтверждаем исходные 137 успешных тестов и ровно одну ошибку №109.
awk '/^# pass /{p=$3} /^# fail /{f=$3} /^# skipped /{s=$3} END {exit !(p==43 && f==3 && s==135)}' "$previous/group-1.tap"
awk '/^# pass /{p=$3} /^# fail /{f=$3} /^# skipped /{s=$3} END {exit !(p==3 && f==0 && s==178)}' "$base/today-probe.log"
awk '/^# pass /{p=$3} /^# fail /{f=$3} /^# skipped /{s=$3} END {exit !(p==46 && f==0 && s==135)}' "$report/group-2.tap"
awk '/^# pass /{p=$3} /^# fail /{f=$3} /^# skipped /{s=$3} END {exit !(p==45 && f==1 && s==135)}' "$report/group-3.tap"
test "$(grep -c '^not ok ' "$report/group-3.tap")" = 1
grep -q '^not ok 109 - existing notes and purchases receive focus' "$report/group-3.tap"
echo "PREVIOUS_VERIFIED_PASS=137; GROUP_3_FAIL_109_ONLY=YES"

# Постнов Никита
# Дожидаемся TAP-итога уже запущенного отдельного теста.
for ((i=0;i<250;i++)); do
    if [ -f "$targeted" ] && grep -q '^# tests 181$' "$targeted"; then break; fi
    sleep 3
done
if [ ! -f "$targeted" ] || ! grep -q '^# tests 181$' "$targeted"; then
    echo 'TARGETED_109_MISSING_SUMMARY'
    if [ -f "$targeted" ]; then tail -n 30 "$targeted"; fi
    exit 1
fi
awk '/^# pass /{p=$3} /^# fail /{f=$3} /^# skipped /{s=$3} END {exit !(p==1 && f==0 && s==180)}' "$targeted" || {
    echo 'TARGETED_109_NOT_PASS'
    grep -E '^not ok |^# (tests|pass|fail|skipped|duration_ms) ' "$targeted" | tail -n 25 || true
    exit 1
}
grep -q '^ok 109 - existing notes and purchases receive focus' "$targeted"
echo 'TARGETED_109=PASS'
echo 'VERIFIED_PASS_BEFORE_GROUP_4=138'

# Постнов Никита
# Запускаем только непроверенную четвёртую группу, сохраняя рабочие службы NPCore.
pattern=$(cat "$previous/group-4.pattern")
echo "GROUP_4_START $(date -Is) EXPECTED=43"
result=0
timeout --kill-after=10s 3600s node --test --test-name-pattern="$pattern" "$file" > "$out/group-4.tap" 2>&1 || result=$?
passed=$(awk '/^# pass /{n=$3} END{print n+0}' "$out/group-4.tap")
failed=$(awk '/^# fail /{n=$3} END{print n+0}' "$out/group-4.tap")
skipped=$(awk '/^# skipped /{n=$3} END{print n+0}' "$out/group-4.tap")
echo "GROUP_4 EXIT=$result PASS=$passed FAIL=$failed SKIP=$skipped EXPECTED=43"
if (( result != 0 || passed != 43 || failed != 0 || skipped != 138 )); then
    echo 'FAILED_GROUP=4'
    grep -E '^not ok |^# (tests|pass|fail|skipped|duration_ms) ' "$out/group-4.tap" | tail -n 35 || true
    exit 1
fi
echo 'SUCCESS VERIFIED 181 PASS, 0 FAIL, 0 UNTESTED (GROUP1=43+3; GROUP2=46; GROUP3=45+1; GROUP4=43)'
echo "END $(date -Is)"
