import React, { useEffect, useRef } from 'react';
import type { NotificationData } from '@shared/types';

interface NotificationToastProps {
  notification: NotificationData;
  onDismiss: (id: string) => void;
}

export function NotificationToast({ notification, onDismiss }: NotificationToastProps) {
  const toastRef = useRef<HTMLDivElement>(null);
  const progressRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // 进入动画
    toastRef.current?.getBoundingClientRect(); // 强制回流
    requestAnimationFrame(() => {
      toastRef.current?.classList.add('show');
    });

    // 进度条动画
    if (notification.timeout && notification.timeout > 0) {
      progressRef.current?.getBoundingClientRect();
      requestAnimationFrame(() => {
        if (progressRef.current) {
          progressRef.current.style.transition = `width ${notification.timeout}ms linear`;
          progressRef.current.style.width = '0%';
        }
      });
    }

    // 自动关闭
    const timer = notification.timeout && notification.timeout > 0
      ? setTimeout(() => onDismiss(notification.id), notification.timeout)
      : null;

    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [notification, onDismiss]);

  const icons: Record<NotificationData['type'], React.ReactNode> = {
    info: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <circle cx="12" cy="12" r="10" />
        <line x1="12" y1="16" x2="12" y2="12" />
        <line x1="12" y1="8" x2="12.01" y2="8" />
      </svg>
    ),
    success: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
        <polyline points="22 4 12 14.01 9 11.01" />
      </svg>
    ),
    warning: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
        <line x1="12" y1="9" x2="12" y2="13" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
      </svg>
    ),
    error: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <circle cx="12" cy="12" r="10" />
        <line x1="15" y1="9" x2="9" y2="15" />
        <line x1="9" y1="9" x2="15" y2="15" />
      </svg>
    ),
  };

  const colors: Record<NotificationData['type'], string> = {
    info: 'var(--claude-purple)',
    success: 'var(--claude-green)',
    warning: 'var(--claude-yellow)',
    error: 'var(--claude-red)',
  };

  const color = colors[notification.type];

  const handleAction = (action: string) => {
    // 处理通知动作
    console.log('Notification action:', action);
    onDismiss(notification.id);
  };

  return (
    <div
      ref={toastRef}
      className={`notification-toast ${notification.type}`}
      style={{ '--toast-color': color }}
      role="alert"
      aria-live="polite"
    >
      <div className="toast-icon" style={{ color }}>
        {icons[notification.type]}
      </div>

      <div className="toast-content">
        <div className="toast-title">{notification.title}</div>
        <div className="toast-body">{notification.body}</div>

        {notification.actions && notification.actions.length > 0 && (
          <div className="toast-actions">
            {notification.actions.map((action) => (
              <button key={action.action} className="toast-action" onClick={() => handleAction(action.action)}>
                {action.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <button className="toast-close" onClick={() => onDismiss(notification.id)} aria-label="关闭">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>

      {/* 进度条 */}
      {notification.timeout && notification.timeout > 0 && (
        <div className="toast-progress" ref={progressRef} style={{ background: color }} />
      )}
    </div>
  );
}