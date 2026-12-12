#!/bin/bash
# 把主项目最新的 dist 同步进插件 runtime，然后打出 tgz。
# 用法：scripts/pack-plugin.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PLUGIN="$ROOT/packages/dsh-claude-pet"

cd "$ROOT"
npm run build
rsync -a --delete "$ROOT/dist/" "$PLUGIN/runtime/app/dist/"
cp "$ROOT/native/osa.node" "$ROOT/native/screen.node" "$PLUGIN/runtime/app/native/"

cd "$PLUGIN"
[ -d node_modules ] || npm install --omit=dev --ignore-scripts --no-audit --no-fund
npm pack
