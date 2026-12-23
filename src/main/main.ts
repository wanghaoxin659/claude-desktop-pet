/**
 * Electron 主进程 - 桌宠应用入口
 */
// 在 CommonJS 中必须使用 require - 直接引用 electron 模块属性
const path = require('path');
const fsSync = require('fs');
const { MemoryService } = require('./services/memory');
const { FileOpsService } = require('./services/fileOps');
const { AppLauncherService } = require('./services/appLauncher');
const { setPetWindowRef } = require('./services/appLauncher');
const { AIService } = require('./services/ai');
import type { PetState, PetPosition, PetSize, PetMood, PetAnimationState, Message, UserMemory, FileOperation, AppLaunchRequest, AppLaunchResult, PetConfig, NotificationData } from '@shared/types';

// 直接从 electron 模块获取引用
const electron = require('electron');
const app = electron.app;
const BrowserWindowConstructor = electron.BrowserWindow;
const ipcMain = electron.ipcMain;
const screen = electron.screen;
const TrayConstructor = electron.Tray;
const Menu = electron.Menu;
const nativeImage = electron.nativeImage;
const globalShortcut = electron.globalShortcut;
const shell = electron.shell;

// 诊断/分享测试用：显式指定独立的数据目录，避免污染真实用户数据
if (process.env.CLAUDE_PET_USER_DATA) {
  try {
    fsSync.mkdirSync(process.env.CLAUDE_PET_USER_DATA, { recursive: true });
    app.setPath('userData', process.env.CLAUDE_PET_USER_DATA);
  } catch {
    // 忽略：正常启动不受影响
  }
}

// 在 CommonJS 中 __dirname 会在运行时可用
declare const __dirname: string;
const isDev = process.env.NODE_ENV === 'development';
// 插件模式：由 DSH 等宿主用 Electron 直接拉起本文件，不占 Dock、不抢全局快捷键、宿主退出时跟着退
const isPluginMode = process.env.CLAUDE_PET_PLUGIN === '1';

// 服务实例
const memoryService = MemoryService.getInstance();
const fileOps = new FileOpsService();
const appLauncher = new AppLauncherService();
const aiService = new AIService();

// 窗口引用
let petWindow: typeof BrowserWindowConstructor | null = null;
let tray: typeof TrayConstructor | null = null;
let isQuitting = false;
let skipIntentionalQuitMark = false;

/** 标记「用户主动退出」，看门狗看到后就不再自动拉起 */
function markIntentionalQuit(): void {
  try {
    const marker = path.join(app.getPath('userData'), '.intentional-quit');
    fsSync.writeFileSync(marker, new Date().toISOString());
  } catch {
    // ignore
  }
}

/** 退出应用：先销毁置顶窗口，避免关闭事件被拦截导致退不掉 */
function quitApp(): void {
  if (isQuitting) return;
  isQuitting = true;
  markIntentionalQuit();
  try {
    clearTimers();
  } catch {
    // ignore
  }
  try {
    if (petWindow && !petWindow.isDestroyed()) petWindow.destroy();
  } catch {
    // ignore
  }
  app.quit();
  // 兜底：1.5 秒后仍未退出则强制结束
  setTimeout(() => app.exit(0), 1500);
}

/** 把主进程错误写到日志，方便排查（~/Library/Logs/claude-desktop-pet/main.log） */
function logError(scope: string, error: unknown): void {
  try {
    const logsDir = app.getPath('logs');
    fsSync.mkdirSync(logsDir, { recursive: true });
    const detail = error instanceof Error ? `${error.message}\n${error.stack || ''}` : String(error);
    fsSync.appendFileSync(
      path.join(logsDir, 'main.log'),
      `[${new Date().toISOString()}] [${scope}] ${detail}\n`
    );
  } catch {
    // 日志失败不影响主流程
  }
  console.error(`[${scope}]`, error);
}

// 兜底：任何漏掉的异步异常都写日志，而不是弹出 "A JavaScript error occurred in the main process"
process.on('uncaughtException', (error) => {
  logError('uncaughtException', error);
});
process.on('unhandledRejection', (reason) => {
  logError('unhandledRejection', reason);
});

// 宠物状态
let petState: PetState = {
  position: { x: 100, y: 100 },
  size: { width: 200, height: 200 },
  mood: 'neutral',
  animation: 'idle',
  isDragging: false,
  isAlwaysOnTop: true,
  opacity: 1,
  scale: 1,
};

// 行为定时器
let idleTimer: NodeJS.Timeout | null = null;
let randomActionTimer: NodeJS.Timeout | null = null;
let sleepTimer: NodeJS.Timeout | null = null;
let followMouseTimer: NodeJS.Timeout | null = null;

// ===== 鼠标穿透：主进程独立判定 =====
// 桌宠是一块全屏透明覆盖层，一旦它「抓着鼠标」不放，整个桌面都点不动。
// 之前由渲染层决定是否穿透，渲染层一旦状态不同步（effect 重跑、条件跳过、
// 拖拽标志卡死），桌面就永久失去响应。现在改成：渲染层只上报可交互区域，
// 主进程用真实光标位置每 300ms 独立判定，并且渲染层心跳断了就强制放行。
interface InteractiveRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

let mouseRegions: InteractiveRegion[] = [];
let mouseHeartbeatAt = 0;
let mouseIgnoreState = true; // true = 穿透（不接收鼠标）
let mouseGuardTimer: NodeJS.Timeout | null = null;

function setMouseIgnore(ignore: boolean, why: string): void {
  if (!petWindow || petWindow.isDestroyed()) return;
  if (mouseIgnoreState === ignore) return;
  mouseIgnoreState = ignore;
  try {
    petWindow.setIgnoreMouseEvents(ignore, { forward: true });
  } catch (error) {
    logError('set-ignore-mouse', error);
    return;
  }
  try {
    fsSync.appendFileSync(
      path.join(app.getPath('logs'), 'main.log'),
      `[mouse] ignore=${ignore} why=${why} cursor=${JSON.stringify(screen.getCursorScreenPoint())} regions=${JSON.stringify(mouseRegions)}\n`
    );
  } catch {
    // 日志失败不影响功能
  }
}

function startMouseGuard(): void {
  if (mouseGuardTimer) clearInterval(mouseGuardTimer);
  mouseGuardTimer = setInterval(() => {
    if (!petWindow || petWindow.isDestroyed() || petWindow.isMinimized()) return;
    // 渲染层心跳断了（渲染进程崩了/卡死了）→ 强制放行，
    // 绝不允许出现「整个桌面点不动」的状态
    if (Date.now() - mouseHeartbeatAt > 3000) {
      setMouseIgnore(true, 'heartbeat-timeout');
      return;
    }
    const cursor = screen.getCursorScreenPoint();
    const b = petWindow.getBounds();
    const inside = mouseRegions.some((r) => {
      const rx = b.x + r.x;
      const ry = b.y + r.y;
      return (
        cursor.x >= rx - 12 &&
        cursor.x <= rx + r.width + 12 &&
        cursor.y >= ry - 12 &&
        cursor.y <= ry + r.height + 12
      );
    });
    setMouseIgnore(!inside, inside ? 'cursor-in' : 'cursor-out');
  }, 300);
}

function stopMouseGuard(): void {
  if (mouseGuardTimer) {
    clearInterval(mouseGuardTimer);
    mouseGuardTimer = null;
  }
}

// ===== 诊断：主线程卡顿检测 =====
// 定时器被推迟就说明主线程被阻塞了（比如同步执行 AppleScript 卡住）。
// 这是「桌面卡住」最常见的成因，必须能观测到。
let mainThreadWatchdog: NodeJS.Timeout | null = null;
let mainThreadLastTick = Date.now();

function startMainThreadWatchdog(): void {
  if (mainThreadWatchdog) clearInterval(mainThreadWatchdog);
  mainThreadLastTick = Date.now();
  mainThreadWatchdog = setInterval(() => {
    const now = Date.now();
    const lag = now - mainThreadLastTick - 1000;
    mainThreadLastTick = now;
    if (lag > 500) {
      logError('main-thread-blocked', `lag=${lag}ms`);
    }
  }, 1000);
}

// ===== 诊断：定期记录鼠标穿透状态 =====
let mouseStateTimer: NodeJS.Timeout | null = null;

function startMouseStateLogger(): void {
  if (mouseStateTimer) clearInterval(mouseStateTimer);
  mouseStateTimer = setInterval(() => {
    if (!petWindow || petWindow.isDestroyed()) return;
    try {
      fsSync.appendFileSync(
        path.join(app.getPath('logs'), 'main.log'),
        `[mouse-state] ignore=${mouseIgnoreState} cursor=${JSON.stringify(screen.getCursorScreenPoint())} hb=${Date.now() - mouseHeartbeatAt}ms regions=${JSON.stringify(mouseRegions)}\n`
      );
    } catch {
      // ignore
    }
  }, 10000);
}

