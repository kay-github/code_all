#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
export TZ=Asia/Shanghai GIT_TERMINAL_PROMPT=0

mode=${1:---run}
case "$mode" in --run|--check|--verify) ;; *) exit 2 ;; esac

remote=git@github-codeall:kay-github/code_all.git
state="$HOME/market-watchdog"
node="$HOME/runtime/node/bin/node"
mkdir -p "$state"
exec 9>"$state/lock"
flock -n 9 || exit 0
cd "$state"

if [[ ! -f dispatch.git/HEAD ]]; then git init --bare --quiet dispatch.git; fi
git --git-dir=dispatch.git config remote.origin.url "$remote"
git --git-dir=dispatch.git config remote.origin.promisor true
git --git-dir=dispatch.git config remote.origin.partialclonefilter blob:none
git --git-dir=dispatch.git fetch --quiet --depth=1 --filter=blob:none origin refs/heads/main
git --git-dir=dispatch.git show FETCH_HEAD:scripts/market-watchdog.mjs > scan.mjs
"$node" scan.mjs --dry-run

if [[ "$mode" == --check ]]; then exit 0; fi
kind=refill
if [[ "$mode" == --verify ]]; then
    kind=verify
elif ! "$node" -e 'process.exit(require("./market-watchdog-report.json").rows.some(row => row.action === "would-dispatch") ? 0 : 1)'; then
    printf 'No eligible recovery jobs\n'
    exit 0
fi

# The tag points to the same main commit used by the probe. It changes no branch,
# and GitHub runs the existing watchdog with its own short-lived Actions token.
tag="refs/tags/codeall-watchdog-$kind-$(date +%Y%m%d-%H%M)"
git --git-dir=dispatch.git push origin "FETCH_HEAD:$tag"
printf 'GitHub trigger: %s\n' "$tag"
