import { useEffect, useRef, useState } from 'react';

export interface MarqueeRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface UseMarqueeSelectionOptions<T extends HTMLElement> {
  enabled?: boolean;
  /** 可被框选的卡片选择器，卡片需带 data-marquee-item 与 data-marquee-id */
  itemSelector?: string;
  idAttribute?: string;
  /** 是否允许从卡片上直接按下开始框选（卡片本身不可拖拽时开启，默认开启） */
  allowFromItem?: boolean;
  /** ids：当前矩形覆盖到的卡片 id；additive：按下时是否按住 Shift/Ctrl */
  onMarquee: (ids: string[], additive: boolean) => void;
}

/** 向上查找可滚动的父容器（包含自身），用于拖到边缘时自动滚动 */
function findScrollParent(el: HTMLElement | null): HTMLElement | null {
  let cur: HTMLElement | null = el;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const style = window.getComputedStyle(cur);
    const canY =
      (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
      cur.scrollHeight > cur.clientHeight + 1;
    const canX =
      (style.overflowX === 'auto' || style.overflowX === 'scroll') &&
      cur.scrollWidth > cur.clientWidth + 1;
    if (canY || canX) return cur;
    cur = cur.parentElement;
  }
  return null;
}

/**
 * 类 Windows 资源管理器的框选：
 * - 从空白处或卡片上按住拖动出现半透明蓝色选框；
 * - 实时选中与选框相交的卡片；
 * - 拖到滚动容器边缘时自动滚动并继续选中新露出的卡片；
 * - 未移动超过阈值视为普通点击；拖动后拦截紧随的 click 避免误触；
 * - 仅响应鼠标/触控笔，不干扰触屏滚动。
 *
 * 返回的 containerRef 需绑定到卡片网格/列表容器上。
 */
