// ============================================================
// 统一加载反馈组件
//
// 目标：替代散落各处的「加载中...」纯文本与裸 animate-spin，提供
//   - LoadingSpinner   贴纸风双色圆环 + 跳点
//   - InlineLoading    行内加载（小尺寸，配文字）
//   - PageLoading      整页 / 大区块加载（卡片 + 进度条流光）
//   - SectionLoadingOverlay 编辑器切节时的半透明遮罩
//   - SkeletonBlock / SkeletonCardGrid 骨架屏（图片库等网格）
// 所有动画在 prefers-reduced-motion 下自动关闭。
// ============================================================

import React from 'react';

export function LoadingSpinner({
  size = 16,
  className = '',
}: {
  size?: number;
  className?: string;
}) {
  return (
    <span
      className={`anke-spinner ${className}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <span className="anke-spinner__ring" />
      <span className="anke-spinner__dot" />
    </span>
  );
}

export function InlineLoading({
  label = '加载中…',
  className = '',
}: {
  label?: string;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-2 text-[12px] text-[var(--text-secondary)] ${className}`}
      role="status"
      aria-live="polite"
    >
      <LoadingSpinner size={14} />
      <span>{label}</span>
    </span>
  );
}

/** 整页 / 大区块加载：居中卡片 + 品牌风圆环 + 流光进度条 */
export function PageLoading({
  label = '加载中…',
  hint,
  compact = false,
}: {
  label?: string;
  hint?: string;
  compact?: boolean;
}) {
  return (
    <div
      className={`anke-page-loading${compact ? ' anke-page-loading--compact' : ''}`}
      role="status"
      aria-live="polite"
    >
      <div className="anke-page-loading__card">
        <LoadingSpinner size={compact ? 22 : 30} />
        <div className="anke-page-loading__label">{label}</div>
        {hint ? <div className="anke-page-loading__hint">{hint}</div> : null}
        <div className="anke-page-loading__bar" aria-hidden="true">
          <span />
        </div>
      </div>
    </div>
  );
}

/** 编辑器切换节时的遮罩：保留编辑区轮廓，提示「正在打开本节」 */
export function SectionLoadingOverlay({ label = '正在加载本节内容…' }: { label?: string }) {
  return (
    <div
      className="absolute inset-0 z-10 flex items-center justify-center anke-section-loading"
      role="status"
      aria-live="polite"
    >
      <div className="anke-section-loading__pill">
        <LoadingSpinner size={18} />
        <span>{label}</span>
      </div>
    </div>
  );
}

/** 单块骨架占位（可指定行数 / 圆角） */
export function SkeletonBlock({
  height = 16,
  width = '100%',
  radius = 8,
  className = '',
  style,
}: {
  height?: number | string;
  width?: number | string;
  radius?: number | string;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <div
      className={`anke-skeleton ${className}`}
      style={{ height, width, borderRadius: radius, ...style }}
      aria-hidden="true"
    />
  );
}

/** 图片库网格骨架屏：模拟卡片的缩略图 + 文件名 */
export function SkeletonCardGrid({ count = 8 }: { count?: number }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-3" aria-hidden="true">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="anke-skeleton-card">
          <SkeletonBlock height="auto" radius={10} style={{ aspectRatio: '1 / 1' }} />
          <SkeletonBlock height={12} width="70%" radius={6} />
        </div>
      ))}
    </div>
  );
}

/** 文本列表骨架屏：若干行长短不一的占位条 */
export function SkeletonLines({
  lines = 3,
  className = '',
}: {
  lines?: number;
  className?: string;
}) {
  return (
    <div className={`flex flex-col gap-2 ${className}`} aria-hidden="true">
      {Array.from({ length: lines }).map((_, i) => (
        <SkeletonBlock
          key={i}
          height={14}
          width={`${90 - ((i * 17) % 35)}%`}
          radius={6}
        />
      ))}
    </div>
  );
}
