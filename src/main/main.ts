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

// 在 CommonJS 中 __dirname 会在运行时可用
declare const __dirname: string;
const isDev = process.env.NODE_ENV === 'development';

// 服务实例
const memoryService = MemoryService.getInstance();
const fileOps = new FileOpsService();
const appLauncher = new AppLauncherService();
const aiService = new AIService();

// 窗口引用
let petWindow: typeof BrowserWindowConstructor | null = null;
let tray: typeof TrayConstructor | null = null;
let isQuitting = false;

/** 退出应用：先销毁置顶窗口，避免关闭事件被拦截导致退不掉 */
function quitApp(): void {
  if (isQuitting) return;
  isQuitting = true;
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

async function createPetWindow(): Promise<void> {
  const workArea = screen.getPrimaryDisplay().workArea;
  const { width, height } = workArea;
  const config = await memoryService.getConfig();
  const size = config.appearance.size === 'small' ? 150 : config.appearance.size === 'large' ? 280 : 200;

  // 使用全屏透明覆盖层，宠物在层内用坐标定位（聊天/设置面板也才能显示出来）
  petWindow = new BrowserWindowConstructor({
    width,
    height,
    x: workArea.x,
    y: workArea.y,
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
  if (process.platform === 'darwin') app.focus({ steal: true });
  petWindow.focus();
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
function buildAppMenuTemplate(): Array<Record<string, unknown>> {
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

function sendStateUpdate(): void {
  if (petWindow) {
    petWindow.webContents.send('pet:state-update', petState);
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
    petState.position = position;
  });

  ipcMain.on('pet:set-ignore-mouse', (_, ignore: boolean) => {
    petWindow?.setIgnoreMouseEvents(ignore, { forward: true });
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

  ipcMain.on('pet:set-animation', (_, animation: PetAnimationState) => {
    petState.animation = animation;
    sendStateUpdate();
  });

  ipcMain.on('pet:drag-start', () => {
    petState.isDragging = true;
    petState.animation = 'drag';
    sendStateUpdate();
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
      // Center the pet on the mouse cursor (within the full-screen window)
      const newX = mousePos.x - petState.size.width / 2;
      const newY = mousePos.y - petState.size.height / 2;
      petState.position = { x: newX, y: newY };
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
      const { winList, captureWindowLegacy } = require('./services/nativeScreen');
      const list = winList();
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

  await createPetWindow();
  createTray();
  setupIPC();
  await startTimers();

  // 启动时记录辅助功能权限真实状态，方便排查
  setTimeout(() => {
    try {
      const trusted = electron.systemPreferences.isTrustedAccessibilityClient(false);
      logError('permission', `accessibility trusted=${trusted}`);
      // 没有权限时让系统弹一次授权提示（只会弹一次，之后去系统设置里开）
      if (!trusted) electron.systemPreferences.isTrustedAccessibilityClient(true);
    } catch (error) {
      logError('permission', error);
    }
  }, 2000);

  // 全局快捷键：显示/隐藏
  globalShortcut.register('CommandOrControl+Shift+P', togglePetVisibility);

  // 全局快捷键：切换跟随鼠标
  globalShortcut.register('CommandOrControl+Shift+M', async () => {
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
  globalShortcut.unregisterAll();
});

// 处理第二实例启动
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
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