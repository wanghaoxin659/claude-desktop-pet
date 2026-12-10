import React, { useState, useEffect, useRef, useCallback } from 'react';
import { PetCharacter } from './components/PetCharacter';
import { ChatPanel, type ChatPanelRef } from './components/ChatPanel';
import { SettingsPanel } from './components/SettingsPanel';
import { NotificationToast } from './components/NotificationToast';
import { usePetAPI } from './hooks/usePetAPI';
import type { PetState, Message, NotificationData, PetConfig } from '@shared/types';

export function PetApp() {
  const [petState, setPetState] = useState<PetState>({
    position: { x: 80, y: 120 },
    size: { width: 140, height: 140 },
    mood: 'neutral',
    animation: 'idle',
    isDragging: false,
    isAlwaysOnTop: true,
    opacity: 1,
    scale: 1,
  });

  const [messages, setMessages] = useState<Message[]>([]);
  const [showChat, setShowChat] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [notifications, setNotifications] = useState<NotificationData[]>([]);
  const [config, setConfig] = useState<PetConfig | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isThinking, setIsThinking] = useState(false);

  const petRef = useRef<HTMLDivElement>(null);
  const chatRef = useRef<ChatPanelRef>(null);
  const dragStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const draggingRef = useRef(false);
  const { petAPI } = usePetAPI();

  const focusChat = useCallback(() => {
    window.setTimeout(() => chatRef.current?.focusInput(), 80);
  }, []);

  // 初始化
  useEffect(() => {
    const unsubState = petAPI.onStateUpdate(setPetState);
    const unsubMessage = petAPI.onMessage((msg) => {
      setMessages((prev) => [...prev, msg]);
      setShowChat(true);
    });
    const unsubNotif = petAPI.onNotification((notif) => {
      setNotifications((prev) => [...prev, notif]);
      setTimeout(() => {
        setNotifications((prev) => prev.filter((n) => n.id !== notif.id));
      }, notif.timeout || 5000);
    });
    const unsubConfig = petAPI.onConfigUpdate((cfg) => setConfig(cfg));
    const unsubOpenChat = petAPI.onOpenChat(() => {
      setShowChat(true);
      focusChat();
    });
    const unsubOpenSettings = petAPI.onOpenSettingsUI(() => {
      setShowSettings(true);
    });

    // 加载配置（失败时也要让桌宠出现，不能卡在加载界面）
    petAPI
      .getConfig()
      .then((cfg) => {
        setConfig(cfg);
      })
      .catch((error) => {
        console.error('Failed to load config:', error);
      })
      .finally(() => {
        setIsLoading(false);
      });

    return () => {
      unsubState();
      unsubMessage();
      unsubNotif();
      unsubConfig();
      unsubOpenChat();
      unsubOpenSettings();
    };
  }, [petAPI, focusChat]);

  // 主题跟随设置
  useEffect(() => {
    const theme = config?.appearance.theme || 'auto';
    const resolved = theme === 'auto'
      ? (window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
      : theme;
    document.documentElement.setAttribute('data-theme', resolved);
  }, [config?.appearance.theme]);

  // 拖拽处理
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return;
    if (showChat || showSettings) return;

    petAPI.dragStart();
    draggingRef.current = true;
    setPetState((prev) => ({ ...prev, isDragging: true }));

    dragStartRef.current = {
      x: e.clientX - petState.position.x,
      y: e.clientY - petState.position.y,
    };

    const handleMove = (moveEvent: MouseEvent) => {
      // 兜底：如果鼠标键已松开（比如在窗口外松开），结束拖拽
      if ((moveEvent.buttons & 1) === 0) {
        handleUp();
        return;
      }
      const newX = moveEvent.clientX - dragStartRef.current.x;
      const newY = moveEvent.clientY - dragStartRef.current.y;
      petAPI.move({ x: newX, y: newY });
      setPetState((prev) => ({ ...prev, position: { x: newX, y: newY } }));
    };

    const handleUp = () => {
      petAPI.dragEnd();
      draggingRef.current = false;
      setPetState((prev) => ({ ...prev, isDragging: false }));
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
      window.removeEventListener('blur', handleUp);
    };

    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    window.addEventListener('blur', handleUp);
  }, [petAPI, petState.position, showChat, showSettings]);

  // 全屏透明层默认点击穿透；只有鼠标悬停在宠物/面板上时才接收事件
  useEffect(() => {
    let ignoring = true;
    const onMove = (e: MouseEvent) => {
      if (draggingRef.current) return;
      const el = e.target as HTMLElement | null;
      const interactive = !!(
        el && el.closest && el.closest('.pet-character, .chat-panel, .settings-panel, .toast, .hint-tooltip')
      );
      if (ignoring === interactive) {
        ignoring = !interactive;
        petAPI.setIgnoreMouse(ignoring);
      }
    };
    window.addEventListener('mousemove', onMove);
    return () => window.removeEventListener('mousemove', onMove);
  }, [petAPI]);

  // 双击桌宠：唤出 / 收起小小输入框
  const handleDoubleClick = useCallback(() => {
    if (showSettings) return;
    if (showChat) {
      setShowChat(false);
      return;
    }
    petAPI.setMood('happy');
    petAPI.setAnimation('celebrate');
    setShowChat(true);
    focusChat();
  }, [petAPI, focusChat, showChat, showSettings]);

  // 单击互动
  const handleClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    const interactions = [
      () => {
        petAPI.setMood('happy');
        petAPI.setAnimation('celebrate');
      },
      () => {
        petAPI.setMood('excited');
        petAPI.setAnimation('wave');
      },
      () => {
        petAPI.setMood('proud');
        petAPI.setAnimation('bow');
      },
      () => {
        petAPI.setMood('curious');
        petAPI.setAnimation('curious');
      },
    ];
    interactions[Math.floor(Math.random() * interactions.length)]();
  }, [petAPI]);

  // 右键：打开和托盘一样的菜单
  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    petAPI.showContextMenu();
  }, [petAPI]);

  // 发送消息
  const handleSendMessage = useCallback(async (content: string, attachments?: string[]) => {
    if (!content.trim() && (!attachments || attachments.length === 0)) return;

    setShowChat(true);
    setIsThinking(true);
    try {
      await petAPI.sendMessage(content, attachments);
    } catch (error) {
      console.error('Failed to send message:', error);
    } finally {
      setIsThinking(false);
    }
  }, [petAPI]);

  const handleCloseChat = useCallback(() => {
    setShowChat(false);
  }, []);

  const handleOpenSettings = useCallback(() => {
    petAPI.openSettings();
  }, [petAPI]);

  const handleCloseSettings = useCallback(() => {
    setShowSettings(false);
  }, []);

  const handleUpdateConfig = useCallback(async (updates: Partial<PetConfig>) => {
    const newConfig = await petAPI.updateConfig(updates);
    setConfig(newConfig);
    return newConfig;
  }, [petAPI]);

  useEffect(() => {
    if (!showSettings) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowSettings(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showSettings]);

  const dismissNotification = useCallback((id: string) => {
    setNotifications((prev) => prev.filter((n) => n.id !== id));
  }, []);

  if (isLoading) {
    return (
      <div className="loading-screen">
        <div className="loading-spinner" />
        <p>唤醒 Claude 中...</p>
      </div>
    );
  }

  return (
    <div
      ref={petRef}
      className={`pet-container ${petState.isDragging ? 'dragging' : ''}`}
      style={{
        width: petState.size.width,
        height: petState.size.height,
        left: petState.position.x,
        top: petState.position.y,
        opacity: petState.opacity,
      }}
      onMouseDown={handleMouseDown}
      onDoubleClick={handleDoubleClick}
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* 主角色 */}
      <PetCharacter
        mood={petState.mood}
        animation={petState.animation}
        size={Math.min(petState.size.width, petState.size.height)}
        config={config}
        direction={petState.position.x < (typeof window !== 'undefined' ? window.innerWidth : 1920) / 2 ? 'right' : 'left'}
        onClick={handleClick}
        onContextMenu={handleContextMenu}
      />

      {/* 聊天气泡 + 小输入框 */}
      {showChat && !showSettings && (
        <ChatPanel
          ref={chatRef}
          messages={messages}
          onSendMessage={handleSendMessage}
          onClose={handleCloseChat}
          onOpenSettings={handleOpenSettings}
          petMood={petState.mood}
          config={config}
          petPosition={petState.position}
          petSize={petState.size}
          isThinking={isThinking}
        />
      )}

      {/* 设置面板（直接在全屏层内显示） */}
      {showSettings && (
        <SettingsPanel
          config={config}
          onUpdate={handleUpdateConfig}
          onClose={handleCloseSettings}
        />
      )}

      {/* 通知 */}
      {notifications.map((notif) => (
        <NotificationToast
          key={notif.id}
          notification={notif}
          onDismiss={dismissNotification}
        />
      ))}
    </div>
  );
}