export function useMarqueeSelection<T extends HTMLElement>({
  enabled = true,
  itemSelector = '[data-marquee-item]',
  idAttribute = 'data-marquee-id',
  allowFromItem = true,
  onMarquee,
}: UseMarqueeSelectionOptions<T>): {
  rect: MarqueeRect | null;
  containerRef: (el: T | null) => void;
} {
  const [rect, setRect] = useState<MarqueeRect | null>(null);
  const [container, setContainer] = useState<T | null>(null);
  const onMarqueeRef = useRef(onMarquee);
  onMarqueeRef.current = onMarquee;
  const startRef = useRef<{
    sx: number;
    sy: number;
    additive: boolean;
    scrollParent: HTMLElement | null;
  } | null>(null);
  const movedRef = useRef(false);
  const clearOnBlankRef = useRef(false);
  const lastIdsRef = useRef('');
  const pointerRef = useRef({ x: 0, y: 0 });
  const rafRef = useRef<number | null>(null);
  const bodySelectLockedRef = useRef(false);

  useEffect(() => {
    if (!enabled || !container) return;

    const collectIds = (left: number, top: number, right: number, bottom: number): string[] => {
      const ids: string[] = [];
      container.querySelectorAll<HTMLElement>(itemSelector).forEach((node) => {
        const id = node.getAttribute(idAttribute);
        if (!id) return;
        const r = node.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return;
        if (r.left < right && r.right > left && r.top < bottom && r.bottom > top) {
          ids.push(id);
        }
      });
      return ids;
    };

    const updateMarquee = (clientX: number, clientY: number) => {
      const start = startRef.current;
      if (!start) return;
      const dx = clientX - start.sx;
      const dy = clientY - start.sy;
      if (!movedRef.current && Math.hypot(dx, dy) < 5) return;
      if (!movedRef.current) {
        movedRef.current = true;
        document.body.style.userSelect = 'none';
        bodySelectLockedRef.current = true;
      }

      const left = Math.min(start.sx, clientX);
      const top = Math.min(start.sy, clientY);
      const right = Math.max(start.sx, clientX);
      const bottom = Math.max(start.sy, clientY);
      setRect({ left, top, width: right - left, height: bottom - top });

      const ids = collectIds(left, top, right, bottom);
      const signature = ids.join('\u0001');
      if (signature !== lastIdsRef.current) {
        lastIdsRef.current = signature;
        onMarqueeRef.current(ids, start.additive);
      }
    };

    const autoScrollStep = () => {
      if (!startRef.current || !movedRef.current) {
        rafRef.current = null;
        return;
      }
      const sp = startRef.current.scrollParent;
      let scrolled = false;
      if (sp) {
        const spRect = sp.getBoundingClientRect();
        const { x, y } = pointerRef.current;
        const EDGE = 48;
        const MAX_SPEED = 20;
        const speedFor = (pos: number, min: number, max: number): number => {
          if (pos < min + EDGE) {
            return -Math.min(MAX_SPEED, Math.ceil(((min + EDGE - pos) / EDGE) * MAX_SPEED));
          }
          if (pos > max - EDGE) {
            return Math.min(MAX_SPEED, Math.ceil(((pos - (max - EDGE)) / EDGE) * MAX_SPEED));
          }
          return 0;
        };
        const dy = speedFor(y, spRect.top, spRect.bottom);
        const dx = speedFor(x, spRect.left, spRect.right);
        if (dy !== 0 && sp.scrollHeight > sp.clientHeight + 1) {
          const prev = sp.scrollTop;
          sp.scrollTop = Math.max(0, Math.min(sp.scrollHeight - sp.clientHeight, prev + dy));
          if (sp.scrollTop !== prev) scrolled = true;
        }
        if (dx !== 0 && sp.scrollWidth > sp.clientWidth + 1) {
          const prev = sp.scrollLeft;
          sp.scrollLeft = Math.max(0, Math.min(sp.scrollWidth - sp.clientWidth, prev + dx));
          if (sp.scrollLeft !== prev) scrolled = true;
        }
      }
      if (scrolled) updateMarquee(pointerRef.current.x, pointerRef.current.y);
      rafRef.current = window.requestAnimationFrame(autoScrollStep);
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || e.pointerType === 'touch') return;
      const target = e.target as HTMLElement | null;
      if (!target) return;

      // 拖动手柄、卡片内操作按钮等显式忽略框选
      if (target.closest('[data-marquee-ignore]')) return;

      // 点在容器自身的滚动条区域时忽略，避免误清空选择
      if (target === container) {
        const cr = container.getBoundingClientRect();
        if (
          e.clientX - cr.left >= container.clientWidth ||
          e.clientY - cr.top >= container.clientHeight
        ) {
          return;
        }
      }

      const item = target.closest(itemSelector) as HTMLElement | null;
      if (item && !allowFromItem) return;

      const interactive = target.closest('input,textarea,select,a,label,button') as HTMLElement | null;
      if (interactive && interactive !== item && !interactive.hasAttribute('data-marquee-allow')) return;
      if (!item && interactive) return;

      const additive = e.shiftKey || e.ctrlKey || e.metaKey;
      startRef.current = {
        sx: e.clientX,
        sy: e.clientY,
        additive,
        scrollParent: findScrollParent(container),
      };
      pointerRef.current = { x: e.clientX, y: e.clientY };
      movedRef.current = false;
      // 资源管理器行为：点击空白处（未拖动）清空当前选择
      clearOnBlankRef.current = !item && !additive;
      lastIdsRef.current = '';
    };

    const handlePointerMove = (e: PointerEvent) => {
      pointerRef.current = { x: e.clientX, y: e.clientY };
      const start = startRef.current;
      if (!start) return;
      const dx = e.clientX - start.sx;
      const dy = e.clientY - start.sy;
      if (!movedRef.current && Math.hypot(dx, dy) < 5) return;
      e.preventDefault();
      window.getSelection()?.removeAllRanges();
      updateMarquee(e.clientX, e.clientY);
      if (rafRef.current == null) {
        rafRef.current = window.requestAnimationFrame(autoScrollStep);
      }
    };

    const finish = () => {
      if (startRef.current && movedRef.current) {
        // 拖动结束后浏览器仍会派发一次 click，临时拦截避免误触卡片点击
        const suppress = (ev: MouseEvent) => {
          ev.stopPropagation();
          ev.preventDefault();
        };
        window.addEventListener('click', suppress, true);
        window.setTimeout(() => window.removeEventListener('click', suppress, true), 60);
      }
      if (startRef.current && !movedRef.current && clearOnBlankRef.current) {
        onMarqueeRef.current([], false);
      }
      if (rafRef.current != null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      startRef.current = null;
      movedRef.current = false;
      clearOnBlankRef.current = false;
      lastIdsRef.current = '';
      if (bodySelectLockedRef.current) {
        document.body.style.userSelect = '';
        bodySelectLockedRef.current = false;
      }
      setRect(null);
    };

    container.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('pointermove', handlePointerMove, { passive: false });
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    return () => {
      container.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      if (rafRef.current != null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (bodySelectLockedRef.current) {
        document.body.style.userSelect = '';
        bodySelectLockedRef.current = false;
      }
    };
  }, [container, enabled, itemSelector, idAttribute, allowFromItem]);

  return { rect, containerRef: setContainer };
}

/** Windows 资源管理器风格的蓝色半透明选框 */
export function MarqueeOverlay({ rect }: { rect: MarqueeRect | null }) {
  if (!rect) return null;
  return (
    <div
      data-marquee-overlay="1"
      style={{
        position: 'fixed',
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        border: '1px solid rgba(0, 120, 215, 0.95)',
        background: 'rgba(0, 120, 215, 0.22)',
        pointerEvents: 'none',
        zIndex: 99999,
        boxSizing: 'border-box',
        borderRadius: 0,
        willChange: 'left, top, width, height',
      }}
    />
  );
}
