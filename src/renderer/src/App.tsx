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
  // 角色实际占位（相对画布左上角），用于精确边界限制：让角色完整贴住屏幕边缘
  const contentBoxRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
  const { petAPI } = usePetAPI();

  const focusChat = useCallback(() => {
    window.setTimeout(() => chatRef.current?.focusInput(), 80);
  }, []);

  // 初始化
  useEffect(() => {
    // 合并式更新：position 始终以渲染层为准（主进程的位置可能落后于拖拽中的 DOM），
    // 否则主进程广播会把桌宠位置拉回去，导致「拖不到最左边」
    const unsubState = petAPI.onStateUpdate((s: PetState) => {
      setPetState((prev) => ({
        ...prev,
        ...s,
        // 拖拽期间姿态必须保持「悬空」，任何广播都不能把它打断
        animation: draggingRef.current ? 'drag' : s.animation,
        isDragging: draggingRef.current ? true : s.isDragging,
        position: draggingRef.current ? prev.position : s.position,
      }));
    });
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

  // 单击互动：点击时给予明确的点击反馈动画
  const lastClickAtRef = useRef(0);
  const triggerClickReaction = useCallback(() => {
    const now = Date.now();
    // 防止 mouseup 和 click 两个事件重复触发
    if (now - lastClickAtRef.current < 400) return;
    lastClickAtRef.current = now;
    const clickReactions = [
      // 轻触反应：害羞/好奇
      () => { petAPI.setMood('shy'); petAPI.setAnimation('shy', 4000); },
      () => { petAPI.setMood('curious'); petAPI.setAnimation('curious', 4000); },
      () => { petAPI.setMood('curious'); petAPI.setAnimation('look', 3000); },
      () => { petAPI.setMood('shy'); petAPI.setAnimation('rubeyes', 3000); },
      // 开心反应：挥手/庆祝/跳舞
      () => { petAPI.setMood('happy'); petAPI.setAnimation('wave', 4000); },
      () => { petAPI.setMood('happy'); petAPI.setAnimation('celebrate', 5000); },
      () => { petAPI.setMood('excited'); petAPI.setAnimation('dance', 6000); },
      () => { petAPI.setMood('proud'); petAPI.setAnimation('bow', 4000); },
      // 惊讶/逗趣反应
      () => { petAPI.setMood('concerned'); petAPI.setAnimation('concerned', 4000); },
      () => { petAPI.setMood('excited'); petAPI.setAnimation('sway', 5000); },
    ];
    clickReactions[Math.floor(Math.random() * clickReactions.length)]();
  }, [petAPI]);

  // 拖拽处理
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return;
    if (showChat || showSettings) return;

    const downAt = Date.now();
    let moved = false;

    petAPI.dragStart();
    draggingRef.current = true;
    setPetState((prev) => ({ ...prev, isDragging: true, animation: 'drag' }));

    // 拖动期间直接改 DOM 位置，不走 React state 重渲染 —— 保证零延迟跟手
    const el = petRef.current;

    // 以 DOM 实际位置为基准计算抓取偏移（state 可能滞后于 DOM）
    const domLeft = el ? parseFloat(el.style.left) || 0 : petState.position.x;
    const domTop = el ? parseFloat(el.style.top) || 0 : petState.position.y;

    dragStartRef.current = {
      x: e.clientX - domLeft,
      y: e.clientY - domTop,
    };

    let lastSent = 0;
    let finalPos = { x: domLeft, y: domTop };
    const startX = e.clientX;
    const startY = e.clientY;

    const handleMove = (moveEvent: MouseEvent) => {
      // 兜底：如果鼠标键已松开（比如在窗口外松开），结束拖拽
      if ((moveEvent.buttons & 1) === 0) {
        handleUp();
        return;
      }
      if (!moved && (Math.abs(moveEvent.clientX - startX) > 4 || Math.abs(moveEvent.clientY - startY) > 4)) {
        moved = true;
      }
      const newX = moveEvent.clientX - dragStartRef.current.x;
      const newY = moveEvent.clientY - dragStartRef.current.y;

      // 精确边界限制：按角色实际占位计算，保证角色完整可见且能贴住屏幕边缘
      const box = contentBoxRef.current;
      const contentX = box ? box.x : 0;
      const contentY = box ? box.y : 0;
      const contentW = box ? box.width : petState.size.width;
      const contentH = box ? box.height : petState.size.height;

      // 角色左边缘最小为 0（贴住屏幕左边），最大为 window.innerWidth（贴住右边）
      const minX = -contentX;
      const maxX = window.innerWidth - contentX - contentW;
      const minY = -contentY;
      const maxY = window.innerHeight - contentY - contentH;

      const clampedX = Math.max(minX, Math.min(maxX, newX));
      const clampedY = Math.max(minY, Math.min(maxY, newY));
      finalPos = { x: clampedX, y: clampedY };

      // 直接写 DOM，跟手无延迟
      if (el) {
        el.style.left = `${clampedX}px`;
        el.style.top = `${clampedY}px`;
      }

      // IPC 节流到 ~30fps，避免消息洪水
      const now = performance.now();
      if (now - lastSent > 33) {
        lastSent = now;
        petAPI.move(finalPos);
      }
    };

    const handleUp = () => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      const isClick = !moved && Date.now() - downAt < 500;
      petAPI.move(finalPos);
      petAPI.dragEnd();
      setPetState((prev) => ({ ...prev, isDragging: false, animation: 'idle', position: finalPos }));
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
      window.removeEventListener('blur', handleUp);
      document.removeEventListener('mouseup', handleUp, true);
      // 没拖动就是一次点击：直接播放点击反应，不依赖 click 事件（更可靠）
      if (isClick) triggerClickReaction();
    };

    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    window.addEventListener('blur', handleUp);
    // 捕获阶段再兜一层：鼠标在窗口外松开时，事件可能被别的应用吃掉
    document.addEventListener('mouseup', handleUp, true);
  }, [petAPI, petState.position, showChat, showSettings, triggerClickReaction]);

  // 鼠标穿透：渲染层只上报「可交互区域」，由主进程用真实光标位置独立判定。
  //
  // 以前是渲染层自己判断要不要 setIgnoreMouseEvents(false)，一旦状态不同步
  // （effect 重跑、条件跳过、拖拽标志卡死），这块全屏透明窗口就会一直抓着
  // 鼠标不放，整个桌面都点不动。现在主进程每 300ms 自己核对一次，
  // 渲染层心跳断了还会强制放行，桌面不可能再被点死。
  useEffect(() => {
    const collectRegions = (): Array<{ x: number; y: number; width: number; height: number }> => {
      const out: Array<{ x: number; y: number; width: number; height: number }> = [];
      const push = (el: Element | null) => {
        if (!el) return;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          out.push({ x: r.left, y: r.top, width: r.width, height: r.height });
        }
      };
      // 桌宠本体：优先用角色实际占位（画布里有透明边角，点那里应该穿透到桌面），
      // 拿不到时退回整个容器。拖拽时 DOM 位置是实时更新的，所以这里拿到的是当前位置。
      const petEl = petRef.current;
      const box = contentBoxRef.current;
      if (draggingRef.current) {
        // 拖拽中用整个容器：保证 mouseup 一定能被窗口收到，
        // 否则 draggingRef 会永远卡在 true，桌宠一直停在拖拽姿态
        push(petEl);
      } else if (petEl && box && box.width >= 20 && box.height >= 20) {
        const r = petEl.getBoundingClientRect();
        out.push({
          x: r.left + box.x,
          y: r.top + box.y,
          width: box.width,
          height: box.height,
        });
      } else {
        push(petEl);
      }
      document
        .querySelectorAll('.chat-panel, .settings-panel, .notification-toast, .hint-tooltip')
        .forEach(push);
      return out;
    };

    const sync = () => {
      try {
        petAPI.syncMouseRegions(collectRegions());
      } catch {
        // 上报失败无所谓，主进程有心跳超时兜底
      }
    };

    sync();
    const timer = window.setInterval(sync, 250);
    return () => {
      window.clearInterval(timer);
    };
  }, [petAPI, petState.position, petState.size, showChat, showSettings]);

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

  // 单击互动：mouseup 已经处理过普通点击，这里兜底键盘/辅助触发的 click
  const handleClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    triggerClickReaction();
  }, [triggerClickReaction]);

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
    <>
      {/* 桌宠本体：独立的定位容器（带 will-change，会成为 fixed 定位的包含块） */}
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
        onClick={(e) => {
          const canvas = e.currentTarget.querySelector('canvas');
          if (canvas) {
            const r = canvas.getBoundingClientRect();
            if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
              petAPI.setIgnoreMouse(true);
            }
          }
        }}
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
          onContentBox={(box) => { contentBoxRef.current = box; }}
          autoPlay={!showChat && !showSettings}
        />
      </div>

      {/* 面板层：与桌宠分离，保证 fixed 定位相对视口（永远屏幕居中） */}
      <div className="panel-layer">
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

        {/* 设置面板（固定在屏幕正中间） */}
        {showSettings && (
          <SettingsPanel
            config={config}
            onUpdate={handleUpdateConfig}
            onClose={handleCloseSettings}
          />
        )}
      </div>

      {/* 通知：跟随桌宠位置显示（用 fixed，避免受面板层影响） */}
      {notifications.length > 0 && (
        <div
          className="notification-layer"
          style={{
            left: petState.position.x + petState.size.width / 2,
            top: petState.position.y,
          }}
        >
          {notifications.map((notif) => (
            <NotificationToast
              key={notif.id}
              notification={notif}
              onDismiss={dismissNotification}
            />
          ))}
        </div>
      )}
    </>
  );
}
