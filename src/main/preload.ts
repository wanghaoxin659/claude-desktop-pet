/**
 * Preload 脚本 - 安全地暴露 API 给渲染进程
 */
import { contextBridge, ipcRenderer } from 'electron';
import type {
  PetState,
  PetPosition,
  PetSize,
  PetMood,
  PetAnimationState,
  Message,
  UserMemory,
  FileOperation,
  FileOperationResult,
  AppLaunchRequest,
  AppLaunchResult,
  PetConfig,
  NotificationData,
  SystemInfo,
} from '@shared/types';

// 类型安全的 IPC 通道
const channels = {
  // Main -> Renderer
  onStateUpdate: 'pet:state-update',
  onMessage: 'pet:message',
  onMemoryUpdate: 'pet:memory-update',
  onNotification: 'pet:notification',
  onFileOpResult: 'pet:file-operation-result',
  onAppLaunchResult: 'pet:app-launch-result',
  onSystemInfo: 'pet:system-info',
  onConfigUpdate: 'pet:config-updated',
  onOpenChat: 'pet:open-chat',
  onOpenSettingsUI: 'pet:open-settings-ui',

  // Renderer -> Main
  move: 'pet:move',
  setIgnoreMouse: 'pet:set-ignore-mouse',
  syncMouseRegions: 'pet:sync-mouse-regions',
  resize: 'pet:resize',
  setMood: 'pet:set-mood',
  setAnimation: 'pet:set-animation',
  onSetAnimation: 'pet:on-set-animation',
  onSetMood: 'pet:on-set-mood',
  sendMessage: 'pet:send-message',
  requestFileOp: 'pet:request-file-op',
  requestAppLaunch: 'pet:request-app-launch',
  saveMemory: 'pet:save-memory',
  loadMemories: 'pet:load-memories',
  deleteMemory: 'pet:delete-memory',
  getConfig: 'pet:get-config',
  updateConfig: 'pet:update-config',
  toggleAlwaysOnTop: 'pet:toggle-always-on-top',
  minimize: 'pet:minimize',
  close: 'pet:close',
  openSettings: 'pet:open-settings',
  dragStart: 'pet:drag-start',
  dragEnd: 'pet:drag-end',
  showContextMenu: 'pet:show-context-menu',
  registerActions: 'pet:register-actions',
  playAction: 'pet:play-action',
  testAI: 'pet:test-ai',
  quitApp: 'pet:quit-app',
  openExternal: 'pet:open-external',
  clickAt: 'pet:click-at',
  typeText: 'pet:type-text',
  pressKey: 'pet:press-key',
  scroll: 'pet:scroll',
  getMousePosition: 'pet:get-mouse-position',
  captureScreen: 'pet:capture-screen',
  ocrScreen: 'pet:ocr-screen',
  findTextOnScreen: 'pet:find-text-on-screen',
} as const;

