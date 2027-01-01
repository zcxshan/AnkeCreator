import { useEffect, useRef } from 'react';
import { useToastStore } from '../../store/toastStore';

// 颜色映射：按提示类型区分配色 + 图标 + 文案
const typeStyles: Record<
  string,
  { tone: string; soft: string; icon: string; label: string }
> = {
  success: {
    tone: 'var(--tone-success)',
    soft: 'var(--tone-success-soft)',
    icon: '✓',
    label: '成功',
  },
  error: {
    tone: 'var(--tone-danger)',
    soft: 'var(--tone-danger-veil)',
    icon: '✕',
    label: '错误',
  },
  warning: {
    tone: 'var(--tone-warn-ink)',
    soft: 'var(--tone-warn-veil)',
    icon: '!',
    label: '注意',
  },
  info: {
    tone: 'var(--tone-info)',
    soft: 'var(--tone-info-veil)',
    icon: 'ⓘ',
    label: '提示',
  },
};

function ToastItem({
  id,
  message,
  type,
  duration,
  undo,
  onHide,
}: {
  id: string;
  message: string;
  type: string;
  duration: number;
  undo?: () => void;
  onHide: (id: string) => void;
}) {
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (duration > 0) {
      timerRef.current = window.setTimeout(() => {
        onHide(id);
      }, duration);
    }
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, [id, duration, onHide]);

  const handleKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') onHide(id);
  };

  const style = typeStyles[type] || typeStyles.info;

  return (
    <div
      role="status"
      tabIndex={0}
      onKeyDown={handleKey}
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 9,
        padding: '9px 12px 9px 11px',
        background: 'var(--an-card, var(--bg-card))',
        border: `1.5px solid ${style.tone}`,
        borderLeft: `4px solid ${style.tone}`,
        borderRadius: 12,
        boxShadow: '0 6px 18px rgba(0, 0, 0, 0.18)',
        minWidth: 220,
        maxWidth: 440,
        animation: 'toastFadeIn 0.2s ease-out',
        fontSize: 12.5,
      }}
    >
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 18,
          height: 18,
          marginTop: 1,
          borderRadius: '50%',
          background: style.soft,
          color: style.tone,
          fontSize: 11,
          fontWeight: 700,
          flexShrink: 0,
        }}
        aria-hidden
      >
        {style.icon}
      </span>
      <span className="flex-[1] min-w-0 flex flex-col gap-[2px]">
        <span style={{ color: style.tone, fontSize: 10.5, fontWeight: 700, letterSpacing: '0.04em' }}>
          {style.label}
        </span>
        <span className="text-[var(--text-primary)] break-words leading-[1.45]">
          {message}
        </span>
      </span>
      {undo && (
        <button
          onClick={() => {
            undo();
            onHide(id);
          }}
          style={{
            marginLeft: 4,
            padding: '6px 12px',
            border: '1px solid var(--an-ink-faint, var(--border-color))',
            borderRadius: 999,
            background: 'transparent',
            color: style.tone,
            cursor: 'pointer',
            fontSize: 11.5,
            fontWeight: 600,
            flexShrink: 0,
          }}
        >
          撤销
        </button>
      )}
      <button
        onClick={() => onHide(id)}
        aria-label="关闭"
        className="ml-[2px] w-7 h-7 inline-flex items-center justify-center rounded border-none bg-transparent text-[var(--text-secondary)] cursor-pointer text-[14px] opacity-[0.6] shrink-0 hover:bg-[var(--bg-hover)] active:scale-90"
        onMouseEnter={(e) => {
          (e.currentTarget as HTMLButtonElement).style.opacity = '1';
        }}
        onMouseLeave={(e) => {
          (e.currentTarget as HTMLButtonElement).style.opacity = '0.6';
        }}
      >
        ✕
      </button>
    </div>
  );
}

/**
 * 全局 Toast 容器，放置在 App 根组件中
 */
export function ToastContainer() {
  const { toasts, hideToast } = useToastStore();

  return (
    <div
      aria-live="polite"
      style={{
        position: 'fixed',
        bottom: 20,
        left: '50%',
        transform: 'translateX(-50%)',
        /* 最高层级：任何弹窗 / 浮层之上，避免被遮挡 */
        zIndex: 10000,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        alignItems: 'center',
        pointerEvents: 'none',
      }}
    >
      {toasts.map((t) => (
        <div key={t.id} className="pointer-events-auto">
          <ToastItem
            id={t.id}
            message={t.message}
            type={t.type}
            duration={t.duration}
            undo={t.undo}
            onHide={hideToast}
          />
        </div>
      ))}
      <style>
        {`
          @keyframes toastFadeIn {
            from { opacity: 0; transform: translateY(10px); }
            to { opacity: 1; transform: translateY(0); }
          }
        `}
      </style>
    </div>
  );
}
