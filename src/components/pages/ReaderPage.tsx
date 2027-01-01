import { useState, useEffect, useRef, useMemo, useCallback, memo } from 'react';
import { Icon } from '../common/Icon';
import { PageLoading } from '../common/LoadingState';
import { useStoryStore } from '../../store/storyStore';
import { useToastStore } from '../../store/toastStore';
import * as db from '../../db/index';
import { isCapacitor, isElectron, isMobile } from '../../utils/platform';
import { openExternalUrl } from '../../utils/openExternal';
import { rewriteImageSourcesSync } from '../../utils/imageStorage';

interface ReaderPageProps {
  onBack: () => void;
}

type Theme = 'light' | 'dark' | 'sepia';
type FontSize = 'small' | 'medium' | 'large';

// 阅读器配色由 index.css 中的 .reader-theme-* 变量提供，
// 主题切换只需切换根节点 class（支持浅色/暗色/护眼三套）
const READER_COLORS = {
  bg: 'var(--reader-bg)',
  text: 'var(--reader-text)',
  textSecondary: 'var(--reader-text-2)',
  border: 'var(--reader-border)',
  accent: 'var(--reader-accent)',
  accentSoft: 'var(--reader-accent-soft)',
};

const FONT_SIZES: Record<FontSize, number> = { small: 14, medium: 16, large: 18 };

const SERIF_FONT = `Georgia, 'Noto Serif SC', 'Source Han Serif SC', 'Songti SC', serif`;

// ============================================================
// 分段懒加载渲染（超长节性能优化）
// - 将 HTML 按顶层块级元素拆分
// - 每段用 IntersectionObserver 懒加载，进入视口前用占位 div
// - 首次加载只渲染前 INITIAL_RENDER_BLOCKS 块，避免一次性渲染数万 DOM 节点卡死
// - 一旦可见就保持渲染（避免反复加载 + 保留 collapse/image 块状态）
// ============================================================

// 首次加载时默认渲染的块数（前 N 块立即渲染，避免首屏空白）
const INITIAL_RENDER_BLOCKS = 8;
// IntersectionObserver 预加载距离：视口上下各扩展 800px，提前加载即将进入的块
const LAZY_ROOT_MARGIN = '800px 0px';

/**
 * 将 HTML 字符串拆分为块级段落数组
 * - 用 DOMParser 解析（不触发图片加载等副作用）
 * - 取顶层节点（元素节点直接 outerHTML，文本节点包装为 <p>）
 * - 解析失败时回退为原 HTML 单段
 */
