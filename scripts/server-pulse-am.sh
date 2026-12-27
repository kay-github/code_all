#!/usr/bin/env bash
set -euo pipefail
umask 077
export TZ=Asia/Shanghai GIT_TERMINAL_PROMPT=0
root="$HOME/pulse-am"
cd "$root/repo"
export PATH="$root/venv/bin:$PATH"
day=$(date +%F)
mode=$1
if [[ $mode == --run ]]; then
    if (( $(date +%u) > 5 )); then exit 0; fi
    case "$(date +%H%M)" in
      124[5-9]|125[0-9]) mode=--alert ;;
      114[0-9]|115[0-9]|12[0-3][0-9]|124[0-4]) ;;
      *) exit 0 ;;
    esac
elif [[ $mode != --check ]]; then exit 2; fi
exec 9>"$root/$mode.lock"
flock -n 9 || exit 0
timeout 75 git fetch -q --no-tags origin main
if [[ $mode == --alert ]]; then
    if git show origin/main:tools/market-pulse/data/am/latest.json | python -c 'import json,sys;sys.exit(json.load(sys.stdin)["date"]!=sys.argv[1])' "$day"; then exit 0; fi
    tag="refs/tags/codeall-pulse-am-$day"
    if git ls-remote --exit-code origin "$tag" >/dev/null; then exit 0; fi
    git push origin "origin/main:$tag"
    exit 0
fi
work=$(mktemp -d "$root/tick.XXXXXXXX")
git worktree add --quiet --detach "$work" origin/main
cleanup() {
    if [[ -d "$work/tools/market-pulse/pipeline/data/$day/raw" ]]; then
        mkdir -p "$root/archive/$day"
        cp -R "$work/tools/market-pulse/pipeline/data/$day/raw" "$root/archive/$day/$(date +%H%M%S)"
    fi
    cd "$root/repo"
    if [[ $work == "$root"/tick.* ]]; then git worktree remove --force "$work"; fi
}
trap cleanup EXIT
cd "$work"
if [[ $mode == --check ]]; then
    test -s tools/national-team-etf/data/official_flow.csv
    python -c 'import pandas,akshare,baostock,requests; print("Pulse dependencies OK")'
    python -m unittest discover -s tools/market-pulse/pipeline/scripts -p test_pulse_quality.py
    bash -n scripts/pulse-am.sh
    git push --dry-run origin HEAD:main
else
    timeout -k 10s 13m bash scripts/pulse-am.sh
fi
