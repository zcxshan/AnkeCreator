import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLightboxStore } from '../../store/lightboxStore';
import { Icon } from './Icon';

// ============================================================
// 图片放大查看浮层
// - 双击图片打开，点击背景 / 关闭按钮 / ESC 关闭
// - 滚轮缩放（1x ~ 4x），拖拽平移；双击图片在「适应窗口/原始大小」间切换
// - 全局只渲染一次，挂在 document.body，层级 9500（高于弹窗、低于 toast）
// ============================================================

export function ImageLightbox() {
  const src = useLightboxStore((s) => s.src);
  const alt = useLightboxStore((s) => s.alt);
  const close = useLightboxStore((s) => s.close);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);

  // 打开新图片时重置缩放与位移
  useEffect(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, [src]);

  useEffect(() => {
    if (!src) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [src, close]);

  if (!src) return null;

  return createPortal(
    <div
      className="fixed inset-0 flex items-center justify-center"
      style={{ zIndex: 9500, background: 'rgba(24, 20, 30, 0.86)', backdropFilter: 'blur(2px)' }}
      onClick={close}
      onWheel={(e) => {
        e.preventDefault();
        setScale((s) => Math.min(4, Math.max(1, s + (e.deltaY > 0 ? -0.15 : 0.15))));
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <button
        onClick={(e) => {
          e.stopPropagation();
          close();
        }}
        className="absolute top-5 right-5 inline-flex items-center justify-center w-10 h-10 rounded-full text-[var(--an-ink)]"
        style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)', boxShadow: '0 3px 0 var(--an-ink)' }}
        title="关闭（ESC）"
      >
        <Icon name="x" size={18} />
      </button>

      <div
        className="flex items-center justify-center"
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => {
          if (scale <= 1) return;
          dragRef.current = { sx: e.clientX, sy: e.clientY, ox: offset.x, oy: offset.y };
          (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = dragRef.current;
          if (!d) return;
          setOffset({ x: d.ox + (e.clientX - d.sx), y: d.oy + (e.clientY - d.sy) });
        }}
        onPointerUp={() => {
          dragRef.current = null;
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          setScale((s) => (s > 1 ? 1 : 2));
          setOffset({ x: 0, y: 0 });
        }}
        style={{ maxWidth: '92vw', maxHeight: '88vh' }}
      >
        <img
          src={src}
          alt={alt}
          draggable={false}
          style={{
            maxWidth: '92vw',
            maxHeight: '88vh',
            objectFit: 'contain',
            transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
            transition: dragRef.current ? 'none' : 'transform 0.12s ease-out',
            cursor: scale > 1 ? 'grab' : 'zoom-in',
            borderRadius: 8,
            boxShadow: '0 10px 40px rgba(0,0,0,0.5)',
            background: 'var(--an-card)',
          }}
        />
      </div>

      <div
        className="absolute bottom-4 left-1/2 -translate-x-1/2 text-[12px] px-3 py-1 rounded-full"
        style={{ background: 'var(--an-card)', color: 'var(--an-ink)', border: '2px solid var(--an-ink)' }}
        onClick={(e) => e.stopPropagation()}
      >
        滚轮缩放 · 拖拽平移 · 双击切换 · ESC 关闭
      </div>
    </div>,
    document.body,
  );
}
