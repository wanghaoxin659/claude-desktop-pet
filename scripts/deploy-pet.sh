#!/bin/zsh
# 部署桌宠到「外部运行时目录」。
#
# 关键点：这里只更新 ~/Library/Application Support/claude-desktop-pet/runtime/，
# 完全不碰 /Applications 里那个已签名的 app.asar，因此不需要重新 codesign，
# macOS 的「屏幕录制 / 辅助功能」授权就不会被弄丢。
#
# 首次安装 / 从旧部署方式迁移，请先跑一次 scripts/freeze-pet-signature.sh。
set -e

SRC="/Users/wanghaoxin/Documents/deepseek-harness/default-workspace"
APP="/Applications/Claude Desktop Pet.app"
USERDATA="$HOME/Library/Application Support/claude-desktop-pet"
RUNTIME="$USERDATA/runtime"
STAGE="$USERDATA/.runtime-staging"

cd "$SRC"

echo "==> 编译"
npm run build:main
npm run build:renderer

echo "==> 暂存新版本"
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp -R dist "$STAGE/dist"
mkdir -p "$STAGE/native"
cp native/osa.node native/screen.node "$STAGE/native/"

echo "==> 停掉旧实例"
# 标记维护中，免得看门狗以为桌宠崩了又把它拉起来
mkdir -p "$USERDATA"
touch "$USERDATA/.maintenance"
pkill -f "MacOS/Claude Desktop Pet" 2>/dev/null || true
sleep 1

echo "==> 切换到新版本"
rm -rf "$RUNTIME.old"
if [ -d "$RUNTIME" ]; then mv "$RUNTIME" "$RUNTIME.old"; fi
mv "$STAGE" "$RUNTIME"
rm -rf "$RUNTIME.old"

echo "==> 启动"
open -a "$APP"
sleep 2
rm -f "$USERDATA/.maintenance"
echo "==> 部署完成（app.asar 与签名未改动）"
