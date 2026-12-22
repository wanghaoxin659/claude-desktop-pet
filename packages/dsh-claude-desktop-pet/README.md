# dsh-claude-desktop-pet

![Claude 桌面宠物](https://raw.githubusercontent.com/wanghaoxin659/claude-desktop-pet/main/packages/dsh-claude-desktop-pet/assets/screenshots/cover.webp)
![AI 对话](https://raw.githubusercontent.com/wanghaoxin659/claude-desktop-pet/main/packages/dsh-claude-desktop-pet/assets/screenshots/chat.webp)

把 **Claude 桌面宠物**装进 DeepSeek Harness 的插件。装上之后，她会以透明置顶小窗的形式待在桌面上：

- **166 个动作**（20 个分类），右键菜单直接选，聊天里也能叫她做
- **点击互动**：点一下随机害羞 / 挥手 / 跳舞 / 庆祝
- **待机轮播**：空闲时每 2.5~5.5 秒自然换个动作
- **拖拽**：按住拖动会自动播放「被鼠标拖拽悬空反馈」，松手回待机
- **macOS 版原生电脑操控**：模拟点击 / 输入 / 按键 / 滚动，OCR 识别屏幕文字并点击（ScreenCaptureKit + Vision），运行 AppleScript/JXA 脚本，开关应用、播放音乐、发送微信
- **AI 对话**：用你自己的 API Key，支持 **NVIDIA NIM（官方免费 API Key，[build.nvidia.com](https://build.nvidia.com/)）、DeepSeek、通义千问、Kimi、智谱 GLM、豆包、硅基流动、OpenAI、Anthropic Claude、Google Gemini、OpenRouter、自定义 OpenAI 兼容接口、本地 Ollama**；每个品牌可分别保存 Key，切换时不用重填

## 为什么不用签名

插件和它依赖的 Electron 都由 npm/pnpm 安装，文件不带 `com.apple.quarantine` 标记，
**不会触发 Gatekeeper**，所以不需要苹果开发者证书、也不需要公证。

Electron 会复用 `~/.dsh/electron`（装过 dsh-pet 的用户不会重复下载）；没有时会自动下载一次。

## 安装

```bash
# 在 DSH 的 desktop profile 里
cd ~/.dsh/profiles/desktop
pnpm add dsh-claude-desktop-pet
```

然后把 `dsh-claude-desktop-pet` 加进 `package.json` 的 `dsh.profile.bundles`，重启 DSH 即可。
（如果在 DSH STORE 上架，直接在插件市场安装就行，不需要手动改配置。）

## 第一次使用

1. 桌宠启动后会自动打开设置面板（不会抢走你正在输入的内容的焦点）。
2. 右键桌宠 →「设置」→「AI 设置」，选一个 AI 提供商并填入对应的 API Key：
   - **NVIDIA NIM**：官方提供免费 API Key，点设置里的「去 build.nvidia.com 注册领取」即可（免费额度）
   - **其他品牌**：DeepSeek、通义千问（阿里云百炼）、Kimi、智谱 GLM、豆包（火山方舟）、硅基流动、OpenAI、Anthropic Claude、Google Gemini、OpenRouter 等，设置里都有官方申请 Key 的直达链接
   - **自定义端点**：任何 OpenAI 兼容接口（填 Base URL、模型名、Key）
   - **本地 Ollama**：不用 Key，本地跑模型
3. 点「测试连接」→ 保存。多个品牌的 Key 会分别记住，切换时不用重新输入。
4. 系统设置 → 隐私与安全性，给 **Electron** 打开：
   - 辅助功能（操作别的 App 需要）
   - 屏幕录制（OCR 找按钮需要）

> 权限会记在「Electron」名下，这是用 DSH 自带/下载的 Electron 跑插件的正常现象。

## 数据目录

```
~/.dsh/claude-pet/          # 独立于软件版的 pet-memory.db、配置
~/.dsh/electron/            # 与 dsh-pet 共用的 Electron
```

插件**不读取**任何 `.apikeys.json`，发布包里也不包含任何 Key。Key 只会存在用户自己的
`~/.dsh/claude-pet/pet-memory.db` 里。

## 开发

```bash
# 1. 在主项目根目录构建 dist
npm run build

# 2. 同步到插件 runtime
rsync -a --delete dist/ packages/dsh-claude-desktop-pet/runtime/app/dist/

# 3. 本地直接拉起（不经过 DSH）
cd packages/dsh-claude-desktop-pet
npm install --omit=dev
node scripts/dev-run.mjs

# 4. 打包
npm pack
```

调试参数：`DSH_CLAUDE_PET_ARGS="--remote-debugging-port=9230" node scripts/dev-run.mjs`。

## 素材授权（重要）

- 动作素材来自 [hunmer/aboutme-pets](https://github.com/hunmer/aboutme-pets) 的 `pets/claude`：
  **禁止商用**，公开二创需署名上游。
- 角色立绘来自 crosspet，遵循 **CC BY-NC-SA 4.0**（非商用、署名、相同方式共享）。

因此这个插件**不能售卖**。免费公开分享（包括上架免费插件市场）是允许的，但必须保留本节的署名，
并保持相同的非商用 / 相同方式共享条款。商用请联系素材原作者另行授权，或换成自己有权的素材。
