import React, { useRef, useEffect, useState, useImperativeHandle, forwardRef, useMemo } from 'react';
import type { Message, PetMood, PetConfig, PetPosition } from '@shared/types';

interface ChatPanelProps {
  messages: Message[];
  onSendMessage: (content: string, attachments?: string[]) => void;
  onClose: () => void;
  onOpenSettings?: () => void;
  petMood: PetMood;
  config: PetConfig | null;
  petPosition?: PetPosition;
  petSize?: { width: number; height: number };
  isThinking?: boolean;
}

export interface ChatPanelRef {
  focusInput: () => void;
}

const MOOD_COLORS: Record<PetMood, string> = {
  happy: 'var(--claude-green)',
  curious: 'var(--claude-teal)',
  thinking: 'var(--claude-orange)',
  sleepy: 'var(--claude-purple-light)',
  excited: 'var(--claude-orange)',
  concerned: 'var(--claude-red)',
  proud: 'var(--claude-pink)',
  neutral: 'var(--claude-purple-light)',
};

const SUGGESTIONS = ['陪我聊聊天', '帮我读一个文件', '打开 VS Code', '记住我的偏好'];

const AVATAR_STYLE: React.CSSProperties = { backgroundImage: "url('./assets/claude-normal.png')" };

/**
 * 聊天气泡面板
 * - 双击桌宠后出现：一个很小、贴近桌宠的输入条
 * - 回复以聊天气泡的形式浮在桌宠上方/下方
 * - 位置会自动避让屏幕边缘，不会盖住桌宠本身
 */
