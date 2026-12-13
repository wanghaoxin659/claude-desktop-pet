#!/bin/bash
# 把主项目最新的 dist 同步进插件 runtime，然后打出 tgz。
# 用法：scripts/pack-plugin.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PLUGIN="$ROOT/packages/dsh-claude-desktop-pet"

cd "$ROOT"
npm run build
rsync -a --delete "$ROOT/dist/" "$PLUGIN/runtime/app/dist/"
cp "$ROOT/native/osa.node" "$ROOT/native/screen.node" "$PLUGIN/runtime/app/native/"

# 瘦身：用 VP9-alpha WebM 替换 266MB 的 WebP 精灵图（插件版专用，不动软件版 dist）
WEBM_DIR="$ROOT/dist-webm/pets/claude"
if [ -f "$WEBM_DIR/manifest.json" ]; then
  ASSET_DIR="$PLUGIN/runtime/app/dist/renderer/assets/pets/claude"
  rm -rf "$ASSET_DIR"
  mkdir -p "$ASSET_DIR"
  rsync -a "$WEBM_DIR/" "$ASSET_DIR/"
  echo "==> 已换入 WebM 素材：$(du -sh "$ASSET_DIR" | cut -f1)"
else
  echo "!! 缺少 dist-webm/pets/claude，先运行 scripts/build-pet-webm.py" >&2
  exit 1
fi

cd "$PLUGIN"
[ -d node_modules ] || npm install --omit=dev --ignore-scripts --no-audit --no-fund
npm pack