async function createPetWindow(): Promise<void> {
  // 用整个显示器范围（而不是 workArea），这样宠物才能在全屏任意位置移动，
  // 包括菜单栏/Dock 所在的边缘。坐标一律是窗口内相对坐标。
  const bounds = screen.getPrimaryDisplay().bounds;
  const { width, height } = bounds;
  const config = await memoryService.getConfig();
  const size = config.appearance.size === 'small' ? 150 : config.appearance.size === 'large' ? 280 : 200;

  // 使用全屏透明覆盖层，宠物在层内用坐标定位（聊天/设置面板也才能显示出来）
  petWindow = new BrowserWindowConstructor({
    width,
    height,
    x: bounds.x,
    y: bounds.y,
    frame: false,
    transparent: true,
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    focusable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  petWindow.setAlwaysOnTop(true, 'screen-saver');
  // 默认整层点击穿透，只有鼠标移到宠物上时才接收事件
  petWindow.setIgnoreMouseEvents(true, { forward: true });
  mouseIgnoreState = true;
  // 由主进程独立判定穿透状态，渲染层只负责上报可交互区域
  startMouseGuard();
  startMouseStateLogger();
  startMainThreadWatchdog();

  // 加载渲染进程
  if (isDev) {
    petWindow.loadURL('http://localhost:5173');
    petWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    petWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  // 窗口事件
  petWindow.on('blur', () => {
    // 失焦时保持置顶
    if (petWindow && petState.isAlwaysOnTop) {
      petWindow.setAlwaysOnTop(true, 'screen-saver');
    }
  });

  petWindow.on('closed', () => {
    petWindow = null;
    stopMouseGuard();
    mouseRegions = [];
    mouseHeartbeatAt = 0;
  });

  // 发送初始状态
  petWindow.webContents.once('did-finish-load', () => {
    sendStateUpdate();
    aiService.initialize();
  });
  // Set pet window reference for AppLauncherService
  setPetWindowRef(petWindow);
}

/** 在当前全屏桌宠层里打开设置面板（不再依赖第二个窗口，避免置顶/加载问题） */
function openSettingsUI(): void {
  if (!petWindow || petWindow.isDestroyed()) return;
  petWindow.show();
  // 插件模式下不抢焦点：用户可能正在 DSH 里打字，抢焦点会吞掉键盘输入（面板仍可见，点一下就能编辑）
  if (!isPluginMode) {
    if (process.platform === 'darwin') app.focus({ steal: true });
    petWindow.focus();
  }
  petWindow.webContents.send('pet:open-settings-ui');
}

/** 菜单栏托盘图标：优先使用角色脸部特写，失败时退回手绘 SVG */
function buildTrayIcon(): Electron.NativeImage {
  const candidates = [
    path.join(__dirname, '../renderer/assets/claude-normal.png'),
    path.join(__dirname, '../../src/renderer/public/assets/claude-normal.png'),
  ];

  for (const candidate of candidates) {
    try {
      if (!fsSync.existsSync(candidate)) continue;
      const image = nativeImage.createFromPath(candidate);
      if (image.isEmpty()) continue;
      const size = image.getSize();
      // 裁出脸部特写，缩成菜单栏小图标
      const cropW = Math.round(size.width * 0.36);
      const cropH = cropW;
      const x = Math.max(0, Math.round((size.width - cropW) / 2));
      const y = Math.max(0, Math.round(size.height * 0.08));
      const face = image.crop({
        x,
        y,
        width: Math.min(cropW, size.width - x),
        height: Math.min(cropH, size.height - y),
      });

      // 同时提供 1x/2x 两种分辨率，Retina 菜单栏下才清晰
      const trayImage = nativeImage.createEmpty();
      trayImage.addRepresentation({
        scaleFactor: 1,
        buffer: face.resize({ width: 20, height: 20, quality: 'best' }).toPNG(),
      });
      trayImage.addRepresentation({
        scaleFactor: 2,
        buffer: face.resize({ width: 40, height: 40, quality: 'best' }).toPNG(),
      });
      if (!trayImage.isEmpty()) return trayImage;
    } catch {
      // 继续尝试下一张图
    }
  }

  const iconSvg = `
    <svg width="40" height="40" viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#8B5CF6"/>
          <stop offset="1" stop-color="#F97316"/>
        </linearGradient>
      </defs>
      <circle cx="20" cy="20" r="19" fill="url(#g)"/>
      <circle cx="20" cy="20" r="16" fill="none" stroke="rgba(255,255,255,0.35)" stroke-width="1"/>
      <ellipse cx="14" cy="19" rx="4.2" ry="5" fill="#fff"/>
      <ellipse cx="26" cy="19" rx="4.2" ry="5" fill="#fff"/>
      <circle cx="14.5" cy="20" r="2.1" fill="#4F46E5"/>
      <circle cx="25.5" cy="20" r="2.1" fill="#4F46E5"/>
      <circle cx="15.2" cy="19" r="0.8" fill="#fff"/>
      <circle cx="26.2" cy="19" r="0.8" fill="#fff"/>
      <path d="M16 28c1.4 1.6 6.6 1.6 8 0" stroke="#fff" stroke-width="1.8" stroke-linecap="round" fill="none"/>
      <circle cx="8.5" cy="25" r="1.8" fill="#FCA5A5" opacity="0.85"/>
      <circle cx="31.5" cy="25" r="1.8" fill="#FCA5A5" opacity="0.85"/>
      <path d="M31 8l1 2.2 2.2 1-2.2 1-1 2.2-1-2.2-2.2-1 2.2-1z" fill="#FDE68A"/>
    </svg>
  `;
  const icon = nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(iconSvg).toString('base64')}`);
  return icon.resize({ width: 20, height: 20 });
}

/** 托盘和右键共用的菜单 */
type PetActionEntry = { key: string; name: string; category: string };

let petActionCatalog: PetActionEntry[] = [];

// 动作分类展示顺序（和动作包的习惯顺序一致，其余分类排在后面）
const ACTION_CATEGORY_ORDER = [
  '待机',
  '点击回应',
  '拖拽',
  '移动',
  '小动作',
  '玩耍',
  '吃喝',
  '时节',
  '工作状态',
  '才艺表演',
  '日常起居',
  '碎碎念',
  '手工节日',
  '娱乐休闲',
  '余额',
  '魔法特效',
  '模仿动物',
  '换装造型',
  '礼仪致意',
  '情绪反应',
];

/** 播放指定动作（右键菜单 / 动作指令共用） */
function playPetAction(actionKey: string, duration = 10000): void {
  petState.animation = actionKey as PetAnimationState;
  if (petWindow && !petWindow.isDestroyed()) {
    petWindow.webContents.send('pet:on-set-animation', { animation: actionKey, duration });
  }
  sendStateUpdate();
}

/** 把所有动作按分类组装成二级菜单 */
function buildActionSubmenuTemplate(): Array<Record<string, unknown>> {
  const byCategory = new Map<string, PetActionEntry[]>();
  for (const action of petActionCatalog) {
    const list = byCategory.get(action.category) || [];
    list.push(action);
    byCategory.set(action.category, list);
  }

  const categories = [...byCategory.keys()].sort((a, b) => {
    const ia = ACTION_CATEGORY_ORDER.indexOf(a);
    const ib = ACTION_CATEGORY_ORDER.indexOf(b);
    if (ia !== -1 || ib !== -1) {
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    }
    return a.localeCompare(b, 'zh-CN');
  });

  return categories.map((category) => ({
    label: `${category} (${byCategory.get(category)!.length})`,
    submenu: byCategory.get(category)!.map((action) => ({
      label: action.name,
      click: () => playPetAction(action.key),
    })),
  }));
}

function buildAppMenuTemplate(): Array<Record<string, unknown>> {
  const actionMenu: Array<Record<string, unknown>> = petActionCatalog.length
    ? [
        {
          label: `动作 (${petActionCatalog.length})`,
          submenu: buildActionSubmenuTemplate(),
        },
      ]
    : [];

  return [
    {
      label: '和 Claude 聊天',
      click: () => {
        petWindow?.show();
        petWindow?.webContents.send('pet:open-chat');
      },
    },
    { label: '显示/隐藏桌宠', click: togglePetVisibility },
    { label: '设置', click: openSettingsUI },
    ...actionMenu,
    { type: 'separator' },
    { label: '重新加载', click: () => petWindow?.webContents.reload() },
    { type: 'separator' },
    { label: '退出', click: quitApp },
  ];
}

function createTray(): void {
  tray = new TrayConstructor(buildTrayIcon());

  const contextMenu = Menu.buildFromTemplate(buildAppMenuTemplate());
  tray.setToolTip('Claude Desktop Pet');
  tray.setContextMenu(contextMenu);
  tray.on('double-click', togglePetVisibility);
}

function togglePetVisibility(): void {
  if (petWindow) {
    if (petWindow.isVisible()) {
      petWindow.hide();
    } else {
      petWindow.show();
    }
  }
}

function sendStateUpdate(opts?: { omitPosition?: boolean }): void {
  if (petWindow) {
    if (opts?.omitPosition) {
      // 拖拽期间位置由渲染层主导，不覆盖
      const { position: _p, ...rest } = petState;
      petWindow.webContents.send('pet:state-update', rest);
    } else {
      petWindow.webContents.send('pet:state-update', petState);
    }
  }
}

function sendMessage(message: Message): void {
  if (petWindow) {
    petWindow.webContents.send('pet:message', message);
  }
}

function sendNotification(notification: NotificationData): void {
  if (petWindow) {
    petWindow.webContents.send('pet:notification', notification);
  }
}

// ========== IPC 处理 ==========

function setupIPC(): void {
  // 状态更新
  ipcMain.on('pet:move', (_, position: PetPosition) => {
    // 渲染层已做精确边界限制，这里只做宽松兜底（防止异常值）
    const b = petWindow && !petWindow.isDestroyed() ? petWindow.getBounds() : null;
    if (b) {
      const maxX = Math.max(0, b.width);
      const maxY = Math.max(0, b.height);
      petState.position = {
        x: Math.max(-petState.size.width, Math.min(maxX, position.x)),
        y: Math.max(-petState.size.height, Math.min(maxY, position.y)),
      };
    } else {
      petState.position = position;
    }
  });

  ipcMain.on('pet:set-ignore-mouse', (_, payload: boolean | { ignore: boolean; regions?: InteractiveRegion[] }) => {
    // 兼容旧的布尔形式
    const ignore = typeof payload === 'boolean' ? payload : payload?.ignore ?? true;
    if (typeof payload === 'object' && Array.isArray(payload?.regions)) {
      mouseRegions = payload.regions;
    }
    mouseHeartbeatAt = Date.now();
    setMouseIgnore(ignore, 'renderer-request');
  });

  // 渲染层上报可交互区域（桌宠本体 + 聊天/设置面板 + 通知）
  ipcMain.on('pet:sync-mouse-regions', (_, regions: InteractiveRegion[]) => {
    mouseRegions = Array.isArray(regions) ? regions : [];
    mouseHeartbeatAt = Date.now();
  });

  ipcMain.on('pet:resize', (_, size: PetSize) => {
    petState.size = size;
    if (petWindow) {
      petWindow.setSize(size.width, size.height);
    }
  });

  ipcMain.on('pet:set-mood', (_, mood: PetMood) => {
    petState.mood = mood;
    sendStateUpdate();
  });

  ipcMain.on('pet:set-animation', (_, payload: PetAnimationState | { animation: PetAnimationState; duration?: number }) => {
    const animation = typeof payload === 'string' ? payload : payload.animation;
    const duration = typeof payload === 'object' ? payload.duration : undefined;
    petState.animation = animation;
    if (duration && duration > 0) {
      // 发送给渲染层，让它在指定时间后自动回到 idle
      if (petWindow && !petWindow.isDestroyed()) {
        petWindow.webContents.send('pet:on-set-animation', { animation, duration });
      }
    }
    sendStateUpdate();
  });

  ipcMain.on('pet:drag-start', () => {
    petState.isDragging = true;
    petState.animation = 'drag';
    // 拖拽期间位置由渲染层主导，广播时不要带 position，避免把位置重置回去
    sendStateUpdate({ omitPosition: true });
    clearTimers();
  });

  ipcMain.on('pet:drag-end', () => {
    petState.isDragging = false;
    petState.animation = 'idle';
    sendStateUpdate();
    startTimers();
  });

  // 消息处理
  ipcMain.handle('pet:send-message', async (_, { message, attachments }: { message: string; attachments?: string[] }) => {
    const userMessage: Message = {
      id: `msg-${Date.now()}`,
      role: 'user',
      content: message,
      timestamp: Date.now(),
    };

    sendMessage(userMessage);

    // 处理附件（文件路径）
    if (attachments && attachments.length > 0) {
      for (const filePath of attachments) {
        const result = await fileOps.execute({ type: 'read', path: filePath });
        if (result.success) {
          const fileMessage: Message = {
            id: `msg-${Date.now()}-file`,
            role: 'system',
            content: `[文件内容: ${filePath}]\n${result.data}`,
            timestamp: Date.now(),
          };
          sendMessage(fileMessage);
        }
      }
    }

    // 思考中的小动画
    petState.mood = 'thinking';
    petState.animation = 'think';
    sendStateUpdate();

    // AI 回复
    try {
      const response = await aiService.chat({ messages: [userMessage] });
      sendMessage(response.message);

      // 根据回复内容更新心情/动画
      updateMoodFromResponse(response.message.content);

      return response.message;
    } catch (error) {
      logError('chat', error);
      const errorMessage: Message = {
        id: `msg-${Date.now()}-error`,
        role: 'assistant',
        content: `抱歉，我好像遇到了点问题…\n${error instanceof Error ? error.message : '未知错误'} 😅`,
        timestamp: Date.now(),
      };
      sendMessage(errorMessage);
      petState.mood = 'concerned';
      petState.animation = 'concerned';
      sendStateUpdate();
      return errorMessage;
    }
  });

  // 文件操作
  ipcMain.handle('pet:request-file-op', async (_, operation: FileOperation) => {
    const result = await fileOps.execute(operation);
    if (petWindow) {
      petWindow.webContents.send('pet:file-operation-result', result);
    }
    return result;
  });

  // 应用启动
  ipcMain.handle('pet:request-app-launch', async (_, request: AppLaunchRequest) => {
    let result: AppLaunchResult;
    try {
      result = await appLauncher.launch(request);
    } catch (error) {
      logError('launch-app', error);
      result = {
        success: false,
        error: `启动「${request.appName}」失败：${error instanceof Error ? error.message : String(error)}`,
        request,
      };
    }
    if (petWindow) {
      petWindow.webContents.send('pet:app-launch-result', result);
    }
    if (result.success) {
      petState.mood = 'happy';
      petState.animation = 'celebrate';
      sendStateUpdate();
      // 恢复 idle
      setTimeout(() => {
        petState.animation = 'idle';
        sendStateUpdate();
      }, 2000);
    }
    return result;
  });

  // 应用退出
  ipcMain.handle('pet:quit-app', async (_, appName: string) => {
    return appLauncher.quitApp(appName);
  });

  // 打开外部链接（目前用于 AI 设置里跳转 NVIDIA 免费 API Key 页面）
  ipcMain.handle('pet:open-external', async (_, url: string) => {
    if (typeof url !== 'string' || !/^https:\/\//i.test(url)) return false;
    try {
      await shell.openExternal(url);
      return true;
    } catch {
      return false;
    }
  });

  // UI 自动化
  ipcMain.handle('pet:click-at', async (_, x: number, y: number) => {
    return appLauncher.clickAt(x, y);
  });

  ipcMain.handle('pet:type-text', async (_, text: string) => {
    return appLauncher.typeText(text);
  });

  ipcMain.handle('pet:press-key', async (_, key: string, modifiers: string[] = []) => {
    return appLauncher.pressKey(key, modifiers);
  });

  ipcMain.handle('pet:scroll', async (_, direction: 'up' | 'down' | 'left' | 'right', amount?: number) => {
    return appLauncher.scroll(direction, amount || 3);
  });

  ipcMain.handle('pet:get-mouse-position', async () => {
    return appLauncher.getMousePosition();
  });

  // 屏幕捕获与 OCR
  ipcMain.handle('pet:capture-screen', async (_, x?: number, y?: number, width?: number, height?: number) => {
    return appLauncher.captureScreen(x, y, width, height);
  });

  ipcMain.handle('pet:ocr-screen', async (_, x?: number, y?: number, width?: number, height?: number) => {
    return appLauncher.ocrScreen(x, y, width, height);
  });

  ipcMain.handle('pet:find-text-on-screen', async (_, text: string) => {
    return appLauncher.findTextOnScreen(text);
  });

  // 记忆操作
  ipcMain.handle('pet:save-memory', async (_, memory: Omit<UserMemory, 'id' | 'createdAt' | 'updatedAt' | 'accessCount' | 'lastAccessedAt'>) => {
    return memoryService.saveMemory(memory);
  });

  ipcMain.handle('pet:load-memories', async (_, options: { type?: UserMemory['type']; limit?: number } = {}) => {
    return memoryService.loadMemories(options);
  });

  ipcMain.handle('pet:delete-memory', async (_, id: string) => {
    return memoryService.deleteMemory(id);
  });

  // 配置
  ipcMain.handle('pet:get-config', async () => {
    return memoryService.getConfig();
  });

  ipcMain.handle('pet:update-config', async (_, updates: Partial<PetConfig>) => {
    const newConfig = await memoryService.updateConfig(updates);
    await aiService.updateConfig(newConfig);
    applyConfigChanges(newConfig);
    // 让桌宠窗口（含设置面板）拿到最新配置
    if (petWindow && !petWindow.isDestroyed()) {
      petWindow.webContents.send('pet:config-updated', newConfig);
    }
    return newConfig;
  });

  // 测试 AI 连接（设置页「测试连接」按钮）
  ipcMain.handle('pet:test-ai', async (_, aiConfig?: Partial<PetConfig['ai']>) => {
    return aiService.testConnection(aiConfig);
  });

  // 桌宠上的右键菜单
  ipcMain.on('pet:show-context-menu', () => {
    const menu = Menu.buildFromTemplate(buildAppMenuTemplate());
    menu.popup({ window: petWindow || undefined });
  });

  // 渲染层加载完动作清单后注册给主进程（用于右键菜单 + 托盘菜单）
  ipcMain.on('pet:register-actions', (_, actions: PetActionEntry[]) => {
    if (!Array.isArray(actions) || !actions.length) return;
    petActionCatalog = actions.filter(
      (a) => a && typeof a.key === 'string' && typeof a.name === 'string'
    );
    aiService.setAvailableActions(petActionCatalog);
    logError(
      'actions',
      `registered ${petActionCatalog.length} actions in ${new Set(petActionCatalog.map((a) => a.category)).size} categories`
    );
    if (tray) {
      tray.setContextMenu(Menu.buildFromTemplate(buildAppMenuTemplate()));
    }
  });

  // 右键菜单/动作指令：播放任意动作
  ipcMain.on('pet:play-action', (_, payload: { action: string; duration?: number }) => {
    if (!payload || typeof payload.action !== 'string') return;
    playPetAction(payload.action, payload.duration || 10000);
  });

  // 窗口控制
  ipcMain.on('pet:toggle-always-on-top', () => {
    petState.isAlwaysOnTop = !petState.isAlwaysOnTop;
    if (petWindow) {
      petWindow.setAlwaysOnTop(petState.isAlwaysOnTop, 'screen-saver');
    }
    sendStateUpdate();
  });

  ipcMain.on('pet:minimize', () => {
    petWindow?.hide();
  });

  ipcMain.on('pet:close', () => {
    quitApp();
  });

  ipcMain.on('pet:open-settings', () => {
    openSettingsUI();
  });
}

function updateMoodFromResponse(content: string): void {
  const lower = content.toLowerCase();

  if (lower.includes('开心') || lower.includes('高兴') || lower.includes('😊') || lower.includes('😄') || lower.includes('哈哈') || lower.includes('完成') || lower.includes('成功')) {
    petState.mood = 'happy';
    petState.animation = 'celebrate';
  } else if (lower.includes('思考') || lower.includes('想一想') || lower.includes('让我想想') || lower.includes('🤔') || lower.includes('嗯')) {
    petState.mood = 'thinking';
    petState.animation = 'think';
  } else if (lower.includes('好奇') || lower.includes('有趣') || lower.includes('哇') || lower.includes('🤨') || lower.includes('哦？')) {
    petState.mood = 'curious';
    petState.animation = 'curious';
  } else if (lower.includes('困') || lower.includes('睡') || lower.includes('晚安') || lower.includes('😴') || lower.includes('累')) {
    petState.mood = 'sleepy';
    petState.animation = 'sleep';
  } else if (lower.includes('担心') || lower.includes('错误') || lower.includes('失败') || lower.includes('😟') || lower.includes('抱歉') || lower.includes('对不起')) {
    petState.mood = 'concerned';
    petState.animation = 'concerned';
  } else if (lower.includes('自豪') || lower.includes('厉害') || lower.includes('棒') || lower.includes('😎') || lower.includes('搞定')) {
    petState.mood = 'proud';
    petState.animation = 'celebrate';
  } else {
    petState.mood = 'neutral';
    petState.animation = 'idle';
  }

  sendStateUpdate();
}

function applyConfigChanges(config: PetConfig): void {
  if (petWindow) {
    // 窗口保持全屏透明覆盖层，只更新宠物渲染尺寸
    const size = config.appearance.size === 'small' ? 150 : config.appearance.size === 'large' ? 280 : 200;
    petState.size = { width: size, height: size };
  }

  if (config.behavior.autoSleep) {
    startSleepTimer(config.behavior.sleepAfterMinutes);
  } else {
    clearSleepTimer();
  }

  if (config.behavior.randomActions) {
    startRandomActionTimer(config.behavior.actionIntervalMinutes);
  } else {
    clearRandomActionTimer();
  }

  if (config.behavior.followMouse) {
    startFollowMouseTimer();
  } else {
    clearFollowMouseTimer();
  }

  sendStateUpdate();
}

// ========== 定时器管理 ==========

async function startTimers(): Promise<void> {
  const config = await memoryService.getConfig();
  startIdleTimer();
  if (config.behavior.autoSleep) startSleepTimer(config.behavior.sleepAfterMinutes);
  if (config.behavior.randomActions) startRandomActionTimer(config.behavior.actionIntervalMinutes);
  if (config.behavior.followMouse) startFollowMouseTimer();
}

function clearTimers(): void {
  clearIdleTimer();
  clearSleepTimer();
  clearRandomActionTimer();
  clearFollowMouseTimer();
}

function startIdleTimer(): void {
  clearIdleTimer();
  idleTimer = setInterval(() => {
    if (!petState.isDragging && petState.animation === 'idle' && Math.random() < 0.15) {
      const moods: PetMood[] = ['curious', 'thinking', 'happy', 'excited', 'proud', 'neutral'];
      const mood = moods[Math.floor(Math.random() * moods.length)];
      petState.mood = mood;
      // 将心情映射为动画状态
      const moodToAnimation: Record<PetMood, PetAnimationState> = {
        happy: 'celebrate',
        excited: 'celebrate',
        curious: 'curious',
        thinking: 'think',
        sleepy: 'sleep',
        concerned: 'concerned',
        proud: 'bow',
        neutral: 'idle',
      };
      petState.animation = moodToAnimation[mood];
      sendStateUpdate();

      setTimeout(() => {
        petState.animation = 'idle';
        petState.mood = 'neutral';
        sendStateUpdate();
      }, 3000);
    }
  }, 12000);
}

function clearIdleTimer(): void {
  if (idleTimer) {
    clearInterval(idleTimer);
    idleTimer = null;
  }
}

function startSleepTimer(minutes: number): void {
  clearSleepTimer();
  sleepTimer = setTimeout(() => {
    if (!petState.isDragging) {
      petState.mood = 'sleepy';
      petState.animation = 'sleep';
      sendStateUpdate();
    }
  }, minutes * 60 * 1000);
}

function clearSleepTimer(): void {
  if (sleepTimer) {
    clearTimeout(sleepTimer);
    sleepTimer = null;
  }
}

function startRandomActionTimer(intervalMinutes: number): void {
  clearRandomActionTimer();
  randomActionTimer = setInterval(() => {
    if (!petState.isDragging && petWindow && Math.random() < 0.3) {
      // 随机主动发起对话或动作
      const actions = [
        () => {
          petState.mood = 'curious';
          petState.animation = 'curious';
          sendStateUpdate();
          sendNotification({
            id: `notif-${Date.now()}`,
            title: 'Claude',
            body: '嘿，休息一下吧？🍵',
            type: 'info',
          });
        },
        () => {
          petState.mood = 'thinking';
          petState.animation = 'think';
          sendStateUpdate();
        },
        () => {
          petState.mood = 'happy';
          petState.animation = 'celebrate';
          sendStateUpdate();
          sendNotification({
            id: `notif-${Date.now()}`,
            title: 'Claude',
            body: '完成得不错！🎉',
            type: 'success',
          });
        },
        () => {
          petState.mood = 'proud';
          petState.animation = 'bow';
          sendStateUpdate();
        },
        () => {
          petState.mood = 'excited';
          petState.animation = 'wave';
          sendStateUpdate();
          sendNotification({
            id: `notif-${Date.now()}`,
            title: 'Claude',
            body: '有新想法想跟你分享~ ✨',
            type: 'info',
          });
        },
        () => {
          petState.mood = 'sleepy';
          petState.animation = 'sleep';
          sendStateUpdate();
          sendNotification({
            id: `notif-${Date.now()}`,
            title: 'Claude',
            body: '有点困了... 😴',
            type: 'info',
          });
        },
      ];
      actions[Math.floor(Math.random() * actions.length)]();

      setTimeout(() => {
        petState.animation = 'idle';
        petState.mood = 'neutral';
        sendStateUpdate();
      }, 3000);
    }
  }, intervalMinutes * 60 * 1000);
}

function clearRandomActionTimer(): void {
  if (randomActionTimer) {
    clearInterval(randomActionTimer);
    randomActionTimer = null;
  }
}

function startFollowMouseTimer(): void {
  clearFollowMouseTimer();
  followMouseTimer = setInterval(() => {
    if (!petState.isDragging && petWindow && !petWindow.isDestroyed()) {
      const mousePos = screen.getCursorScreenPoint();
      // 转换为窗口内相对坐标（窗口覆盖整个显示器，原点 = bounds.x/y）
      const bounds = petWindow.getBounds();
      // 角色实际占位约为容器的 0.9 倍（contain 缩放后居中），用其居中跟随鼠标
      const halfW = petState.size.width / 2;
      const halfH = petState.size.height / 2;
      const newX = mousePos.x - bounds.x - halfW;
      const newY = mousePos.y - bounds.y - halfH;
      // 限制在窗口内
      petState.position = {
        x: Math.max(0, Math.min(bounds.width - petState.size.width, newX)),
        y: Math.max(0, Math.min(bounds.height - petState.size.height, newY)),
      };
      sendStateUpdate(); // Notify renderer to update pet position
    }
  }, 50); // Update at 20fps for smooth following
}

function clearFollowMouseTimer(): void {
  if (followMouseTimer) {
    clearInterval(followMouseTimer);
    followMouseTimer = null;
  }
}

// ========== 应用生命周期 ==========

app.whenReady().then(async () => {
  // 插件模式：不占 Dock（桌面宠物不该在程序坞里多一个 Electron），宿主退出时一起退出
  if (isPluginMode) {
    try {
      (app as unknown as { dock?: { hide(): void } }).dock?.hide();
    } catch {
      // ignore
    }
    const hostPid = Number(process.env.CLAUDE_PET_HOST_PID || 0);
    if (hostPid > 0 && Number.isFinite(hostPid)) {
      const hostWatch = setInterval(() => {
        try {
          process.kill(hostPid, 0);
        } catch {
          clearInterval(hostWatch);
          try {
            app.exit(0);
          } catch {
            // ignore
          }
        }
      }, 2000);
      hostWatch.unref?.();
    }
  }

  // 诊断：--eval-osa64=<base64> 执行 AppleScript 并写进日志
  const evalArg = process.argv.find((a) => a.startsWith('--eval-osa64='));
  const evalJxaArg = process.argv.find((a) => a.startsWith('--eval-jxa64='));
  if (evalArg || evalJxaArg) {
    try {
      const { runOsaNative } = require('./services/nativeOsa');
      const b64 = (evalArg || evalJxaArg || '').split('=')[1];
      const script = Buffer.from(b64, 'base64').toString('utf8');
      const language = evalJxaArg ? 'JavaScript' : 'AppleScript';
      const output = runOsaNative(script, language);
      fsSync.appendFileSync(
        path.join(app.getPath('logs'), 'main.log'),
        `[eval-osa] input=${script}\n${output}\n[/eval-osa]\n`
      );
    } catch (error) {
      const e = error as Error;
      fsSync.appendFileSync(
        path.join(app.getPath('logs'), 'main.log'),
        `[eval-osa] FAILED: ${e?.message || String(error)}\nSTACK: ${e?.stack || ''}\n[/eval-osa]\n`
      );
    }
    app.exit(0);
    return;
  }

  // 诊断：--test-type=文字 用真实粘贴链路往 TextEdit 里打一段中文再读回来，检查是否乱码
  const testTypeArg = process.argv.find((a) => a.startsWith('--test-type='));
  if (testTypeArg) {
    const logPath = path.join(app.getPath('logs'), 'main.log');
    const trace = (msg: string) => {
      try {
        fsSync.appendFileSync(logPath, `[test-type] ${msg}\n`);
      } catch {
        // 忽略
      }
    };
    try {
      const { AppLauncherService } = require('./services/appLauncher');
      const { runOsaNative } = require('./services/nativeOsa');
      const { spawn } = require('child_process');
      const launcher = new AppLauncherService();
      const text = decodeURIComponent(testTypeArg.split('=')[1] || '') || '你好世界';
      trace(`start text=${JSON.stringify(text)}`);

      spawn('open', ['-a', 'TextEdit'], { detached: true, stdio: 'ignore' }).unref();
      await new Promise((r) => setTimeout(r, 2500));
      trace('activated TextEdit');
      // TextEdit 首次启动会弹出打开文件的面板，Cmd+N 新建一个文档
      runOsaNative('tell application "System Events" to keystroke "n" using command down');
      await new Promise((r) => setTimeout(r, 1500));
      trace('created document');

      const typed = await launcher.screenType(text);
      trace(`typed result=${JSON.stringify(typed)}`);
      await new Promise((r) => setTimeout(r, 900));

      let roundtrip = '';
      try {
        roundtrip = runOsaNative(
          'tell application "System Events" to tell process "TextEdit" to get value of text area 1 of scroll area 1 of window 1'
        );
      } catch (error) {
        roundtrip = `<读回失败: ${(error as Error)?.message || String(error)}>`;
      }
      const back = (roundtrip || '').trim();
      const codepoints = Array.from(back)
        .slice(0, 40)
        .map((c) => (c.codePointAt(0) || 0).toString(16))
        .join(',');
      trace(
        `readback=${JSON.stringify(back)}\nmatch=${back === text}\ncodepoints=${codepoints}`
      );
    } catch (error) {
      trace(`FAILED ${(error as Error)?.message || String(error)}`);
      logError('test-type', error);
    }
    app.exit(0);
    return;
  }

  // 诊断：--shot=/tmp/x.png 把当前屏幕存成 PNG（调试用）
  const shotArg = process.argv.find((a) => a.startsWith('--shot='));
  if (shotArg) {
    try {
      const { screenshot } = require('./services/nativeScreen');
      const target = shotArg.slice('--shot='.length) || '/tmp/pet-screen.png';
      screenshot(target);
      logError('shot', `saved ${target}`);
    } catch (error) {
      logError('shot', error);
    }
    app.exit(0);
    return;
  }

  // 诊断：--test-music=应用名|歌名 实跑一遍并写日志
  const testMusicArg = process.argv.find((a) => a.startsWith('--test-music='));
  if (testMusicArg) {
    try {
      const { AppLauncherService } = require('./services/appLauncher');
      const launcher = new AppLauncherService();
      const payload = decodeURIComponent(testMusicArg.split('=')[1] || '');
      const [appName, ...rest] = payload.split('|');
      const result = await launcher.playMusicInApp(appName, rest.join('|'));
      fsSync.appendFileSync(
        path.join(app.getPath('logs'), 'main.log'),
        `[test-run] music ${JSON.stringify({ appName, song: rest.join('|') })}\n${JSON.stringify(result)}\n[/test-run]\n`
      );
    } catch (error) {
      logError('test-run', error);
    }
    app.exit(0);
    return;
  }

  // 诊断：--see-screen 请求屏幕权限并 OCR 屏幕，结果写入日志
  const seeArg = process.argv.find((a) => a === '--see-screen' || a.startsWith('--see-screen='));
  if (seeArg) {
    try {
      const { requestScreenAccess, ocrScreen } = require('./services/nativeScreen');
      const granted = requestScreenAccess();
      const query = seeArg.includes('=') ? seeArg.split('=')[1] : '';
      const result = ocrScreen(query);
      fsSync.appendFileSync(
        path.join(app.getPath('logs'), 'main.log'),
        `[see-screen] granted=${granted} query=${JSON.stringify(query)}\n${JSON.stringify(result)}\n[/see-screen]\n`
      );
    } catch (error) {
      const e = error as Error;
      fsSync.appendFileSync(
        path.join(app.getPath('logs'), 'main.log'),
        `[see-screen] FAILED: ${e?.message || String(error)}\n[/see-screen]\n`
      );
    }
    app.exit(0);
    return;
  }

  // 诊断：--space-next / --space-prev 切换桌面
  if (process.argv.includes('--space-next') || process.argv.includes('--space-prev')) {
    try {
      const { pressKey, screenshot } = require('./services/nativeScreen');
      const next = process.argv.includes('--space-next');
      pressKey(next ? 124 : 123, ['control']);
      await new Promise((r) => setTimeout(r, 1800));
      screenshot(next ? '/tmp/pet-space-next.png' : '/tmp/pet-space-prev.png');
      fsSync.appendFileSync(
        path.join(app.getPath('logs'), 'main.log'),
        `[space] ${next ? 'next' : 'prev'}\n`
      );
    } catch (error) {
      logError('space', error);
    }
    app.exit(0);
    return;
  }

  // 诊断：--click-dock=名字 点 Dock 图标，然后截屏
  const clickDockArg = process.argv.find((a) => a.startsWith('--click-dock='));
  if (clickDockArg) {
    try {
      const { runOsaNative } = require('./services/nativeOsa');
      const { clickAt, screenshot } = require('./services/nativeScreen');
      const target = decodeURIComponent(clickDockArg.slice('--click-dock='.length) || '微信');
      const script = `(function () {
        var se = Application('System Events');
        var dock = se.processes.byName('Dock');
        var lists = dock.lists();
        for (var i = 0; i < lists.length; i++) {
          var items = lists[i].uiElements();
          for (var j = 0; j < items.length; j++) {
            var it = items[j];
            var all = '';
            try { all += String(it.name()) + ' '; } catch (e) {}
            try { all += String(it.description()) + ' '; } catch (e) {}
            if (all.indexOf(${JSON.stringify(target)}) >= 0) {
              var pos = it.position(); var size = it.size();
              return JSON.stringify({ x: pos[0], y: pos[1], w: size[0], h: size[1] });
            }
          }
        }
        return '{}';
      })();`;
      const raw = runOsaNative(script, 'JavaScript');
      const pos = JSON.parse((raw || '{}').trim() || '{}');
      fsSync.appendFileSync(
        path.join(app.getPath('logs'), 'main.log'),
        `[click-dock] target=${target} pos=${JSON.stringify(pos)}\n`
      );
      if (pos.x !== undefined) {
        clickAt(Math.round(pos.x + pos.w / 2), Math.round(pos.y + pos.h / 2), 1);
        await new Promise((r) => setTimeout(r, 2500));
      }
      screenshot('/tmp/pet-after-dock.png');
    } catch (error) {
      logError('click-dock', error);
    }
    app.exit(0);
    return;
  }

  // 诊断：--wins 列出屏幕上的窗口，并试着单独截一个窗口
  if (process.argv.includes('--wins')) {
    try {
      const { winList, captureWindowLegacy, readClipboard, frontmostApp, preflightScreenAccess } =
        require('./services/nativeScreen');
      const list = winList();
      fsSync.appendFileSync(
        path.join(app.getPath('logs'), 'main.log'),
        `[wins] screenAccess=${JSON.stringify(preflightScreenAccess())}\n`
      );
      fsSync.appendFileSync(
        path.join(app.getPath('logs'), 'main.log'),
        `[wins] frontmost=${JSON.stringify(frontmostApp())}\n`
      );
      fsSync.appendFileSync(
        path.join(app.getPath('logs'), 'main.log'),
        `[wins] clipboard=${JSON.stringify(readClipboard().slice(0, 200))}\n`
      );
      fsSync.appendFileSync(
        path.join(app.getPath('logs'), 'main.log'),
        `[wins] ${JSON.stringify(list)}\n`
      );
      const wechat = list.find((w: any) => /WeChat|微信/.test(w.owner) && w.w > 300);
      if (wechat) {
        try {
          captureWindowLegacy(wechat.id, '/tmp/pet-legacy-window.png');
          fsSync.appendFileSync(
            path.join(app.getPath('logs'), 'main.log'),
            `[wins] legacy-capture id=${wechat.id}\n`
          );
        } catch (error) {
          fsSync.appendFileSync(
            path.join(app.getPath('logs'), 'main.log'),
            `[wins] legacy-capture failed ${String(error)}\n`
          );
        }
      }
    } catch (error) {
      logError('wins', error);
    }
    app.exit(0);
    return;
  }

  // 诊断：--shot-window=AppName|/tmp/x.png 截某个 App 自己的窗口
  const shotWindowArg = process.argv.find((a) => a.startsWith('--shot-window='));
  if (shotWindowArg) {
    try {
      const { screenshotWindow } = require('./services/nativeScreen');
      const raw = shotWindowArg.slice('--shot-window='.length) || 'WeChat|/tmp/pet-window.png';
      const sep = raw.indexOf('|');
      const targetApp = sep > 0 ? raw.slice(0, sep) : 'WeChat';
      const outPath = sep > 0 ? raw.slice(sep + 1) : '/tmp/pet-window.png';
      screenshotWindow(targetApp, outPath);
      fsSync.appendFileSync(
        path.join(app.getPath('logs'), 'main.log'),
        `[shot-window] app=${targetApp} path=${outPath}\n`
      );
    } catch (error) {
      logError('shot-window', error);
    }
    app.exit(0);
    return;
  }

  // 诊断：--shot-action=key:/tmp/x.png 播放指定动作后截图（验证身体比例一致）
  const shotActionArg = process.argv.find((a) => a.startsWith('--shot-action='));
  if (shotActionArg) {
    const spec = shotActionArg.slice('--shot-action='.length);
    const sep = spec.indexOf(':');
    const actionKey = sep >= 0 ? spec.slice(0, sep) : spec;
    const outPath = sep >= 0 ? spec.slice(sep + 1) : `/tmp/pet-action-${actionKey}.png`;
    try {
      await createPetWindow();
      setupIPC();
      await new Promise((r) => setTimeout(r, 2500));
      if (petWindow && !petWindow.isDestroyed()) {
        playPetAction(actionKey, 60000);
        await new Promise((r) => setTimeout(r, 1200));
        const img = await petWindow.webContents.capturePage();
        fsSync.writeFileSync(outPath, img.toPNG());
        fsSync.appendFileSync(
          path.join(app.getPath('logs'), 'main.log'),
          `[shot-action] ${actionKey} saved ${outPath}\n`
        );
      }
    } catch (error) {
      logError('shot-action', error);
    }
    app.exit(0);
    return;
  }

  // 诊断：--shot-pet=/tmp/x.png 截取桌宠窗口自己的画面（capturePage，不需要录屏权限）
  const shotPetArg = process.argv.find((a) => a.startsWith('--shot-pet='));
  if (shotPetArg) {
    const outPath = shotPetArg.slice('--shot-pet='.length) || '/tmp/pet-render.png';
    try {
      await createPetWindow();
      await new Promise((r) => setTimeout(r, 2500));
      if (petWindow && !petWindow.isDestroyed()) {
        const img = await petWindow.webContents.capturePage();
        fsSync.writeFileSync(outPath, img.toPNG());
        fsSync.appendFileSync(
          path.join(app.getPath('logs'), 'main.log'),
          `[shot-pet] saved ${outPath}\n`
        );
      }
    } catch (error) {
      logError('shot-pet', error);
    }
    app.exit(0);
    return;
  }

  // 诊断：--shot-pet-frames=/tmp/x.png 连续抓多帧（验证动画在逐帧播放）
  const shotFramesArg = process.argv.find((a) => a.startsWith('--shot-pet-frames='));
  if (shotFramesArg) {
    const outPath = shotFramesArg.slice('--shot-pet-frames='.length) || '/tmp/pet-frames.png';
    try {
      await createPetWindow();
      await new Promise((r) => setTimeout(r, 2500));
      if (petWindow && !petWindow.isDestroyed()) {
        // 只截桌宠所在区域
        const rect = { x: 60, y: 90, width: 260, height: 260 };
        const shots: Electron.NativeImage[] = [];
        for (let i = 0; i < 6; i++) {
          shots.push(await petWindow.webContents.capturePage(rect));
          await new Promise((r) => setTimeout(r, 180));
        }
        const size0 = shots[0].getSize();
        const w = size0.width;
        const h = size0.height;
        // 分别保存多张，便于逐帧对比
        shots.forEach((img, i) => {
          fsSync.writeFileSync(outPath.replace(/\.png$/, `-${i}.png`), img.toPNG());
        });
        fsSync.appendFileSync(
          path.join(app.getPath('logs'), 'main.log'),
          `[shot-pet-frames] saved ${outPath.replace(/\.png$/, '-*.png')} size=${w}x${h}\n`
        );
      }
    } catch (error) {
      logError('shot-pet-frames', error);
    }
    app.exit(0);
    return;
  }

  // 诊断：--test-panel 验证设置面板始终在屏幕正中间（不受桌宠位置影响）
  // 诊断：--test-interact 验证点击反应 + 空闲自动换动作
  const testInteractArg = process.argv.find((a) => a === '--test-interact');
  if (testInteractArg) {
    try {
      await createPetWindow();
      setupIPC();
      for (let i = 0; i < 60 && petActionCatalog.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 250));
      }
      const script = `
        (async () => {
          const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
          const label = () => document.querySelector('.pet-animation')?.getAttribute('aria-label') || '';
          const out = { before: label(), afterClick: '', afterIdle: '' };
          const el = document.querySelector('.pet-animation');
          if (!el) return { ...out, error: 'no pet' };
          const r = el.getBoundingClientRect();
          const base = { bubbles: true, cancelable: true, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: window };
          el.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
          await sleep(60);
          window.dispatchEvent(new MouseEvent('mouseup', { ...base, buttons: 0 }));
          el.dispatchEvent(new MouseEvent('click', { ...base, buttons: 0 }));
          await sleep(500);
          out.afterClick = label();
          // 等点击动作结束 + 空闲计时器触发
          await sleep(12000);
          out.afterIdle = label();
          return out;
        })()
      `;
      const result = await petWindow!.webContents.executeJavaScript(script);
      logError('test-interact', JSON.stringify(result, null, 2));
    } catch (error) {
      logError('test-interact', error);
    }
    app.exit(0);
    return;
  }

  // 诊断：--test-menu 验证动作菜单注册 + 中文动作能否播放
  const testMenuArg = process.argv.find((a) => a === '--test-menu');
  if (testMenuArg) {
    try {
      await createPetWindow();
      setupIPC();
      // 等渲染层加载完 manifest 并注册动作
      for (let i = 0; i < 60 && petActionCatalog.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 250));
      }
      const template = buildAppMenuTemplate() as Array<Record<string, any>>;
      const actionMenu = template.find((t) => String(t.label || '').startsWith('动作'));
      const categories = (actionMenu?.submenu as Array<Record<string, any>>) || [];
      const summary = {
        registered: petActionCatalog.length,
        topLevel: template.map((t) => t.label || t.type),
        categories: categories.map((c) => ({ label: c.label, count: (c.submenu as any[])?.length })),
      };
      // 播放一个中文动作，验证渲染层解析
      playPetAction('dance', 4000);
      await new Promise((r) => setTimeout(r, 1200));
      const state = await petWindow!.webContents.executeJavaScript(
        `({ label: document.querySelector('.pet-animation')?.getAttribute('aria-label') })`
      );
      logError('test-menu', JSON.stringify({ ...summary, state }, null, 2));
    } catch (error) {
      logError('test-menu', error);
    }
    app.exit(0);
    return;
  }

  const testPanelArg = process.argv.find((a) => a === '--test-panel');
  if (testPanelArg) {
    try {
      await createPetWindow();
      setupIPC();
      await new Promise((r) => setTimeout(r, 2500));
      if (petWindow && !petWindow.isDestroyed()) {
        const script = `
          (async () => {
            const out = { viewport: { w: window.innerWidth, h: window.innerHeight }, results: [] };
            const pet = document.querySelector('.pet-container');
            for (const [pos, name] of [['0px','left'], ['1270px','right'], ['center','middle']]) {
              // 把桌宠移到指定位置
              pet.style.left = pos === 'center' ? '600px' : pos;
              pet.style.top = '300px';
              await new Promise(r => requestAnimationFrame(r));

              // 触发设置面板（走真实 IPC 路径）
              window.petAPI?.openSettings?.();
              await new Promise(r => setTimeout(r, 1200));
              const panel = document.querySelector('.settings-panel');
              if (!panel) { out.results.push({ name, error: 'no panel' }); continue; }
              const r = panel.getBoundingClientRect();
              out.results.push({
                name,
                petLeft: pet.style.left,
                panelLeft: Math.round(r.left),
                panelTop: Math.round(r.top),
                panelW: Math.round(r.width),
                panelH: Math.round(r.height),
                centerX: Math.round(r.left + r.width / 2),
                centerY: Math.round(r.top + r.height / 2),
              });
              document.querySelector('.settings-panel .close-btn')?.click();
              await new Promise(r => setTimeout(r, 200));

              // 顺便验证聊天面板位置（应贴着桌宠，且在视口内）
              const chat = document.querySelector('.chat-panel');
              if (chat) {
                const cr = chat.getBoundingClientRect();
                out.results.push({
                  name: name + '-chat',
                  petLeft: pet.style.left,
                  chatLeft: Math.round(cr.left),
                  chatRight: Math.round(cr.right),
                  chatTop: Math.round(cr.top),
                  inViewport: cr.left >= -1 && cr.right <= viewport.w + 1,
                });
              }
            }
            return out;
          })()
        `;
        const result = await petWindow.webContents.executeJavaScript(script);
        fsSync.appendFileSync(
          path.join(app.getPath('logs'), 'main.log'),
          `[test-panel] ${JSON.stringify(result, null, 2)}\n`
        );
      }
    } catch (error) {
      logError('test-panel', error);
    }
    app.exit(0);
    return;
  }

  // 诊断：--test-drag= 模拟拖拽，测量 DOM 位置更新延迟
  const testDragArg = process.argv.find((a) => a === '--test-drag');
  if (testDragArg) {
    try {
      await createPetWindow();
      await new Promise((r) => setTimeout(r, 2500));
      if (petWindow && !petWindow.isDestroyed()) {
        const script = `
          (async () => {
            const el = document.querySelector('.pet-container');
            if (!el) return { error: 'no pet-container' };
            const rect = el.getBoundingClientRect();
            const startX = rect.left + rect.width / 2;
            const startY = rect.top + rect.height / 2;

            // 模拟按下
            const labelBefore = document.querySelector('.pet-animation')?.getAttribute('aria-label');
            // 先触发一个带 4 秒持续时间的动作，验证拖拽不会被它的超时打断
            window.petAPI?.playAction?.('dance', 4000);
            await new Promise(r => setTimeout(r, 600));
            el.dispatchEvent(new MouseEvent('mousedown', {
              clientX: startX, clientY: startY, bubbles: true, button: 0, buttons: 1
            }));
            await new Promise(r => setTimeout(r, 300));
            const labelDrag = document.querySelector('.pet-animation')?.getAttribute('aria-label');
            await new Promise(r => setTimeout(r, 3600));
            const labelAfterTimer = document.querySelector('.pet-animation')?.getAttribute('aria-label');
            await new Promise(r => setTimeout(r, 50));

            const before = el.style.left;
            const t0 = performance.now();
            const latencies = [];
            for (let i = 0; i < 30; i++) {
              const targetX = startX + (i + 1) * 8;
              const evTime = performance.now();
              window.dispatchEvent(new MouseEvent('mousemove', {
                clientX: targetX, clientY: startY, bubbles: true, buttons: 1
              }));
              // DOM 位置应立即被写入（无 transition 追赶）
              const applied = parseFloat(el.style.left);
              latencies.push(Math.round((performance.now() - evTime) * 100) / 100);
              await new Promise(r => requestAnimationFrame(r));
            }
            const after = el.style.left;
            window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, buttons: 0 }));
            await new Promise(r => setTimeout(r, 100));

            // 测试全屏边界：拖到四个极角
            const corners = [];
            for (const [dx, dy, name] of [[-9999, -9999, 'top-left'], [9999, -9999, 'top-right'], [-9999, 9999, 'bottom-left'], [9999, 9999, 'bottom-right']]) {
              el.dispatchEvent(new MouseEvent('mousedown', { clientX: startX, clientY: startY, bubbles: true, button: 0, buttons: 1 }));
              window.dispatchEvent(new MouseEvent('mousemove', { clientX: startX + dx, clientY: startY + dy, bubbles: true, buttons: 1 }));
              await new Promise(r => requestAnimationFrame(r));
              corners.push({ name, left: el.style.left, top: el.style.top });
              window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, buttons: 0 }));
              await new Promise(r => setTimeout(r, 30));
            }

            // 真实场景模拟：抓当前可见的宠物，拖到最左
            const cur = el.getBoundingClientRect();
            const curX = cur.left + cur.width / 2;
            const curY = cur.top + cur.height / 2;
            const leftEdgeTest = [];
            el.dispatchEvent(new MouseEvent('mousedown', { clientX: curX, clientY: curY, bubbles: true, button: 0, buttons: 1 }));
            for (let i = 0; i < 20; i++) {
              window.dispatchEvent(new MouseEvent('mousemove', { clientX: 0, clientY: curY, bubbles: true, buttons: 1 }));
              await new Promise(r => requestAnimationFrame(r));
              leftEdgeTest.push(el.style.left);
            }
            await new Promise(r => setTimeout(r, 300));
            const afterSettle = el.style.left;
            window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, buttons: 0 }));
            await new Promise(r => setTimeout(r, 200));
            const afterRelease = el.style.left;

            // 探测角色在 canvas 内的实际像素占位
            const cv = el.querySelector('canvas');
            let contentBox = null;
            if (cv) {
              const ctx2 = cv.getContext('2d');
              const dpr2 = cv.width / cv.getBoundingClientRect().width;
              const img = ctx2.getImageData(0, 0, cv.width, cv.height).data;
              let minX = cv.width, minY = cv.height, maxX = 0, maxY = 0, any = false;
              for (let yy = 0; yy < cv.height; yy += 2) {
                for (let xx = 0; xx < cv.width; xx += 2) {
                  if (img[(yy * cv.width + xx) * 4 + 3] > 16) {
                    any = true;
                    if (xx < minX) minX = xx;
                    if (yy < minY) minY = yy;
                    if (xx > maxX) maxX = xx;
                    if (yy > maxY) maxY = yy;
                  }
                }
              }
              if (any) contentBox = { x: minX / dpr2, y: minY / dpr2, width: (maxX - minX) / dpr2, height: (maxY - minY) / dpr2 };
            }

            // 逐角验证：角色实际像素位置是否贴住屏幕边缘
            const cornerCheck = [];
            for (const [dx, dy, name] of [[-9999, -9999, 'top-left'], [9999, -9999, 'top-right'], [-9999, 9999, 'bottom-left'], [9999, 9999, 'bottom-right']]) {
              const c0 = el.getBoundingClientRect();
              const px = c0.left + c0.width / 2;
              const py = c0.top + c0.height / 2;
              el.dispatchEvent(new MouseEvent('mousedown', { clientX: px, clientY: py, bubbles: true, button: 0, buttons: 1 }));
              window.dispatchEvent(new MouseEvent('mousemove', { clientX: px + dx, clientY: py + dy, bubbles: true, buttons: 1 }));
              await new Promise(r => requestAnimationFrame(r));
              const r = el.getBoundingClientRect();
              const cb = contentBox || { x: 0, y: 0, width: r.width, height: r.height };
              cornerCheck.push({
                name,
                containerLeft: Math.round(r.left * 100) / 100,
                containerTop: Math.round(r.top * 100) / 100,
                charLeft: Math.round((r.left + cb.x) * 100) / 100,
                charRight: Math.round((r.left + cb.x + cb.width) * 100) / 100,
                charBottom: Math.round((r.top + cb.y + cb.height) * 100) / 100,
              });
              window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, buttons: 0 }));
              await new Promise(r => setTimeout(r, 50));
            }

            return {
              before, after,
              animBefore: labelBefore,
              animDrag: labelDrag,
              animAfterTimer: labelAfterTimer,
              moved: before !== after,
              movedBy: parseFloat(after) - parseFloat(before),
              transition: getComputedStyle(el).transition,
              maxLatencyMs: Math.max(...latencies),
              avgLatencyMs: Math.round(latencies.reduce((a,b)=>a+b,0)/latencies.length*100)/100,
              windowSize: { w: window.innerWidth, h: window.innerHeight },
              contentBox,
              cornerCheck,
              leftEdge: {
                distinct: [...new Set(leftEdgeTest)],
                afterSettle,
                afterRelease,
              },
            };
          })()
        `;
        const result = await petWindow.webContents.executeJavaScript(script);
        fsSync.appendFileSync(
          path.join(app.getPath('logs'), 'main.log'),
          `[test-drag] ${JSON.stringify(result, null, 2)}\n`
        );
      }
    } catch (error) {
      logError('test-drag', error);
    }
    app.exit(0);
    return;
  }

  // 诊断：--probe-wechat=名字 只搜索不发送，把每一步 OCR 写进日志
  const probeWechatArg = process.argv.find((a) => a.startsWith('--probe-wechat='));
  if (probeWechatArg) {
    try {
      const { AppLauncherService } = require('./services/appLauncher');
      const name = decodeURIComponent(probeWechatArg.slice('--probe-wechat='.length) || '');
      const result = await new AppLauncherService().probeWeChatContact(name);
      fsSync.appendFileSync(
        path.join(app.getPath('logs'), 'main.log'),
        `[probe-wechat] name=${name}\n${JSON.stringify(result, null, 2)}\n[/probe-wechat]\n`
      );
    } catch (error) {
      logError('probe-wechat', error);
    }
    app.exit(0);
    return;
  }

  // 诊断：--dump-ax=应用名 / --dump-menu=应用名 把结果写进日志后退出
  const dumpAxArg = process.argv.find((a) => a.startsWith('--dump-ax='));
  const dumpMenuArg = process.argv.find((a) => a.startsWith('--dump-menu='));
  if (dumpAxArg || dumpMenuArg) {
    try {
      const { automationService } = require('./services/automation');
      const trusted = electron.systemPreferences.isTrustedAccessibilityClient(false);
      if (dumpMenuArg) {
        const target = dumpMenuArg.slice('--dump-menu='.length) || '波点音乐';
        const menu = await automationService.dumpMenuTree(target);
        fsSync.appendFileSync(
          path.join(app.getPath('logs'), 'main.log'),
          `[dump-menu] trusted=${trusted} target=${target}\n${menu}\n`
        );
      } else {
        const target = dumpAxArg.slice('--dump-ax='.length) || '波点音乐';
        const tree = await automationService.getAccessibilityTree(target);
        fsSync.appendFileSync(
          path.join(app.getPath('logs'), 'main.log'),
          `[dump-ax] trusted=${trusted} target=${target}\n${JSON.stringify(tree, null, 2)}\n`
        );
      }
    } catch (error) {
      logError('dump', error);
    }
    app.exit(0);
    return;
  }

  // 诊断：--test-boot 冒烟测试（检查外部运行时 / 渲染层 / 原生模块是否都正常）
  if (process.argv.includes('--test-boot')) {
    const report: Record<string, unknown> = {
      runtimeDir: process.env.CLAUDE_PET_RUNTIME_DIR || null,
      entry: __dirname,
      rendererPath: path.join(__dirname, '../renderer/index.html'),
    };
    try {
      report.rendererExists = fsSync.existsSync(report.rendererPath as string);
    } catch {
      report.rendererExists = false;
    }
    await createPetWindow();
    await new Promise((r) => setTimeout(r, 2500));
    try {
      const bounds = petWindow && !petWindow.isDestroyed() ? petWindow.getBounds() : null;
      report.windowBounds = bounds;
      report.windowVisible = petWindow && !petWindow.isDestroyed() ? petWindow.isVisible() : false;
      const dom = await petWindow.webContents.executeJavaScript(`
        (() => {
          const pet = document.querySelector('.pet-container');
          const r = pet ? pet.getBoundingClientRect() : null;
          return {
            title: document.title,
            hasPet: !!pet,
            petRect: r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null,
            bodyChildren: document.body ? document.body.children.length : -1,
          };
        })()
      `);
      report.dom = dom;
    } catch (error) {
      report.domError = String(error);
    }
    try {
      const { readClipboard, frontmostApp, winList } = require('./services/nativeScreen');
      report.clipboard = readClipboard().slice(0, 80);
      report.frontmost = frontmostApp();
      report.windowCount = winList().length;
    } catch (error) {
      report.nativeError = String(error);
    }
    fsSync.appendFileSync(
      path.join(app.getPath('logs'), 'main.log'),
      `[test-boot] ${JSON.stringify(report)}\n`
    );
    app.exit(0);
    return;
  }

  // 诊断：--test-ocr-stress 反复跑 OCR/截图，压测原生模块的稳定性
  //（历史上这里会因为 __block 变量的 use-after-free 随机 SIGSEGV，表现为桌宠突然消失）
  if (process.argv.includes('--test-ocr-stress')) {
    const nArg = process.argv.find((a) => a.startsWith('--n='));
    const rounds = Number(nArg ? nArg.slice(4) : 30);
    const report: Record<string, unknown> = { rounds };
    try {
      const { ocrScreen, screenshot } = require('./services/nativeScreen');
      let ok = 0;
      let fail = 0;
      const errors: string[] = [];
      const t0 = Date.now();
      for (let i = 0; i < rounds; i++) {
        try {
          const r = ocrScreen('');
          if (r && r.items) ok++;
          else fail++;
        } catch (error) {
          fail++;
          if (errors.length < 5) errors.push(String((error as Error)?.message || error).slice(0, 120));
        }
      }
      report.ocr = { ok, fail, ms: Date.now() - t0, errors };
      const t1 = Date.now();
      let shotOk = 0;
      for (let i = 0; i < Math.min(10, rounds); i++) {
        try {
          screenshot(`/tmp/pet-stress-${i}.png`);
          shotOk++;
        } catch (error) {
          if (errors.length < 8) errors.push('shot: ' + String((error as Error)?.message || error).slice(0, 100));
        }
      }
      report.screenshot = { ok: shotOk, ms: Date.now() - t1 };
      report.errors = errors;
    } catch (error) {
      report.fatal = String(error);
    }
    fsSync.appendFileSync(
      path.join(app.getPath('logs'), 'main.log'),
      `[ocr-stress] ${JSON.stringify(report)}\n`
    );
    app.exit(0);
    return;
  }

  await createPetWindow();
  createTray();
  setupIPC();
  await startTimers();

  // 分享版首次启动：没有 API Key 时自动打开设置并提示填自己的 key（只提示一次）
  setTimeout(async () => {
    try {
      const cfg = await memoryService.getConfig();
      if (cfg.firstRunShown) return;
      const key = (cfg.ai.apiKey || '').trim();
      const providerKeys = cfg.ai.providerKeys || {};
      const hasAnyKey = Boolean(key) || Object.values(providerKeys).some((v) => String(v || '').trim());
      // 先落盘标记：即使本次弹窗失败，也不会每次启动都弹
      await memoryService.updateConfig({ firstRunShown: true });
      if (!hasAnyKey) {
        openSettingsUI();
        sendNotification({
          id: `notif-first-run-${Date.now()}`,
          title: '第一次使用',
          body: '在「AI 设置」里填入你自己的 API Key 就能聊天啦',
          type: 'info',
          timeout: 8000,
        });
      }
    } catch {
      // 首次提示失败不影响正常使用
    }
  }, 3500);

  // 启动时记录辅助功能权限真实状态，方便排查
  setTimeout(() => {
    try {
      // 正常启动了 → 清掉「用户主动关」的标记，这样万一之后崩了看门狗会拉起来
      try {
        fsSync.rmSync(path.join(app.getPath('userData'), '.intentional-quit'), { force: true });
      } catch {
        // ignore
      }
      const trusted = electron.systemPreferences.isTrustedAccessibilityClient(false);
      let screenGranted = false;
      try {
        // 注意：require nativeScreen 会触发系统弹窗（只在没授权时弹）
        const { preflightScreenAccess } = require('./services/nativeScreen');
        screenGranted = preflightScreenAccess();
      } catch (error) {
        logError('permission', `screen read failed ${String(error)}`);
      }
      logError('permission', `accessibility trusted=${trusted} screenCapture=${screenGranted}`);
      // 没有权限时让系统弹一次授权提示（只会弹一次，之后去系统设置里开）
      if (!trusted) electron.systemPreferences.isTrustedAccessibilityClient(true);
    } catch (error) {
      logError('permission', error);
    }
  }, 2000);

  // 全局快捷键：显示/隐藏（插件模式下不抢系统快捷键，避免和宿主/其他版本冲突）
  if (!isPluginMode) globalShortcut.register('CommandOrControl+Shift+P', togglePetVisibility);

  // 全局快捷键：切换跟随鼠标
  if (!isPluginMode) globalShortcut.register('CommandOrControl+Shift+M', async () => {
    const config = await memoryService.getConfig();
    const newFollowMouse = !config.behavior.followMouse;
    await memoryService.updateConfig({
      behavior: { ...config.behavior, followMouse: newFollowMouse }
    });
    applyConfigChanges({ ...config, behavior: { ...config.behavior, followMouse: newFollowMouse } });
    // Notify renderer
    if (petWindow && !petWindow.isDestroyed()) {
      petWindow.webContents.send('pet:config-updated', { ...config, behavior: { ...config.behavior, followMouse: newFollowMouse } });
    }
  });

  app.on('activate', async () => {
    if (BrowserWindowConstructor.getAllWindows().length === 0) await createPetWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (!skipIntentionalQuitMark) markIntentionalQuit();
  isQuitting = true;
  clearTimers();
  try {
    fileOps.closeAllWatchers();
  } catch {
    // ignore
  }
  try {
    memoryService.close();
  } catch {
    // ignore
  }
  try {
    // 第二实例抢锁失败时 app 还没 ready，这里调会抛异常
    globalShortcut.unregisterAll();
  } catch {
    // ignore
  }
});

// 处理第二实例启动
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  skipIntentionalQuitMark = true;
  app.quit();
} else {
  app.on('second-instance', () => {
    if (petWindow) {
      if (petWindow.isMinimized()) petWindow.restore();
      petWindow.focus();
      petWindow.show();
    }
  });
}