contextBridge.exposeInMainWorld('petAPI', {
  // 状态订阅
  onStateUpdate: (callback: (state: PetState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: PetState) => callback(state);
    ipcRenderer.on(channels.onStateUpdate, listener);
    return () => ipcRenderer.removeListener(channels.onStateUpdate, listener);
  },

  onMessage: (callback: (message: Message) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, message: Message) => callback(message);
    ipcRenderer.on(channels.onMessage, listener);
    return () => ipcRenderer.removeListener(channels.onMessage, listener);
  },

  onNotification: (callback: (notification: NotificationData) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, notification: NotificationData) => callback(notification);
    ipcRenderer.on(channels.onNotification, listener);
    return () => ipcRenderer.removeListener(channels.onNotification, listener);
  },

  onFileOpResult: (callback: (result: FileOperationResult) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, result: FileOperationResult) => callback(result);
    ipcRenderer.on(channels.onFileOpResult, listener);
    return () => ipcRenderer.removeListener(channels.onFileOpResult, listener);
  },

  onAppLaunchResult: (callback: (result: AppLaunchResult) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, result: AppLaunchResult) => callback(result);
    ipcRenderer.on(channels.onAppLaunchResult, listener);
    return () => ipcRenderer.removeListener(channels.onAppLaunchResult, listener);
  },

  onConfigUpdate: (callback: (config: PetConfig) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, config: PetConfig) => callback(config);
    ipcRenderer.on(channels.onConfigUpdate, listener);
    return () => ipcRenderer.removeListener(channels.onConfigUpdate, listener);
  },

  onOpenChat: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on(channels.onOpenChat, listener);
    return () => ipcRenderer.removeListener(channels.onOpenChat, listener);
  },

  onOpenSettingsUI: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on(channels.onOpenSettingsUI, listener);
    return () => ipcRenderer.removeListener(channels.onOpenSettingsUI, listener);
  },

  // 状态控制
  move: (position: PetPosition) => ipcRenderer.send(channels.move, position),
  setIgnoreMouse: (ignore: boolean) => ipcRenderer.send(channels.setIgnoreMouse, ignore),
  // 上报可交互区域，由主进程用真实光标位置独立决定是否穿透
  syncMouseRegions: (regions: Array<{ x: number; y: number; width: number; height: number }>) =>
    ipcRenderer.send(channels.syncMouseRegions, regions),
  resize: (size: PetSize) => ipcRenderer.send(channels.resize, size),
  setMood: (mood: PetMood) => ipcRenderer.send(channels.setMood, mood),
  setAnimation: (animation: PetAnimationState, duration?: number) => ipcRenderer.send(channels.setAnimation, { animation, duration }),
  onSetAnimation: (callback: (data: { animation: PetAnimationState; duration?: number }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { animation: PetAnimationState; duration?: number }) => callback(data);
    ipcRenderer.on(channels.onSetAnimation, listener);
    return () => ipcRenderer.removeListener(channels.onSetAnimation, listener);
  },
  onSetMood: (callback: (mood: PetMood) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, mood: PetMood) => callback(mood);
    ipcRenderer.on(channels.onSetMood, listener);
    return () => ipcRenderer.removeListener(channels.onSetMood, listener);
  },
  dragStart: () => ipcRenderer.send(channels.dragStart),
  dragEnd: () => ipcRenderer.send(channels.dragEnd),

  // 消息发送
  sendMessage: (message: string, attachments?: string[]) =>
    ipcRenderer.invoke(channels.sendMessage, { message, attachments }),

  // 文件操作
  requestFileOp: (operation: FileOperation) => ipcRenderer.invoke(channels.requestFileOp, operation),

  // 应用启动
  requestAppLaunch: (request: AppLaunchRequest) => ipcRenderer.invoke(channels.requestAppLaunch, request),

  // 记忆
  saveMemory: (memory: Omit<UserMemory, 'id' | 'createdAt' | 'updatedAt' | 'accessCount' | 'lastAccessedAt'>) =>
    ipcRenderer.invoke(channels.saveMemory, memory),
  loadMemories: (options?: { type?: UserMemory['type']; limit?: number }) =>
    ipcRenderer.invoke(channels.loadMemories, options),
  deleteMemory: (id: string) => ipcRenderer.invoke(channels.deleteMemory, id),

  // 配置
  getConfig: () => ipcRenderer.invoke(channels.getConfig),
  updateConfig: (updates: Partial<PetConfig>) => ipcRenderer.invoke(channels.updateConfig, updates),
  testAIConnection: (aiConfig?: Partial<PetConfig['ai']>) => ipcRenderer.invoke(channels.testAI, aiConfig),

  // 窗口控制
  toggleAlwaysOnTop: () => ipcRenderer.send(channels.toggleAlwaysOnTop),
  minimize: () => ipcRenderer.send(channels.minimize),
  close: () => ipcRenderer.send(channels.close),
  openSettings: () => ipcRenderer.send(channels.openSettings),
  showContextMenu: () => ipcRenderer.send(channels.showContextMenu),
  registerActions: (actions: Array<{ key: string; name: string; category: string }>) =>
    ipcRenderer.send(channels.registerActions, actions),
  playAction: (action: string, duration?: number) =>
    ipcRenderer.send(channels.playAction, { action, duration }),
  openExternal: (url: string) => ipcRenderer.invoke(channels.openExternal, url),

  // 工具函数
  platform: process.platform,
  versions: process.versions,
});

console.log('[Preload] petAPI exposed');