import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Editor } from '@tiptap/core';

export const toolbarBtn: React.CSSProperties = {
  minWidth: 32,
  height: 32,
  padding: '0 6px',
  fontSize: 12,
  border: '2px solid transparent',
  background: 'transparent',
  color: 'var(--an-ink)',
  borderRadius: 8,
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 3,
  userSelect: 'none',
  lineHeight: 1,
  transition: 'background 0.12s ease, transform 0.12s ease',
};

export const toolbarBtnHover = { background: 'var(--an-pink-soft)' };
// 选中态：贴纸胶囊（粉底 + 墨线 + 硬投影）
export const toolbarBtnActive: React.CSSProperties = {
  background: 'var(--an-pink)',
  borderColor: 'var(--an-ink)',
  color: '#fff',
  fontWeight: 700,
  boxShadow: '0 2px 0 var(--an-ink)',
};

export const selectNga: React.CSSProperties = {
  height: 26,
  padding: '0 6px',
  fontSize: 12,
  border: '2px solid var(--an-ink)',
  background: 'var(--an-card)',
  color: 'var(--an-ink)',
  borderRadius: 8,
  cursor: 'pointer',
  lineHeight: 1,
  transition: 'border-color 0.15s, box-shadow 0.15s',
};

// 字号区域成组样式（#7）：select + input + % 视觉关联
export const fontSizeGroupStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '2px 8px',
  borderRadius: 999,
  background: 'var(--an-card)',
  border: '1.5px solid var(--an-ink-faint)',
  transition: 'border-color 0.15s',
};

export const rowContainer: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 6,
  alignItems: 'center',
  padding: '5px 0',
};

// 工具组：浅色胶囊容器，把同类按钮聚成一块，视觉上不再是一排散落的图标
export const groupContainer: React.CSSProperties = {
  display: 'inline-flex',
  gap: 2,
  alignItems: 'center',
  padding: '2px 4px',
  borderRadius: 12,
  background: 'var(--an-card)',
  border: '1.5px solid var(--an-ink-faint)',
};

export const popoverPanel: React.CSSProperties = {
  position: 'absolute',
  /* 与 --z-popover 对齐（工具栏下拉面板层级） */
  zIndex: 4100,
  background: 'var(--an-card)',
  border: '2px solid var(--an-ink)',
  borderRadius: 'var(--an-radius-sm)',
  padding: 10,
  boxShadow: 'var(--an-shadow-pop), var(--an-shadow-soft)',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  minWidth: 220,
};

export const popoverInput: React.CSSProperties = {
  height: 28,
  padding: '0 10px',
  fontSize: 12,
  border: '2px solid var(--an-ink)',
  borderRadius: 8,
  background: 'var(--an-paper)',
  color: 'var(--an-ink)',
  outline: 'none',
};

/** 悬浮提示浮层：挂到 body 上，避免被编辑器容器的 overflow:hidden 裁掉 */
type TipPos = { x: number; y: number; above: boolean };

