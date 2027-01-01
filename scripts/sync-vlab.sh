#!/usr/bin/env bash
set -euo pipefail

upstream=https://github.com/TwinJades/USTC_Study_Materials_Navigation.git
traffic_url=https://twinjades.github.io/USTC_Study_Materials_Navigation/data/repo-traffic.json
base=$(realpath -m -- "$HOME/.local/share/yexi-bookshelf")
repo=$base/repo
releases=$base/releases
service=yexi-bookshelf.service
port=${YEXI_VLAB_PORT:-8080}
max_drop=${YEXI_VLAB_MAX_DROP_PERCENT:-10}
export PATH="$HOME/.local/bin:$PATH"

mkdir -p "$releases" "$base/shared"
exec 9>"$base/sync.lock"
flock -n 9 || exit 0

if [[ ! -d $repo ]]; then git init --quiet --bare "$repo"; fi
for fetch_attempt in 1 2 3; do
  if timeout --kill-after=5s 60s git -C "$repo" fetch --atomic --quiet --no-tags "$upstream" \
    refs/heads/main:refs/heads/main \
    refs/heads/monitoring-data:refs/heads/monitoring-data; then
    break
  else
    fetch_status=$?
  fi
  if (( fetch_attempt == 3 )); then
    printf 'GitHub 拉取连续失败（退出码 %s），保留当前版本。\n' "$fetch_status" >&2
    exit "$fetch_status"
  fi
  printf 'GitHub 拉取第 %s 次失败（退出码 %s），将重试。\n' "$fetch_attempt" "$fetch_status" >&2
  sleep "$((fetch_attempt * 3))"
done
main=$(git -C "$repo" rev-parse 'refs/heads/main^{commit}')
monitor=$(git -C "$repo" rev-parse 'refs/heads/monitoring-data:data/monitoring.json')
if [[ -e $base/current && ! -L $base/current ]]; then
  printf 'current 必须是符号链接。\n' >&2
  exit 1
fi
previous=
if [[ -L $base/current ]]; then previous=$(readlink -f -- "$base/current"); fi

switch_current() {
  ln -sfn "$1" "$staging/current"
  mv -Tf "$staging/current" "$base/current"
}

staging=$(mktemp -d "$releases/.build.XXXXXXXX")
activating=0
cleanup() {
  local status=$?
  if (( activating )); then
    if [[ -n $previous ]]; then
      switch_current "$previous" && systemctl --user restart "$service" || printf '恢复旧版本失败。\n' >&2
    else
      systemctl --user stop "$service" || true
      rm -f -- "$base/current"
    fi
  fi
  rm -rf -- "$staging"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

# 只读取 Pages 的公开仓库计数。快照暂不可用时保留上一版，并继续更新课程站。
traffic=$staging/traffic.local.json
if ! curl --fail --silent --show-error --max-time 8 --output "$traffic" "$traffic_url" ||
  ! node --input-type=module -e '
    import { readFileSync } from "node:fs";
    const s = JSON.parse(readFileSync(process.argv[1], "utf8"));
    const count = (n) => Number.isSafeInteger(n) && n >= 0;
    if (!s || !Number.isFinite(Date.parse(s.collected_at)) ||
      !/^\d{4}-\d{2}-\d{2}$/u.test(s.repo_views_date_utc) ||
      (s.repo_views_yesterday !== null && !count(s.repo_views_yesterday)) ||
      !count(s.repo_views_14d)) process.exitCode = 1;
  ' "$traffic"; then
  printf '仓库访问统计暂不可用；保留上一版快照（如有）。\n' >&2
  traffic=$previous/data/traffic.local.json
  if [[ -z $previous ]]; then traffic=; fi
fi

release=$releases/$main-$monitor
if [[ -n $traffic && -f $traffic ]]; then
  release+=-$(git -C "$repo" hash-object "$traffic")
else
  traffic=
fi
if [[ $release == "$previous" ]]; then
  printf '已部署 %s。\n' "${release##*/}"
  exit 0
fi

if [[ ! -d $release ]]; then
  mkdir "$staging/tree"
  git -C "$repo" archive "$main" | tar -x -C "$staging/tree"
  git -C "$repo" cat-file blob "$monitor" >"$staging/tree/data/monitoring.json"
  if [[ -n $traffic ]]; then cp -- "$traffic" "$staging/tree/data/traffic.local.json"; fi
  if ! (
    cd "$staging/tree" &&
      npm run validate -- --strict-research --require-monitoring &&
      YEXI_SELF_HOSTED=1 npm run build
  ); then
    printf '校验或构建失败，保留旧版本。\n' >&2
    exit 1
  fi
  mv -T "$staging/tree" "$release"
fi

activating=1
switch_current "$release"
systemctl --user restart "$service"
# 发布后冒烟检查：首页、核心资源、课程索引、带 + 课号、Agent 目录与课程计数。
# 任何一项失败都由 cleanup 恢复旧版本并重启服务，不让异常版本继续对外服务。
smoke=$release/scripts/lib/monitor-smoke.mjs
smoke_args=(--origin "http://127.0.0.1:$port" --dist "$release/dist" --max-drop-percent "$max_drop")
if [[ -n $previous && -d $previous/dist ]]; then smoke_args+=(--previous-dist "$previous/dist"); fi
if ! node "$smoke" "${smoke_args[@]}"; then
  printf '新版本未通过冒烟检查，恢复旧版本。\n' >&2
  exit 1
fi
activating=0
printf '已部署 %s。\n' "${release##*/}"

# 仅清理本脚本生成的发布目录，保留当前和上一个版本。
for old in "$releases"/*; do
  [[ $old != "$release" && $old != "$previous" && -d $old && ! -L $old ]] || continue
  [[ ${old##*/} =~ ^[a-f0-9]{40}-[a-f0-9]{40}(-[a-f0-9]{40})?$ ]] || continue
  rm -rf -- "$old"
done
