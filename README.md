# Claude Desktop Pet 🤖

一个拥有**自我意识**的桌面宠物，长相参考 Claude 的视觉化风格。能帮你处理文件、打开应用、记住习惯，还能自由对话。

> 🧩 **DeepSeek Harness 插件版**：`packages/dsh-claude-desktop-pet/` —— 166 个动作、点击互动、原生 macOS 操作，装进 DSH 就能用。见 [插件 README](packages/dsh-claude-desktop-pet/README.md)。

## ✨ 功能特性

### 🎭 核心人格
- **自我意识**：有名字、性格、喜好、怪癖，用第一人称"我"和你对话
- **情绪系统**：开心 😊、好奇 🤨、思考 🤔、困倦 😴、兴奋 ✨、担心 😟、自豪 😎、平静
- **自然对话**：像老朋友聊天，不用机器人式回复，承认不确定性
- **记忆能力**：记住你的偏好、常用文件、工作习惯、重要信息

### 🛠️ 实用能力
- **文件操作**：读取、写入、列出、搜索、创建、移动、复制、删除文件/目录
- **应用启动**：打开 VS Code、Chrome、Terminal、Finder 等常用应用（跨平台）
- **文件拖拽**：拖拽文件到聊天框自动读取内容
- **系统信息**：查看平台、内存、CPU 等系统状态

### 🎨 视觉风格
- **Claude 风格几何形状**：圆角六边形主体、极简眼睛、动态嘴巴
- **心情驱动动画**：每种心情对应独特动画（呼吸、浮动、眨眼、思考摇摆、庆祝弹跳、担心扭动、好奇脉冲）
- **装饰元素**：思考气泡、兴奋星星、爱心、睡眠 Zzz、好奇问号、担心汗滴
- **粒子效果**：可选的环绕粒子动画
- **深/浅色主题**：自动跟随系统或手动切换

### ⚙️ 高度可配置
- **人格定制**：名字、特征、说话风格、兴趣、怪癖
- **外观调整**：主题、大小、动画开关、粒子开关
- **行为设置**：自动睡眠、跟随鼠标、边缘弹跳、随机主动行为
- **AI 配置**：支持本地 Ollama、NVIDIA NIM、DeepSeek、通义千问、Kimi、智谱 GLM、豆包、硅基流动、OpenAI、Anthropic、Google Gemini、OpenRouter、自定义 OpenAI 兼容端点

## 🚀 快速开始

### 环境要求
- Node.js 18+
- pnpm (推荐) 或 npm

### 安装依赖
```bash
pnpm install
```