function splitHtmlToBlocks(html: string): string[] {
  if (!html) return [];
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<div id="split-root">${html}</div>`, 'text/html');
    const root = doc.getElementById('split-root');
    if (!root) return [html];
    const blocks: string[] = [];
    for (const node of Array.from(root.childNodes)) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as Element;
        blocks.push(el.outerHTML);
      } else if (node.nodeType === Node.TEXT_NODE) {
        const text = node.textContent?.trim();
        if (text) blocks.push(`<p>${text}</p>`);
      }
    }
    return blocks.length > 0 ? blocks : [html];
  } catch {
    return [html];
  }
}

/**
 * 懒加载块组件
 * - initiallyVisible=true 的块（前 N 块）直接渲染，不观察
 * - 其他块用 IntersectionObserver 观察，进入视口（含 rootMargin 预加载）后渲染
 * - 不可见时用占位 div（minHeight 20px），避免高度塌陷
 */
const LazyBlock = memo(function LazyBlock({
  html,
  initiallyVisible,
}: {
  html: string;
  initiallyVisible: boolean;
}) {
  const [visible, setVisible] = useState(initiallyVisible);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (initiallyVisible) return; // 已默认可见，无需观察
    const el = containerRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setVisible(true);
            observer.disconnect();
          }
        }
      },
      { rootMargin: LAZY_ROOT_MARGIN },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [initiallyVisible]);

  if (visible) {
    return (
      <div
        ref={containerRef}
        dangerouslySetInnerHTML={{ __html: rewriteImageSourcesSync(html) }}
      />
    );
  }
  // 占位：未渲染时给一个最小高度，避免高度完全塌陷影响滚动条估算
  return <div ref={containerRef} className="min-h-[20px]" />;
});

/**
 * 分段渲染内容
 * - 将 HTML 拆分为块，每块用 LazyBlock 包裹
 * - 父级 click 事件委托仍有效（块内的 collapse/image 元素仍在 DOM 树内）
 */
const LazyReaderContent = memo(function LazyReaderContent({ html }: { html: string }) {
  const blocks = useMemo(() => splitHtmlToBlocks(html), [html]);
  return (
    <>
      {blocks.map((block, i) => (
        <LazyBlock key={i} html={block} initiallyVisible={i < INITIAL_RENDER_BLOCKS} />
      ))}
    </>
  );
});

export function ReaderPage({ onBack }: ReaderPageProps) {
  const { stories, activeStoryId, volumes, chapters, sections, activeSectionId, setActiveSection } = useStoryStore();
  const showToast = useToastStore((s) => s.showToast);

  const [theme, setTheme] = useState<Theme>('light');
  const [fontSize, setFontSize] = useState<FontSize>('medium');
  const [autoScroll, setAutoScroll] = useState(false);
  const [leftDrawerOpen, setLeftDrawerOpen] = useState(!isCapacitor);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [sectionContent, setSectionContent] = useState<string>('');
  const [contentLoading, setContentLoading] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);
  const [contentReloadKey, setContentReloadKey] = useState(0);

  const readingAreaRef = useRef<HTMLDivElement>(null);
  const autoScrollRef = useRef<number | null>(null);
  const userScrolledRef = useRef(false);

  // Android 物理返回键：优先收起目录抽屉 / 更多菜单，而不是直接退出阅读页
  useEffect(() => {
    if (!isCapacitor) return;
    const onAndroidBack = (e: Event) => {
      if (moreMenuOpen) {
        e.preventDefault();
        setMoreMenuOpen(false);
        return;
      }
      if (leftDrawerOpen) {
        e.preventDefault();
        setLeftDrawerOpen(false);
      }
    };
    window.addEventListener('anke:android-back', onAndroidBack);
    return () => window.removeEventListener('anke:android-back', onAndroidBack);
  }, [moreMenuOpen, leftDrawerOpen]);

  const story = stories.find((s) => s.id === activeStoryId);
  const activeSection = sections.find((s) => s.id === activeSectionId);

  const sortedVolumes = useMemo(() => [...volumes].sort((a, b) => a.order_index - b.order_index), [volumes]);
  const sortedChapters = useMemo(() => [...chapters].sort((a, b) => a.order_index - b.order_index), [chapters]);

  const chaptersByVolume = useMemo(() => {
    const map = new Map<string | null, typeof chapters>();
    const noVolChs = sortedChapters.filter((ch) => !ch.volume_id);
    for (const ch of noVolChs) {
      if (!map.has(null)) map.set(null, []);
      map.get(null)!.push(ch);
    }
    for (const vol of sortedVolumes) {
      const chs = sortedChapters.filter((ch) => ch.volume_id === vol.id);
      if (chs.length > 0) map.set(vol.id, chs);
    }
    return map;
  }, [sortedVolumes, sortedChapters]);

  const sectionsByChapter = useMemo(() => {
    const map = new Map<string, typeof sections>();
    for (const sec of sections) {
      const chId = sec.chapter_id;
      if (!map.has(chId)) map.set(chId, []);
      map.get(chId)!.push(sec);
    }
    for (const arr of map.values()) {
      arr.sort((a, b) => a.order_index - b.order_index);
    }
    return map;
  }, [sections]);

  const flatSections = useMemo(() => {
    const result: typeof sections = [];
    for (const ch of sortedChapters) {
      const secs = sectionsByChapter.get(ch.id) || [];
      result.push(...secs);
    }
    return result;
  }, [sortedChapters, sectionsByChapter]);

  const currentIndex = useMemo(() => {
    if (!activeSectionId) return -1;
    return flatSections.findIndex((s) => s.id === activeSectionId);
  }, [flatSections, activeSectionId]);

  const prevSection = currentIndex > 0 ? flatSections[currentIndex - 1] : null;
  const nextSection = currentIndex >= 0 && currentIndex < flatSections.length - 1 ? flatSections[currentIndex + 1] : null;

  const goToPrev = useCallback(() => {
    if (prevSection) {
      setActiveSection(prevSection.id);
      setLeftDrawerOpen(false);
      if (readingAreaRef.current) readingAreaRef.current.scrollTop = 0;
    }
  }, [prevSection, setActiveSection]);

  const goToNext = useCallback(() => {
    if (nextSection) {
      setActiveSection(nextSection.id);
      setLeftDrawerOpen(false);
      if (readingAreaRef.current) readingAreaRef.current.scrollTop = 0;
    }
  }, [nextSection, setActiveSection]);

  useEffect(() => {
    if (!activeSectionId) {
      setSectionContent('');
      return;
    }
    let cancelled = false;
    setContentLoading(true);
    setContentError(null);
    setSectionContent('');
    db.getSectionContent(activeSectionId)
      .then((content) => {
        if (!cancelled) {
          setSectionContent(content || '');
          setContentLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          console.error('[ReaderPage] 加载节内容失败:', err);
          setContentError((err as Error)?.message || String(err));
          setContentLoading(false);
          showToast('内容加载失败');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeSectionId, showToast, contentReloadKey]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goToPrev();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goToNext();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goToPrev, goToNext]);

  useEffect(() => {
    if (autoScroll && !userScrolledRef.current) {
      autoScrollRef.current = window.requestAnimationFrame(function scroll() {
        if (readingAreaRef.current && !userScrolledRef.current) {
          readingAreaRef.current.scrollTop += 1;
          if (readingAreaRef.current.scrollTop < readingAreaRef.current.scrollHeight - readingAreaRef.current.clientHeight) {
            autoScrollRef.current = window.requestAnimationFrame(scroll);
          } else {
            setAutoScroll(false);
          }
        }
      });
    }
    return () => {
      if (autoScrollRef.current) {
        window.cancelAnimationFrame(autoScrollRef.current);
      }
    };
  }, [autoScroll]);

  useEffect(() => {
    const el = readingAreaRef.current;
    if (!el) return;
    let lastTop = el.scrollTop;
    const onScroll = () => {
      const delta = Math.abs(el.scrollTop - lastTop);
      if (delta > 5 && autoScroll) {
        userScrolledRef.current = true;
        setAutoScroll(false);
        setTimeout(() => { userScrolledRef.current = false; }, 500);
      }
      lastTop = el.scrollTop;
    };
    el.addEventListener('scroll', onScroll);
    return () => el.removeEventListener('scroll', onScroll);
  }, [autoScroll]);

  useEffect(() => {
    const root = readingAreaRef.current;
    if (!root) return;

    const onClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;

      const head = target.closest?.('.collapse-head') as HTMLElement | null;
      if (head) {
        const block = head.closest?.('[data-type="collapse-block"]') as HTMLElement | null;
        if (block) {
          const body = block.querySelector<HTMLElement>('.collapse-body');
          const toggle = block.querySelector<HTMLElement>('.collapse-toggle');
          const isCollapsed = block.dataset.collapsed === 'true';
          if (isCollapsed) {
            if (body) body.style.display = 'block';
            if (toggle) toggle.dataset.collapsed = 'false';
            block.dataset.collapsed = 'false';
          } else {
            if (body) body.style.display = 'none';
            if (toggle) toggle.dataset.collapsed = 'true';
            block.dataset.collapsed = 'true';
          }
          e.preventDefault();
          return;
        }
      }

      const img = target.closest?.('[data-type="image-block"] img') as HTMLImageElement | null;
      if (img) {
        void openExternalUrl(img.src);
        e.preventDefault();
        return;
      }
    };

    root.addEventListener('click', onClick);
    return () => { root.removeEventListener('click', onClick); };
  }, [activeSectionId, sectionContent]);

  const colors = READER_COLORS;
  const fontPx = FONT_SIZES[fontSize];

  const handleSectionClick = (sectionId: string) => {
    setActiveSection(sectionId);
    setLeftDrawerOpen(false);
    if (readingAreaRef.current) {
      readingAreaRef.current.scrollTop = 0;
    }
  };

  const canGoPrev = !!prevSection;
  const canGoNext = !!nextSection;

  if (!story) {
    return (
      <div className="p-[48px] text-center text-[var(--text-secondary)]">
        <div className="text-[48px] mb-[16px]"><Icon name="bookText" size={48} /></div>
        <div>未选择作品，请先从作品列表打开一个作品</div>
        <button onClick={onBack} className="mt-[16px] py-[8px] px-[16px] cursor-pointer">返回</button>
      </div>
    );
  }

  return (
    // 桌面端：固定视口高（减去 TitleBar 32px）+ overflow: hidden
    // → 内部目录与内容各自独立滚动（不与 body 同步滚）
    // 移动端：保留 minHeight: 100% 由 body 统一滚动（前两轮设计）
    <div
      className={`reader-theme-${theme}`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        ...(isMobile
          ? { minHeight: '100%' }
          : { height: isElectron ? 'calc(100vh - 32px)' : '100vh' }),
        overflow: isMobile ? 'visible' : 'hidden',
        background: colors.bg,
        color: colors.text,
      }}
    >
      {/* 全宽顶栏（正常文档流，不悬浮，避免与 overflow:hidden 父容器冲突） */}
      <div className="reader-toolbar" style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: isCapacitor ? 6 : 8, padding: isCapacitor ? '6px 10px' : '8px 16px', background: colors.bg, borderBottom: '3px solid var(--reader-ink)' }}>
        <button onClick={onBack} title="返回" style={{ ...toolbarBtnStyle(colors), ...(isCapacitor ? { padding: '4px 10px', fontSize: 12 } : {}), display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}><Icon name="back" size={14} /> 返回</button>
        <span
          className="font-semibold"
          style={{
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            flex: 1,
            fontSize: isCapacitor ? 14 : undefined,
          }}
        >
          {story.title}
        </span>
      </div>
      {/* 左右分栏 */}
      <div className="flex-[1] flex overflow-hidden relative">
      {isCapacitor && leftDrawerOpen && (
        <div
          className="absolute inset-0 z-[30] bg-[var(--scrim)] mobile-drawer-backdrop"
          onClick={() => setLeftDrawerOpen(false)}
        />
      )}

      <div
        className={isCapacitor ? 'mobile-drawer-panel-left' : ''}
        style={{
          width: leftDrawerOpen ? 260 : 0,
          flexShrink: 0,
          borderRight: '3px solid var(--reader-ink)',
          overflow: 'auto',
          background: colors.bg,
          position: isCapacitor ? 'absolute' : 'relative',
          left: 0, top: 0, bottom: 0,
          zIndex: isCapacitor ? 31 : 'auto',
          maxWidth: isCapacitor ? '85%' : 'none',
          transition: 'width 0.25s ease',
        }}
      >
        <div style={{ padding: '16px 20px', borderBottom: '2px solid var(--reader-ink)' }}>
          <div style={{ fontSize: 12, color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 1 }}>目录</div>
          <div style={{ fontSize: 18, fontWeight: 700, fontFamily: SERIF_FONT, marginTop: 4 }}>{story.title}</div>
        </div>
        <div className="py-[8px] px-[0px] pb-[60px]">
          {sortedVolumes.length === 0 ? (
            Array.from(chaptersByVolume.entries())
              .filter(([volId]) => volId === null)
              .map(([, chs]) => chs.map((ch) => (
                <div key={ch.id}>
                  <div style={{ padding: '8px 20px', fontSize: 13, fontWeight: 600, color: colors.textSecondary, fontFamily: SERIF_FONT }}>
                    {ch.title}
                  </div>
                  {(sectionsByChapter.get(ch.id) || []).map((sec) => (
                    <div
                      key={sec.id}
                      onClick={() => handleSectionClick(sec.id)}
                      style={{
                        padding: '6px 20px 6px 32px',
                        fontSize: 13,
                        cursor: 'pointer',
                        color: sec.id === activeSectionId ? colors.accent : colors.text,
                        fontWeight: sec.id === activeSectionId ? 600 : 400,
                        background: sec.id === activeSectionId ? colors.accentSoft : 'transparent',
                      }}
                    >
                      {sec.title}
                    </div>
                  ))}
                </div>
              )))
          ) : (
            sortedVolumes.map((vol) => (
              <div key={vol.id}>
                <div style={{ padding: '10px 20px 4px', fontSize: 12, fontWeight: 700, color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.5 }}>
                  {vol.title}
                </div>
                {(chaptersByVolume.get(vol.id) || []).map((ch) => (
                  <div key={ch.id}>
                    <div style={{ padding: '8px 20px', fontSize: 13, fontWeight: 600, color: colors.textSecondary, fontFamily: SERIF_FONT }}>
                      {ch.title}
                    </div>
                    {(sectionsByChapter.get(ch.id) || []).map((sec) => (
                      <div
                        key={sec.id}
                        onClick={() => handleSectionClick(sec.id)}
                        style={{
                          padding: '6px 20px 6px 32px',
                          fontSize: 13,
                          cursor: 'pointer',
                          color: sec.id === activeSectionId ? colors.accent : colors.text,
                          fontWeight: sec.id === activeSectionId ? 600 : 400,
                          background: sec.id === activeSectionId ? colors.accentSoft : 'transparent',
                        }}
                      >
                        {sec.title}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            ))
          )}
          {/* 未归卷的章节（有卷时也显示在最后） */}
          {sortedVolumes.length > 0 && (chaptersByVolume.get(null) || []).length > 0 && (
            <div key="no-vol">
              {(chaptersByVolume.get(null) || []).map((ch) => (
                <div key={ch.id}>
                  <div style={{ padding: '8px 20px', fontSize: 13, fontWeight: 600, color: colors.textSecondary, fontFamily: SERIF_FONT }}>
                    {ch.title}
                  </div>
                  {(sectionsByChapter.get(ch.id) || []).map((sec) => (
                    <div
                      key={sec.id}
                      onClick={() => handleSectionClick(sec.id)}
                      style={{
                        padding: '6px 20px 6px 32px',
                        fontSize: 13,
                        cursor: 'pointer',
                        color: sec.id === activeSectionId ? colors.accent : colors.text,
                        fontWeight: sec.id === activeSectionId ? 600 : 400,
                        background: sec.id === activeSectionId ? colors.accentSoft : 'transparent',
                      }}
                    >
                      {sec.title}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="flex-[1] flex flex-col overflow-hidden">
        <div className="reader-toolbar" style={{
          display: 'flex',
          alignItems: 'center',
          gap: isCapacitor ? 4 : 8,
          padding: isCapacitor ? '6px 8px' : '8px 16px',
          borderBottom: '2px solid var(--reader-ink)',
          background: colors.bg,
          flexWrap: 'nowrap',
          // 安卓端紧凑工具栏不横向滚动，避免裁掉「更多」弹出菜单
          overflowX: isCapacitor ? 'visible' : 'auto',
          position: 'relative',
        }}>
          <button
            onClick={() => setLeftDrawerOpen(!leftDrawerOpen)}
            title="目录"
            style={{ ...toolbarBtnStyle(colors), ...(isCapacitor ? { padding: '4px 10px', fontSize: 12 } : {}), display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}
          >
            <Icon name="folder" size={14} />{!isCapacitor && ' 目录'}
            {isCapacitor && <span className="text-[12px]">目录</span>}
          </button>

          <button
            onClick={goToPrev}
            disabled={!canGoPrev}
            title="上一节 (←)"
            aria-label="上一节"
            style={{ ...toolbarBtnStyle(colors), ...(isCapacitor ? { padding: '4px 9px', fontSize: 12, minWidth: 36 } : {}), opacity: canGoPrev ? 1 : 0.4, cursor: canGoPrev ? 'pointer' : 'not-allowed', display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}
          >
            <Icon name="back" size={14} />{!isCapacitor && ' 上一节'}
          </button>
          <button
            onClick={goToNext}
            disabled={!canGoNext}
            title="下一节 (→)"
            aria-label="下一节"
            style={{ ...toolbarBtnStyle(colors), ...(isCapacitor ? { padding: '4px 9px', fontSize: 12, minWidth: 36 } : {}), opacity: canGoNext ? 1 : 0.4, cursor: canGoNext ? 'pointer' : 'not-allowed', display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}
          >
            {!isCapacitor && '下一节 '}<Icon name="forward" size={14} />
          </button>

          {!isCapacitor && currentIndex >= 0 && (
            <span style={{ fontSize: 12, color: colors.textSecondary, marginLeft: 4 }}>
              {currentIndex + 1} / {flatSections.length}
            </span>
          )}

          <div className="flex-[1]" />

          {isCapacitor ? (
            <>
              <button
                onClick={() => setMoreMenuOpen(!moreMenuOpen)}
                title="更多"
                aria-expanded={moreMenuOpen}
                style={{
                  ...toolbarBtnStyle(colors),
                  ...(isCapacitor ? { padding: '4px 10px', fontSize: 12 } : {}),
                  color: moreMenuOpen ? colors.accent : colors.text,
                  fontWeight: moreMenuOpen ? 700 : 400,
                  flexShrink: 0,
                }}
              >
                ⋯ 更多
              </button>
              {moreMenuOpen && (
                <>
                  <div
                    onClick={() => setMoreMenuOpen(false)}
                    className="fixed inset-0 z-[40] bg-[var(--scrim)]"
                  />
                  <div style={{
                    position: 'absolute',
                    top: 'calc(100% + 6px)',
                    right: 8,
                    zIndex: 41,
                    background: colors.bg,
                    border: '2px solid var(--reader-ink)',
                    borderRadius: 'var(--an-radius-md)',
                    padding: 12,
                    boxShadow: 'var(--an-shadow-pop)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                    width: 'min(260px, calc(100vw - 24px))',
                    maxHeight: 'calc(100dvh - 150px)',
                    overflowY: 'auto',
                  }}>
                    <div className="flex gap-[2px] items-center">
                      <span style={{ fontSize: 12, color: colors.textSecondary, marginRight: 4 }}>字号</span>
                      {(['small', 'medium', 'large'] as FontSize[]).map((fs) => (
                        <button
                          key={fs}
                          title={`${fs === 'small' ? '小' : fs === 'medium' ? '中' : '大'}字号`}
                          onClick={() => setFontSize(fs)}
                          style={{
                            ...toolbarBtnStyle(colors),
                            padding: '4px 10px',
                            minHeight: 28,
                            fontSize: fs === 'small' ? 11 : fs === 'medium' ? 13 : 15,
                            fontWeight: 700,
                            color: fontSize === fs ? colors.accent : colors.textSecondary,
                            background: fontSize === fs ? colors.accentSoft : 'transparent',
                            borderColor: fontSize === fs ? colors.accent : 'transparent',
                          }}
                        >
                          {fs === 'small' ? '小' : fs === 'medium' ? '中' : '大'}
                        </button>
                      ))}
                    </div>

                    <div className="flex gap-[2px] items-center">
                      <span style={{ fontSize: 12, color: colors.textSecondary, marginRight: 4 }}>主题</span>
                      {(['light', 'dark', 'sepia'] as Theme[]).map((t) => (
                        <button
                          key={t}
                          title={`${t === 'light' ? '亮色' : t === 'dark' ? '暗色' : '护眼'}主题`}
                          onClick={() => setTheme(t)}
                          className={`reader-swatch-${t}`}
                          style={{
                            width: 32, height: 32, borderRadius: '50%',
                            border: theme === t ? `2px solid ${colors.accent}` : '2px solid var(--reader-ink)',
                            boxShadow: theme === t ? 'none' : '0 2px 0 var(--reader-ink)',
                            cursor: 'pointer',
                          }}
                        />
                      ))}
                    </div>

                    <button
                      onClick={() => setAutoScroll(!autoScroll)}
                      title="自动滚动"
                      style={{
                        ...toolbarBtnStyle(colors),
                        color: autoScroll ? colors.accent : colors.textSecondary,
                        fontWeight: autoScroll ? 700 : 400,
                      }}
                    >
                      {autoScroll ? '⏸ 暂停' : '▶ 自动滚动'}
                    </button>
                  </div>
                </>
              )}
            </>
          ) : (
            <>
              <div className="flex gap-[2px] items-center">
                <span style={{ fontSize: 12, color: colors.textSecondary, marginRight: 4 }}>字号</span>
                {(['small', 'medium', 'large'] as FontSize[]).map((fs) => (
                  <button
                    key={fs}
                    title={`${fs === 'small' ? '小' : fs === 'medium' ? '中' : '大'}字号`}
                    onClick={() => setFontSize(fs)}
                    style={{
                      ...toolbarBtnStyle(colors),
                      padding: '4px 10px',
                      minHeight: 28,
                      fontSize: fs === 'small' ? 11 : fs === 'medium' ? 13 : 15,
                      fontWeight: 700,
                      color: fontSize === fs ? colors.accent : colors.textSecondary,
                      background: fontSize === fs ? colors.accentSoft : 'transparent',
                      borderColor: fontSize === fs ? colors.accent : 'transparent',
                    }}
                  >
                    {fs === 'small' ? '小' : fs === 'medium' ? '中' : '大'}
                  </button>
                ))}
              </div>

              <div className="flex gap-[2px] items-center">
                <span style={{ fontSize: 12, color: colors.textSecondary, marginRight: 4 }}>主题</span>
                {(['light', 'dark', 'sepia'] as Theme[]).map((t) => (
                  <button
                    key={t}
                    title={`${t === 'light' ? '亮色' : t === 'dark' ? '暗色' : '护眼'}主题`}
                    onClick={() => setTheme(t)}
                    className={`reader-swatch-${t}`}
                    style={{
                      width: 32, height: 32, borderRadius: '50%',
                      border: theme === t ? `2px solid ${colors.accent}` : '2px solid var(--reader-ink)',
                            boxShadow: theme === t ? 'none' : '0 2px 0 var(--reader-ink)',
                      cursor: 'pointer',
                    }}
                  />
                ))}
              </div>

              <button
                onClick={() => setAutoScroll(!autoScroll)}
                title="自动滚动"
                style={{
                  ...toolbarBtnStyle(colors),
                  color: autoScroll ? colors.accent : colors.textSecondary,
                  fontWeight: autoScroll ? 700 : 400,
                }}
              >
                {autoScroll ? '⏸ 暂停' : '▶ 自动滚动'}
              </button>
            </>
          )}
        </div>

        <div
          ref={readingAreaRef}
          style={{
            flex: 1,
            overflow: 'auto',
            padding: isCapacitor ? '16px 14px 64px' : '32px 24px 80px',
            WebkitOverflowScrolling: 'touch',
          }}
        >
          <div style={{ maxWidth: 680, margin: '0 auto' }}>
            {activeSection ? (
              <>
                <div style={{
                  fontSize: isCapacitor ? 24 : 28,
                  fontWeight: 700,
                  fontFamily: SERIF_FONT,
                  marginBottom: 8,
                  lineHeight: 1.3,
                }}>
                  {activeSection.title}
                </div>
                <div style={{
                  width: 48,
                  height: 2,
                  background: colors.accent,
                  marginBottom: isCapacitor ? 16 : 24,
                }} />
                {contentError ? (
                  <div
                    role="alert"
                    style={{
                      textAlign: 'center',
                      color: colors.textSecondary,
                      padding: 32,
                      border: '2px solid var(--reader-ink)',
                      borderRadius: 'var(--an-radius-md)',
                      background: 'var(--reader-card)',
                    }}
                  >
                    <div className="text-[32px] mb-[8px]"><Icon name="alert" size={32} /></div>
                    <div className="text-[14px]" style={{ color: colors.text }}>本节内容加载失败</div>
                    <div className="text-[12px] mt-[6px]">{contentError}</div>
                    <button
                      onClick={() => setContentReloadKey((k) => k + 1)}
                      style={{ ...toolbarBtnStyle(colors), marginTop: 16, color: colors.accent, borderColor: colors.accent }}
                    >
                      <Icon name="refresh" size={14} /> 重新加载
                    </button>
                  </div>
                ) : contentLoading ? (
                  <PageLoading compact label="正在载入正文…" />
                ) : (
                  <div
                    className="reader-content"
                    style={{
                      fontSize: fontPx,
                      lineHeight: 1.9,
                      fontFamily: SERIF_FONT,
                      color: colors.text,
                    }}
                  >
                    <LazyReaderContent html={sectionContent || '<p style="color:var(--text-muted)">（本节无内容）</p>'} />
                  </div>
                )}
              </>
            ) : (
              <div style={{ textAlign: 'center', color: colors.textSecondary, padding: 48 }}>
                <div className="text-[48px] mb-[16px]"><Icon name="bookText" size={48} /></div>
                <div>请从左侧目录选择一个小节开始阅读</div>
              </div>
            )}
          </div>
        </div>

        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: isCapacitor ? '6px 10px' : '8px 16px',
          borderTop: '2px solid var(--reader-ink)',
          background: colors.bg,
          paddingBottom: isCapacitor ? 'calc(6px + env(safe-area-inset-bottom))' : 8,
        }}>
          <button
            onClick={goToPrev}
            disabled={!canGoPrev}
            style={{
              ...toolbarBtnStyle(colors),
              opacity: canGoPrev ? 1 : 0.4,
              cursor: canGoPrev ? 'pointer' : 'not-allowed',
              padding: isCapacitor ? '8px 14px' : '10px 20px',
              fontSize: isCapacitor ? 13 : 14,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            <Icon name="back" size={14} /> 上一节
          </button>

          {currentIndex >= 0 && flatSections.length > 0 && (
            <span style={{ fontSize: 12, color: colors.textSecondary, flexShrink: 0 }}>
              {currentIndex + 1} / {flatSections.length}
            </span>
          )}

          <button
            onClick={goToNext}
            disabled={!canGoNext}
            style={{
              ...toolbarBtnStyle(colors),
              opacity: canGoNext ? 1 : 0.4,
              cursor: canGoNext ? 'pointer' : 'not-allowed',
              padding: isCapacitor ? '8px 14px' : '10px 20px',
              fontSize: isCapacitor ? 13 : 14,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            下一节 <Icon name="forward" size={14} />
          </button>
        </div>
      </div>
      </div>
    </div>
  );
}

function toolbarBtnStyle(colors: { text: string; textSecondary: string; border: string; bg: string }) {
  // 与主应用一致的贴纸手账风：2px 墨线描边 + 胶囊圆角 + 2px 硬阴影
  return {
    padding: '4px 12px',
    border: '2px solid var(--reader-ink)',
    background: 'var(--reader-card)',
    color: colors.text,
    borderRadius: 999,
    cursor: 'pointer',
    fontSize: 13,
    fontWeight: 600,
    lineHeight: 1.5,
    boxShadow: '0 2px 0 var(--reader-ink)',
  } as React.CSSProperties;
}
