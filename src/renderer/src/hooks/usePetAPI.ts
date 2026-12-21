import { useMemo } from 'react';
import type { PetState, Message, UserMemory, FileOperation, FileOperationResult, AppLaunchRequest, AppLaunchResult, PetConfig, NotificationData, SystemInfo } from '@shared/types';

// 类型定义 window.petAPI
declare global {
  interface Window {
    petAPI: {
      onStateUpdate: (callback: (state: PetState) => void) => () => void;
      onMessage: (callback: (message: Message) => void) => () => void;
      onNotification: (callback: (notification: NotificationData) => void) => () => void;
      onFileOpResult: (callback: (result: FileOperationResult) => void) => () => void;
      onAppLaunchResult: (callback: (result: AppLaunchResult) => void) => () => void;
      onConfigUpdate: (callback: (config: PetConfig) => void) => () => void;
      onOpenChat: (callback: () => void) => () => void;
      onOpenSettingsUI: (callback: () => void) => () => void;
      move: (position: { x: number; y: number }) => void;
      setIgnoreMouse: (ignore: boolean) => void;
      syncMouseRegions: (regions: Array<{ x: number; y: number; width: number; height: number }>) => void;
      resize: (size: { width: number; height: number }) => void;
      setMood: (mood: PetState['mood']) => void;
      setAnimation: (animation: PetState['animation']) => void;
      dragStart: () => void;
      dragEnd: () => void;
      sendMessage: (message: string, attachments?: string[]) => Promise<Message>;
      requestFileOp: (operation: FileOperation) => Promise<FileOperationResult>;
      requestAppLaunch: (request: AppLaunchRequest) => Promise<AppLaunchResult>;
      saveMemory: (memory: Omit<UserMemory, 'id' | 'createdAt' | 'updatedAt' | 'accessCount' | 'lastAccessedAt'>) => Promise<UserMemory>;
      loadMemories: (options?: { type?: UserMemory['type']; limit?: number }) => Promise<UserMemory[]>;
      deleteMemory: (id: string) => Promise<boolean>;
      getConfig: () => Promise<PetConfig>;
      updateConfig: (updates: Partial<PetConfig>) => Promise<PetConfig>;
      testAIConnection: (aiConfig?: Partial<PetConfig['ai']>) => Promise<{ ok: boolean; reply?: string; error?: string }>;
      toggleAlwaysOnTop: () => void;
      minimize: () => void;
      close: () => void;
      openSettings: () => void;
      showContextMenu: () => void;
      registerActions: (actions: Array<{ key: string; name: string; category: string }>) => void;
      playAction: (action: string, duration?: number) => void;
      quitApp: (appName: string) => Promise<{ success: boolean; error?: string }>;
      openExternal: (url: string) => Promise<boolean>;
      platform: string;
      versions: NodeJS.ProcessVersions;
    };
  }
}

export function usePetAPI() {
  const petAPI = useMemo(() => {
    if (typeof window !== 'undefined' && window.petAPI) {
      return window.petAPI;
    }
    // 开发环境 mock
    return {
      onStateUpdate: (cb: (state: PetState) => void) => {
        cb({
          position: { x: 100, y: 100 },
          size: { width: 200, height: 200 },
          mood: 'neutral',
          animation: 'idle',
          isDragging: false,
          isAlwaysOnTop: true,
          opacity: 1,
          scale: 1,
        });
        return () => {};
      },
      onMessage: () => () => {},
      onNotification: () => () => {},
      onFileOpResult: () => () => {},
      onAppLaunchResult: () => () => {},
      onConfigUpdate: () => () => {},
      onOpenChat: () => () => {},
      onOpenSettingsUI: () => () => {},
      move: () => {},
      resize: () => {},
      setMood: () => {},
      setAnimation: () => {},
      dragStart: () => {},
      dragEnd: () => {},
      sendMessage: async (msg: string) => ({
        id: `msg-${Date.now()}`,
        role: 'assistant' as const,
        content: `收到: ${msg}`,
        timestamp: Date.now(),
      }),
      requestFileOp: async () => ({ success: true, operation: { type: 'read', path: '' } }),
      requestAppLaunch: async () => ({ success: true, request: { appName: '' } }),
      saveMemory: async (m) => ({ ...m, id: '1', createdAt: Date.now(), updatedAt: Date.now(), accessCount: 0, lastAccessedAt: Date.now() }),
      loadMemories: async () => [],
      deleteMemory: async () => true,
      getConfig: async () => ({
        name: 'Claude',
        personality: {
          name: 'Claude',
          traits: ['好奇', '乐于助人'],
          speakingStyle: '自然',
          interests: ['编程'],
          quirks: ['思考时眨眼'],
          systemPrompt: '',
        },
        appearance: { theme: 'dark', size: 'medium', animations: true, particles: true },
        behavior: { autoSleep: true, sleepAfterMinutes: 5, followMouse: false, bounceOnEdge: true, randomActions: true, actionIntervalMinutes: 10 },
        ai: { provider: 'local', model: 'llama3.2:3b', temperature: 0.8, maxTokens: 2000, useTools: true },
      }),
      updateConfig: async (u) => u as PetConfig,
      testAIConnection: async () => ({ ok: true, reply: '连接成功' }),
      toggleAlwaysOnTop: () => {},
      minimize: () => {},
      close: () => {},
      openSettings: () => {},
      showContextMenu: () => {},
      registerActions: () => {},
      playAction: () => {},
      quitApp: async () => ({ success: true }),
      openExternal: async () => false,
      platform: 'darwin',
      versions: process.versions,
    };
  }, []);

  return { petAPI };
}