export const ChatPanel = forwardRef<ChatPanelRef, ChatPanelProps>(
  ({ messages, onSendMessage, onClose, onOpenSettings, petMood, config, petPosition, petSize, isThinking }, ref) => {
    const [inputValue, setInputValue] = useState('');
    const [isComposing, setIsComposing] = useState(false);
    const [attachments, setAttachments] = useState<string[]>([]);
    const [viewport, setViewport] = useState({
      w: typeof window !== 'undefined' ? window.innerWidth : 1440,
      h: typeof window !== 'undefined' ? window.innerHeight : 900,
    });

    const messagesEndRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLTextAreaElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);

    useImperativeHandle(ref, () => ({
      focusInput: () => inputRef.current?.focus(),
    }));

    // 打开面板时自动聚焦输入框
    useEffect(() => {
      const timer = window.setTimeout(() => inputRef.current?.focus(), 60);
      return () => window.clearTimeout(timer);
    }, []);

    useEffect(() => {
      const onResize = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
      window.addEventListener('resize', onResize);
      return () => window.removeEventListener('resize', onResize);
    }, []);

    // 有新消息时滚动到底部
    useEffect(() => {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }, [messages, isThinking]);

    // Esc 关闭
    useEffect(() => {
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') onClose();
      };
      window.addEventListener('keydown', onKey);
      return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    // 输入框随内容自动增高
    const resizeInput = () => {
      const el = inputRef.current;
      if (!el) return;
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight, 96)}px`;
    };

    useEffect(resizeInput, [inputValue]);

    const submit = () => {
      const content = inputValue.trim();
      if (!content && attachments.length === 0) return;
      if (isThinking) return;
      onSendMessage(content, attachments.length > 0 ? attachments : undefined);
      setInputValue('');
      setAttachments([]);
      requestAnimationFrame(() => {
        if (inputRef.current) inputRef.current.style.height = 'auto';
        inputRef.current?.focus();
      });
    };

    const handleSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      submit();
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey && !isComposing) {
        e.preventDefault();
        submit();
      }
    };

    const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files || []);
      setAttachments((prev) => [...prev, ...files.map((file) => (file as any).path || file.name)]);
      e.target.value = '';
    };

    const handleDrop = (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const files = Array.from(e.dataTransfer.files);
      setAttachments((prev) => [...prev, ...files.map((file) => (file as any).path || file.name)]);
    };

    // ===== 位置计算：贴着桌宠，且永远不超出屏幕 =====
    const geometry = useMemo(() => {
      const MARGIN = 10;
      const GAP = 10;
      const HEADER = 38;
      const INPUT = 58;
      const width = Math.min(318, viewport.w - MARGIN * 2);
      const petW = petSize?.width ?? 140;
      const petH = petSize?.height ?? 140;
      const petX = petPosition?.x ?? 0;
      const petY = petPosition?.y ?? 0;

      const rightSpace = viewport.w - (petX + petW) - GAP - MARGIN;
      const leftSpace = petX - GAP - MARGIN;

      let left: number;
      if (rightSpace >= width) {
        left = petX + petW + GAP;
      } else if (leftSpace >= width) {
        left = petX - width - GAP;
      } else {
        left = Math.min(
          Math.max(MARGIN, petX + petW / 2 - width / 2),
          viewport.w - width - MARGIN
        );
      }
      left = Math.max(MARGIN, Math.min(left, viewport.w - width - MARGIN));

      const above = petY - GAP - MARGIN;
      const below = viewport.h - (petY + petH) - GAP - MARGIN;
      const placeAbove = above >= 210 || above >= below;
      const available = Math.max(130, placeAbove ? above : below);
      const bubblesMax = Math.max(72, Math.min(330, available - HEADER - INPUT - 12));

      return {
        width,
        left,
        above: placeAbove,
        anchor: placeAbove
          ? { bottom: viewport.h - (petY - GAP) }
          : { top: petY + petH + GAP },
        bubblesMax,
        available,
      };
    }, [viewport, petPosition, petSize]);

    const accent = MOOD_COLORS[petMood] || MOOD_COLORS.neutral;
    const themeSetting = config?.appearance.theme || 'auto';
    const theme = themeSetting === 'auto'
      ? (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
      : themeSetting;
    const visibleMessages = messages.filter((m) => m.role === 'user' || m.role === 'assistant');

    return (
      <div
        className={`chat-panel ${theme}`}
        style={{
          position: 'fixed',
          left: geometry.left,
          width: geometry.width,
          maxHeight: geometry.available,
          ...(geometry.above ? { bottom: (geometry.anchor as any).bottom } : { top: (geometry.anchor as any).top }),
        }}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onDrop={handleDrop}
        role="dialog"
        aria-label="与 Claude 对话"
      >
        {/* 顶部小条：头像 + 状态 + 图案化图标 */}
        <header className="chat-mini-header">
          <span className="mood-dot" style={{ background: accent, boxShadow: `0 0 10px ${accent}` }} />
          <div className="mini-title">
            <strong>{config?.personality.name || 'Claude'}</strong>
            <em>{isThinking ? '正在思考…' : '在线'}</em>
          </div>
          <div className="header-actions">
            {onOpenSettings && (
              <button className="icon-chip icon-chip-settings" onClick={onOpenSettings} title="设置" aria-label="打开设置">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <circle cx="12" cy="12" r="3" />
                  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
                </svg>
              </button>
            )}
            <button className="icon-chip icon-chip-close" onClick={onClose} title="关闭" aria-label="关闭聊天">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </header>

        {/* 消息气泡 */}
        <div className="chat-bubbles" style={{ maxHeight: geometry.bubblesMax }}>
          {visibleMessages.length === 0 && (
            <div className="chat-msg assistant">
              <div className="chat-avatar" style={AVATAR_STYLE} />
              <div className="chat-body">
                <div className="chat-bubble">
                  嗨～我是{config?.personality.name || 'Claude'}，双击我就能来找我聊天啦。想聊点什么？✨
                </div>
                <div className="chat-suggestions">
                  {SUGGESTIONS.map((s) => (
                    <button
                      key={s}
                      className="suggestion-chip"
                      onClick={() => {
                        setInputValue(s);
                        inputRef.current?.focus();
                      }}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {visibleMessages.map((msg) => (
            <MessageBubble key={msg.id} message={msg} />
          ))}

          {isThinking && (
            <div className="chat-msg assistant">
              <div className="chat-avatar" style={AVATAR_STYLE} />
              <div className="chat-body">
                <div className="chat-bubble typing">
                  <i />
                  <i />
                  <i />
                </div>
              </div>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* 附件 */}
        {attachments.length > 0 && (
          <div className="chat-attachments">
            {attachments.map((file, i) => (
              <span key={`${file}-${i}`} className="attachment-chip">
                📎 {file.length > 18 ? `${file.slice(0, 18)}…` : file}
                <button onClick={() => setAttachments((prev) => prev.filter((_, idx) => idx !== i))} aria-label="移除">
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        {/* 小小的输入条 */}
        <form className="chat-input-bar" onSubmit={handleSubmit}>
          <input ref={fileInputRef} type="file" multiple onChange={handleFileSelect} style={{ display: 'none' }} id="chat-file-input" />
          <label htmlFor="chat-file-input" className="attach-round" title="添加文件">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.49" />
            </svg>
          </label>

          <textarea
            ref={inputRef}
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={handleKeyDown}
            onCompositionStart={() => setIsComposing(true)}
            onCompositionEnd={() => setIsComposing(false)}
            placeholder={`跟 ${config?.personality.name || 'Claude'} 说点什么…`}
            rows={1}
            className="chat-input"
            aria-label="输入消息"
          />

          <button
            type="submit"
            className="send-round"
            disabled={(!inputValue.trim() && attachments.length === 0) || isThinking}
            aria-label="发送"
            title="发送（Enter）"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
              <line x1="22" y1="2" x2="11" y2="13" />
              <polygon points="22 2 15 22 11 13 2 9 22 2" />
            </svg>
          </button>
        </form>
      </div>
    );
  }
);

ChatPanel.displayName = 'ChatPanel';

// ===== 单条气泡 =====
function MessageBubble({ message }: { message: Message }) {
  const isUser = message.role === 'user';
  const time = new Date(message.timestamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });

  return (
    <div className={`chat-msg ${isUser ? 'user' : 'assistant'}`}>
      {!isUser && <div className="chat-avatar" style={AVATAR_STYLE} />}
      <div className="chat-body">
        <div className={`chat-bubble ${isUser ? 'user' : 'assistant'}`}>
          <div className="chat-text" dangerouslySetInnerHTML={{ __html: formatText(message.content) }} />

          {message.toolCalls && message.toolCalls.length > 0 && (
            <div className="tool-chips">
              {message.toolCalls.map((tc) => (
                <span key={tc.id} className="tool-chip">
                  🔧 {tc.name}
                </span>
              ))}
            </div>
          )}

          {message.toolResults && message.toolResults.length > 0 && (
            <div className="tool-chips">
              {message.toolResults.map((tr) => (
                <span key={tr.toolCallId} className={`tool-chip ${tr.error ? 'error' : 'ok'}`}>
                  {tr.error ? '✕' : '✓'} {tr.name}
                </span>
              ))}
            </div>
          )}
        </div>
        <span className="chat-time">{time}</span>
      </div>
      {isUser && (
        <div className="chat-avatar me">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
            <circle cx="12" cy="8" r="4" />
            <path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7z" />
          </svg>
        </div>
      )}
    </div>
  );
}

// 简单转义 + 让代码/换行好读一点
function formatText(text: string): string {
  const escaped = (text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
  return escaped.replace(/\n/g, '<br>');
}
