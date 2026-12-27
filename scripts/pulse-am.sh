#!/usr/bin/env bash
# Run in a disposable worktree (server) or actions/checkout (GitHub).
set -euo pipefail
export TZ=Asia/Shanghai MP_SESSION=am MP_ONLINE=1 PYTHONUNBUFFERED=1
export MP_OUT_DIR="$PWD/tools/market-pulse"
export MP_ROOT="$MP_OUT_DIR/pipeline"
day=$(date +%F)
latest=tools/market-pulse/data/am/latest.json
current() {
  git show "$1:$latest" | python -c 'import json,sys; d=json.load(sys.stdin); sys.exit(not (d["date"]>=sys.argv[1] and d["session"]["key"]=="am"))' "$day"
}
if current HEAD; then echo "Already published $day"; exit 0; fi
if [[ $(date +%u) -gt 5 || $(date +%H%M) < 1135 || $(date +%H%M) > 1259 ]]; then
    echo "Outside morning window"; exit 0
fi
python "$MP_ROOT/scripts/run_daily.py"
python - "$latest" "$day" <<'PY'
import json,sys
from pathlib import Path
p, day = Path(sys.argv[1]),sys.argv[2]
d = json.loads(p.read_text(encoding="utf-8"))
if d["date"] != day or d["session"]["key"] != "am" or d["session"]["is_final"]:
    raise SystemExit("Not a valid morning snapshot")
if json.loads((p.parent/"archive"/(day+".json")).read_text(encoding="utf-8")) != d:
    raise SystemExit("Morning archive mismatch")
PY
git add -- tools/market-pulse/data/am tools/market-pulse/data/index.json tools/market-pulse/pipeline/run_status_am.json
git commit -qm "pulse: morning $day"
for i in 1 2 3; do
    if git fetch -q --no-tags origin main; then
        if current FETCH_HEAD; then echo "Already published by peer"; exit 0; fi
        git rebase FETCH_HEAD
        if git push origin HEAD:main; then exit 0; fi
    fi
    sleep 5
done
exit 1
