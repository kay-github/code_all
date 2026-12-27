#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
export TZ=Asia/Shanghai GIT_TERMINAL_PROMPT=0
mode=${1:---run}
case "$mode" in --run|--check) ;; *) exit 2 ;; esac
root="$HOME/intraday"
mkdir -p "$root/archive"
cd "$root"
exec 9>run.lock
flock -n 9 || exit 0
remote=git@github-codeall:kay-github/code_all.git
day=$(date +%F)
clock() { date +%H%M; }
# An out-of-window manual start is always a read-only preflight.
if (( $(date +%u) > 5 )) || [[ $(clock) < 1410 || $(clock) > 1455 ]]; then mode=--check; fi
echo "$(date -Is) ETF intraday $mode"
if [[ ! -d repo/.git ]]; then
    git clone --quiet --filter=blob:none --sparse --depth=12 --single-branch --branch main "$remote" repo
fi
cd repo
git sparse-checkout set --no-cone '/scripts/market-cloud-update.py' '/apps/national-team-etf/' \
    '/tools/national-team-etf/data/latest.json' '/tools/national-team-etf/data/release.json' \
    '/tools/national-team-etf/data/intraday/' '/tools/national-team-etf/data/postclose/'
sync_main() { timeout -k 3s 40s git fetch -q --no-tags origin main; }
prepare() {
    work=$(mktemp -d "$root/tick.XXXXXXXX")
    git worktree add --quiet --detach "$work" origin/main
    echo "Prepared $(git -C "$work" rev-parse --short HEAD)"
}
cleanup() {
    if [[ -n ${work:-} && $work == "$root"/tick.* ]]; then
        git worktree remove --force "$work"
        work=''
    fi
}
trap cleanup EXIT
if [[ $mode == --check ]]; then
    sync_main
    prepare
    (cd "$work"
    python3 -u -X utf8 - <<'PY'
import runpy, sys
from pathlib import Path
sys.path.insert(0,str(Path('apps/national-team-etf').resolve()))
m=runpy.run_path('scripts/market-cloud-update.py')
m['seed_etf']()
from intraday import fetch_snapshot, etf_pairs, core_codes, session_state
from v2_pulse5 import fetch
from v2_common import CORE
r,_=fetch_snapshot(etf_pairs(core_codes()))
d=m['release'](m['ETF'])['business_date']
bars=fetch(d)
if set(r)!=CORE or set(bars.get(d,{}))!=CORE:
    raise RuntimeError('Incomplete quote or five-minute feed')
print('Preflight OK',session_state(),d,'quotes',len(r),'five-minute series',len(bars[d]))
PY
    git diff --exit-code --quiet HEAD)
    exit 0
fi

# Stage the two rounds separately. Late starts take the next available frame.
wait_until() {
    while [[ $(clock) < $1 ]]; do
        [[ $(date +%F) == "$day" ]] || exit 1
        sleep 1
    done
}
last=1
for slot in 1416 1421 1427 1436 1441 1447 1452; do
    if [[ $slot == 1436 ]]; then last=1; fi
    if [[ $last == 0 ]]; then continue; fi
    if [[ $slot < 1436 && $(clock) > 1434 ]]; then continue; fi
    if [[ $slot == 1436 ]]; then wait_until 1431; fi
    # A temporary GitHub outage must not block local capture.
    sync_main || echo 'Fetch unavailable, trying cached main'
    prepare
    wait_until "$slot"
    [[ $(date +%F) == "$day" && $(clock) < 1457 ]] || exit 1
    echo "$(date -Is) collecting for $slot"
    last=0
    (cd "$work" && timeout -k 5s 175s python3 -u -X utf8 scripts/market-cloud-update.py etf-intraday) || last=$?
    raw="$work/apps/national-team-etf/data/intraday"
    if [[ -d "$raw/$day" ]]; then
        dest="$root/archive/$day/$(date +%H%M%S)-$slot"
        mkdir -p "$dest"
        cp -R "$raw/$day" "$dest/raw"
        for file in "$raw/latest.json" "$work/apps/national-team-etf/cloud-state/intraday-latest.json" "$work/tools/national-team-etf/data/intraday/pulse5.json"; do
            if [[ -f $file ]]; then cp "$file" "$dest/"; fi
        done
    fi
    cleanup
    echo "$(date -Is) slot=$slot exit=$last"
done
# Keep the supervisor alive through the final recovery trigger.
if [[ $last == 0 ]]; then wait_until 1451; fi
exit "$last"
