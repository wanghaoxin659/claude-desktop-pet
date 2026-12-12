#!/bin/zsh
# 桌宠看门狗：万一主进程崩了（原生模块 SIGSEGV、意外退出等），把它拉起来。
#
# 触发规则：
#   - 桌宠在跑            → 什么都不做
#   - 用户主动关的        → 不打扰（.intentional-quit 标记）
#   - 正在部署/维护       → 不打扰（.maintenance 标记）
#   - 以上都不是          → 重新启动桌宠
set -u

APP="/Applications/Claude Desktop Pet.app"
STATE="$HOME/Library/Application Support/claude-desktop-pet"

[ -d "$APP" ] || exit 0
[ -d "$STATE" ] || exit 0

if pgrep -f "MacOS/Claude Desktop Pet" >/dev/null 2>&1; then
  exit 0
fi

if [ -f "$STATE/.intentional-quit" ] || [ -f "$STATE/.maintenance" ]; then
  exit 0
fi

/usr/bin/open -a "$APP"
echo "$(date '+%Y-%m-%d %H:%M:%S') 看门狗已重新启动桌宠" >> "$STATE/watchdog.log"
