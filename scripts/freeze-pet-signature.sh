#!/bin/zsh
# 一次性迁移：把 app.asar 改成「带启动引导」的版本，并把签名冻住。
#
# 迁移之后，日常更新请用 scripts/deploy-pet.sh —— 它不会再碰 app.asar，
# 所以只需要在这里重签这一次。以后 macOS 的「屏幕录制 / 辅助功能」授权
# 不会再因为部署而失效。
set -e

SRC="/Users/wanghaoxin/Documents/deepseek-harness/default-workspace"
APP="/Applications/Claude Desktop Pet.app"
USERDATA="$HOME/Library/Application Support/claude-desktop-pet"
RUNTIME="$USERDATA/runtime"

cd "$SRC"

echo "==> 编译"
npm run build:main
npm run build:renderer

echo "==> 停掉旧实例"
pkill -f "MacOS/Claude Desktop Pet" 2>/dev/null || true
sleep 1

echo "==> 重打包 app.asar（加入启动引导 dist/main/boot.js）"
rm -rf /tmp/pet-freeze
./node_modules/.bin/asar extract "$APP/Contents/Resources/app.asar" /tmp/pet-freeze
rm -rf /tmp/pet-freeze/dist
cp -R dist /tmp/pet-freeze/dist
if [ ! -f /tmp/pet-freeze/dist/main/boot.js ]; then
  echo "!! dist/main/boot.js 不存在，先确认 src/main/boot.ts 已编译" >&2
  exit 1
fi
# 让入口指向启动引导
node -e '
const fs = require("fs");
const p = "/tmp/pet-freeze/package.json";
const data = JSON.parse(fs.readFileSync(p, "utf8"));
data.main = "dist/main/boot.js";
fs.writeFileSync(p, JSON.stringify(data, null, 2));
console.log("package.json main ->", data.main);
'
./node_modules/.bin/asar pack /tmp/pet-freeze /tmp/pet-freeze.asar
cp /tmp/pet-freeze.asar "$APP/Contents/Resources/app.asar"

echo "==> 同步原生模块（作为内置兜底）"
mkdir -p "$APP/Contents/Resources/native"
cp native/osa.node native/screen.node "$APP/Contents/Resources/native/"

echo "==> 最后一次签名（之后不再改动 app.asar）"
codesign --force --deep --sign "Claude Pet Code Signing" "$APP" >/dev/null 2>&1
codesign --verify --deep --strict "$APP" && echo "签名有效"

echo "==> 部署外部运行时"
rm -rf "$RUNTIME"
mkdir -p "$RUNTIME"
cp -R dist "$RUNTIME/dist"
mkdir -p "$RUNTIME/native"
cp native/osa.node native/screen.node "$RUNTIME/native/"

echo "==> 启动"
open -a "$APP"
echo "==> 迁移完成。"
echo "    请现在去「系统设置 → 隐私与安全性 → 屏幕录制」打开 Claude Desktop Pet，"
echo "    之后每次部署都不会再丢这个授权。"