### 开发模式
```bash
pnpm run dev
```
这会同时启动：
- Vite 开发服务器 (http://localhost:5173)
- Electron 主进程 (热重载)

### 本地 AI (推荐)
安装 [Ollama](https://ollama.ai/) 并拉取模型：
```bash
ollama pull llama3.2:3b
ollama serve
```
然后在设置中选择 "本地 (Ollama)"，模型填 `llama3.2:3b`。

### 云端 API
在设置里选择任意提供商，填入对应的 API Key 即可（每个品牌的 Key 会分别记住）：

- NVIDIA NIM（官方提供免费 API Key：https://build.nvidia.com/）
- DeepSeek、通义千问（阿里云百炼）、Kimi、智谱 GLM、豆包（火山方舟）、硅基流动
- OpenAI、Anthropic Claude、Google Gemini、OpenRouter
- 自定义 OpenAI 兼容端点（Base URL + 模型名 + Key）

### 构建打包
```bash
# 开发构建
pnpm run build

# 生产打包 (生成安装包)
pnpm run dist
```

## 🎨 角色素材来源

桌宠立绘 `src/renderer/public/assets/claude-normal.png` 截取自开源仓库 [AwesomeHou/openpet-ai-girls](https://github.com/AwesomeHou/openpet-ai-girls) 中的 Claude 拟人娘化精灵图（`claude/spritesheet.webp`），仅作个人使用；该仓库未声明许可证，版权归原作者所有。

## ⌨️ 快捷键

| 快捷键 | 功能 |
|--------|------|
| `Cmd/Ctrl + Shift + P` | 显示/隐藏桌宠 |
| 双击桌宠 | 打开聊天面板 |
| 拖拽桌宠 | 移动位置 |
| 右键托盘图标 | 菜单操作 |

## 💡 使用示例

```
你: "帮我读取 ~/projects/config.json"
Claude: 读取文件中... 📄
[显示文件内容]

你: "打开 VS Code"
Claude: 好的，帮你启动 VS Code~ 🚀
[自动打开应用]

你: "记住我喜欢用 2 空格缩进"
Claude: 好的，我记下了！以后写代码会注意~ 📝

你: "搜索项目里所有的 TODO 注释"
Claude: 我来帮你找找... 🔍
[列出搜索结果]

你: "今天心情怎么样？"
Claude: 嘿嘿，作为桌宠我每天都很开心能陪着你呀！😊
```

## 🏗️ 项目结构

```
src/
├── main/                    # Electron 主进程
│   ├── main.ts             # 入口：窗口、托盘、IPC、定时器
│   ├── preload.ts          # 安全暴露 API 给渲染进程
│   └── services/
│       ├── memory.ts       # SQLite 记忆存储
│       ├── fileOps.ts      # 文件操作
│       ├── appLauncher.ts  # 应用启动
│       └── ai.ts           # AI 对话 + 工具调用
├── renderer/               # React 渲染进程
│   ├── index.html          # 主窗口 HTML
│   ├── settings.html       # 设置窗口 HTML
│   └── src/
│       ├── main.tsx        # 入口
│       ├── App.tsx         # 主组件
│       ├── components/     # UI 组件
│       │   ├── PetCharacter.tsx   # SVG 角色动画
│       │   ├── ChatPanel.tsx      # 聊天面板
│       │   ├── SettingsPanel.tsx  # 设置面板
│       │   └── NotificationToast.tsx
│       ├── hooks/
│       │   └── usePetAPI.ts       # 类型安全的 IPC Hook
│       └── styles/
│           ├── global.css         # 全局样式
│           └── components.css     # 组件样式
└── shared/
    └── types/index.ts      # 共享 TypeScript 类型
```

## 🔧 技术栈

- **Electron 28** - 桌面应用框架
- **React 18 + TypeScript** - UI 框架
- **Vite 5** - 构建工具
- **better-sqlite3** - 本地数据库
- **chokidar** - 文件监听
- **glob** - 文件搜索
- **原生 SVG + CSS 动画** - 角色渲染 (无 Canvas 依赖)

## 📝 许可证

MIT License - 随意使用、修改、分发

---

**享受与你的专属 Claude 桌宠相处的时光！** 💜
---

## 🆕 2026-12 更新

- **166 个动作**：20 个分类，右键菜单「动作」直接选，聊天里也能叫她做动作
- **点击互动**：点一下随机害羞 / 挥手 / 跳舞 / 庆祝等反应
- **待机轮播**：空闲时每 2.5~5.5 秒自然换一个动作，不会一直乱动
- **原生电脑操作**：进程内 AppleScript/JXA + ScreenCaptureKit OCR，可开关应用、播放音乐、发送微信
- **全屏自由移动**：可拖到任意位置，左右贴边角色完整可见；设置面板始终在屏幕正中
- **分享版无内置 Key**：首次启动自动打开设置，填自己的 API Key 即可使用

### 动作素材授权

动作素材来自 [hunmer/aboutme-pets](https://github.com/hunmer/aboutme-pets) 的 `pets/claude` 动作包：**禁止商用**，公开二创需署名上游。角色立绘来自 crosspet，遵循 **CC BY-NC-SA 4.0**（非商用、署名、相同方式共享）。

### 构建

```bash
npm install
npm run build
npx electron-builder --mac dir --arm64
```

动作素材已随仓库提供；重新生成可运行 `python3 scripts/prepare_pet_assets.py --all`。
