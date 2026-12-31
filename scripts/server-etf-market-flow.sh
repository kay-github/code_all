#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
export TZ=Asia/Shanghai GIT_TERMINAL_PROMPT=0

mode=${1:---run}
case "$mode" in --run|--check) ;; *) exit 2 ;; esac

mkdir -p "$HOME/etf-market-flow"
cd "$HOME/etf-market-flow"
exec 9>lock
flock -n 9 || exit 0
if [[ ! -f dispatch.git/HEAD ]]; then git init --bare --quiet dispatch.git; fi
export GIT_DIR="$PWD/dispatch.git"
git config remote.origin.url git@github-codeall:kay-github/code_all.git
git config remote.origin.promisor true
git config remote.origin.partialclonefilter blob:none
git fetch --quiet --depth=1 --filter=blob:none origin refs/heads/main
tag="refs/tags/codeall-etf-flow-$(date +%Y%m%d)"
git show FETCH_HEAD:.github/workflows/etf-market-flow.yml | grep -F 'codeall-etf-flow-*' >/dev/null
printf 'ETF market flow %s %s %s\n' "$mode" "$tag" "$(git rev-parse --short FETCH_HEAD)"
if [[ "$mode" == --check ]]; then exit 0; fi
if [[ -n "$(git ls-remote --refs origin "$tag")" ]]; then
    printf 'Already triggered today\n'
    exit 0
fi
git push origin "FETCH_HEAD:$tag"