export function ToolbarBtn({
  children,
  onClick,
  active,
  title,
  style,
  disabled,
  btnRef,
  className,
}: {
  children: React.ReactNode;
  onClick: () => void;
  active?: boolean;
  title?: string;
  style?: React.CSSProperties;
  disabled?: boolean;
  btnRef?: React.Ref<HTMLButtonElement>;
  /** 追加 class（如手机端隐藏用的 tb-mobile-hide） */
  className?: string;
}) {
  const [hover, setHover] = useState(false);
  const [tipPos, setTipPos] = useState<TipPos | null>(null);
  const localRef = useRef<HTMLButtonElement | null>(null);

  // 同时兼容内部使用与父组件传入的 ref（快捷键按钮需要外部 ref）
  const assignRef = (el: HTMLButtonElement | null) => {
    localRef.current = el;
    if (!btnRef) return;
    if (typeof btnRef === 'function') btnRef(el);
    else (btnRef as React.MutableRefObject<HTMLButtonElement | null>).current = el;
  };

  const showTip = () => {
    setHover(true);
    const el = localRef.current;
    if (!title || !el) return;
    const rect = el.getBoundingClientRect();
    // 上方空间不足时翻到按钮下方，避免贴顶被裁切
    const above = rect.top > 56;
    // 贴边时把浮层中心点收进视口，避免提示文字被窗口边缘裁掉
    const half = 110;
    const x = Math.min(
      Math.max(rect.left + rect.width / 2, half),
      window.innerWidth - half,
    );
    setTipPos({
      x,
      y: above ? rect.top - 8 : rect.bottom + 8,
      above,
    });
  };
  const hideTip = () => {
    setHover(false);
    setTipPos(null);
  };

  const base = active
    ? { ...toolbarBtn, ...toolbarBtnActive }
    : { ...toolbarBtn, ...(hover && !disabled ? toolbarBtnHover : {}) };
  return (
    <button
      ref={assignRef}
      type="button"
      className={`toolbar-btn active:scale-95${className ? ` ${className}` : ''}`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={disabled ? undefined : onClick}
      aria-label={title}
      aria-pressed={active === undefined ? undefined : !!active}
      disabled={disabled}
      onMouseEnter={showTip}
      onMouseLeave={hideTip}
      onFocus={showTip}
      onBlur={hideTip}
      style={{
        ...base,
        ...(disabled ? { opacity: 0.45, cursor: 'not-allowed' } : {}),
        ...style,
      }}
    >
      {children}
      {hover &&
        title &&
        tipPos &&
        typeof document !== 'undefined' &&
        createPortal(
          <span
            className="tb-floating-tip"
            role="tooltip"
            style={{
              left: tipPos.x,
              top: tipPos.y,
              transform: tipPos.above
                ? 'translate(-50%, -100%)'
                : 'translate(-50%, 0)',
            }}
          >
            {title}
          </span>,
          document.body,
        )}
    </button>
  );
}

export function GroupDivider() {
  return (
    <span
      className="inline-block w-[1px] h-[18px] mx-[7px] opacity-70"
      style={{ background: 'var(--an-ink-faint)' }}
    />
  );
}

export function useDismiss(open: boolean, onDismiss: () => void) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (ref.current && !ref.current.contains(t)) onDismiss();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, onDismiss]);
  return ref;
}

/**
 * 工具栏激活态选择器（S12）：事务驱动重渲染。
 *
 * 背景：删除工具栏内本地 useEditor 后，工具栏失去了「选区变化 → 重渲染」的触发源。
 * TiptapEditorPane 只在 cursorStyles 真正变化时才写 store（`if (!same)`），
 * 因此把光标从普通段落移到列表项时 store 不更新，activeUL/activeOL/activeAlign
 * 以及依赖选区的上标/下标禁用态会变陈旧。
 *
 * 这里订阅 editor 事务，仅在下列切片变化时重渲染：
 *   - from/to   ：选区范围（保证选区折叠态/上标下标禁用态实时刷新）
 *   - isBulletList / isOrderedList / textAlign：列表与对齐高亮
 * 选择器定义在模块作用域，保持引用稳定，避免每次渲染重建订阅。
 */
export function selectToolbarActiveState({ editor }: { editor: Editor | null }) {
  if (!editor) {
    return {
      from: 0,
      to: 0,
      isBulletList: false,
      isOrderedList: false,
      isInTable: false,
      textAlign: 'left' as string,
    };
  }
  const sel = editor.state.selection;
  return {
    from: sel.from,
    to: sel.to,
    isBulletList: editor.isActive('bulletList'),
    isOrderedList: editor.isActive('orderedList'),
    isInTable: editor.isActive('table'),
    textAlign:
      (editor.getAttributes('paragraph').textAlign as string | undefined) ??
      (editor.getAttributes('imageBlock').textAlign as string | undefined) ??
      'left',
  };
}

/** 判断当前编辑器选区是否折叠（无选区或光标处） */
export function isCollapsedSelection(): boolean {
  const sel = window.getSelection();
  if (!sel) return true;
  if (sel.isCollapsed) return true;
  return false;
}
