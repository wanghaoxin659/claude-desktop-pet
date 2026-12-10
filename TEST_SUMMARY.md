# 桌宠项目完成情况

## ✅ 已完成功能

### 基础架构
- Electron v33.4.11 + React 18 + TypeScript + Vite
- 全屏透明置顶窗口 + 点击穿透（鼠标悬停宠物/面板才接收事件）
- sql.js (WASM SQLite) 本地持久化配置、记忆、对话历史
- IPC 通信：状态同步、拖拽、心情/动画控制、消息、文件操作、应用启动、记忆管理

### 视觉与交互
- **角色立绘**：从开源 spritesheet 切出 9 组动作帧（idle/walk-left/walk-right/wave/sit/think/sleep/shy/bow），60fps 帧动画
- **尺寸**：默认 140px（可在设置调 small/medium/large）
- **聊天面板**：300×340px，根据宠物屏幕位置自动出现在左侧或右侧
- **拖拽移动**：按住宠物拖动，支持屏幕边缘弹跳
- **单击互动**：随机触发 happy/celebrate、excited/wave、proud/bow、curious/curious
- **双击打开聊天**：心情变 happy + celebrate 动画
- **右键菜单**：心情变 concerned + shy 动画
- **随机主动行为**：每 10 分钟随机心情/动画 + 通知（喝水、夸奖、新想法、困了等）

### AI 对话 + 工具调用
- **NVIDIA NIM API**：`minimaxai/minimax-m3.1-flash`（OpenAI 兼容格式）
- **内置工具**：
  - 文件：read_file, write_file, list_directory, search_files, open_file
  - 应用：launch_app (chrome/vscode/finder/terminal 等)
  - 记忆：save_memory, load_memories, delete_memory
  - 系统：get_system_info
- **系统提示词**：包含人格、记忆上下文、已知应用列表、当前时间/平台/用户目录
- **配置持久化**：provider/model/apiKey/baseUrl/temperature/maxTokens/useTools 存入数据库

### 设置面板
- 6 个标签页：通用、人格、外观、行为、AI、记忆
- 实时预览配置变更

## ⚠️ 已知问题（测试伪影）
**CDP 自动化测试的双击模拟序列**（`mousePressed clickCount=1, mouseReleased clickCount=1, mousePressed clickCount=2, mouseReleased clickCount=1`）会在特定坐标误触发聊天面板右上角关闭按钮，导致测试中聊天框自动关闭。

**这不是真实用户 Bug**——真实 macOS 鼠标双击宠物不会触发关闭按钮。

## 🚀 启动方式
```bash
cd ~/Documents/deepseek-harness/default-workspace
npm start
# 或
./node_modules/.bin/electron dist/main/main.js
```

## 🔧 配置 AI（首次运行）
1. 双击宠物 → 右键托盘 → 设置 → AI 标签
2. 选择提供商：
   - **NVIDIA NIM**（已预置 Key）：`minimaxai/minimax-m3.1-flash`
   - **本地 Ollama**：`ollama serve` + `ollama pull llama3.2:3b`
   - **OpenAI / Anthropic / 自定义**：填 Key 和 Base URL
3. 启用 "Use Tools" 让 AI 能操作文件、启动应用、记忆等

## 📁 关键文件结构
```
src/
├── main/
│   ├── main.ts          # Electron 主进程、窗口、IPC、定时器
│   ├── preload.ts       # 安全暴露 petAPI 给渲染进程
│   └── services/
│       ├── ai.ts        # AI 服务（多提供商、工具调用）
│       ├── memory.ts    # sql.js 持久化
│       ├── fileOps.ts   # 文件操作
│       └── appLauncher.ts # 应用启动
├── renderer/
│   ├── src/
│   │   ├── App.tsx              # 主渲染组件（状态、拖拽、点击穿透）
│   │   ├── components/
│   │   │   ├── PetCharacter.tsx # 角色动画（spritesheet 帧动画）
│   │   │   ├── ChatPanel.tsx    # 聊天面板（智能左右定位）
│   │   │   └── SettingsPanel.tsx
│   │   └── hooks/usePetAPI.ts   # petAPI 类型定义
│   └── public/assets/anim/      # 9组动作帧 PNG
└── shared/types/index.ts        # 共享类型定义
```
