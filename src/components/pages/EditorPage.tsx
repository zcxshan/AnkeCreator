import { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { Minimize2, Maximize2 } from 'lucide-react';
import { useStoryStore } from '../../store/storyStore';
import { useEditorStore } from '../../store/editorStore';
import { flushDebouncedSave } from '../../store/editorStore';
import { useEditorHistoryStore } from '../../store/editorHistoryStore';
import { useDiceStore } from '../../store/diceStore';
import {
  useDiceHistoryStore,
  buildDiceHistoryRecord,
} from '../../store/diceHistoryStore';
import type { Section, DiceBlockPayloadV2 } from '../../types';
import { NGA_DEFAULT_IMAGE_SIZE } from '../../types';
import * as db from '../../db/index';
import { useSectionEditor } from '../../hooks/useSectionEditor';
import { useStructureSync } from '../../hooks/useStructureSync';
import { DirectoryTree } from '../common/DirectoryTree';
import { Icon, type IconName } from '../common/Icon';
import { DiceConfigDialog } from '../dice/DiceConfigDialog';
import { CharacterPanel } from '../character/CharacterEditor';
import { type RichTextEditorCommands } from '../../editor/tiptap/TiptapEditorPane';
import { VisualEditorPane } from '../editor/VisualEditorPane';
import { WordCount, computeSectionWordCount } from '../editor/WordCount';
import { isDiceCardInEditor } from '../../editor/tiptap/diceLookup';
import {
  createDiceId,
  validateOptionPointValues,
  validateOptionCoverage,
  compressValuesToDisplay,
} from '../../utils/diceEngine';
import { OutlineTree } from '../outline/OutlineTree';
import { OutlineEditor } from '../outline/OutlineEditor';
import { SyncDialog } from '../common/SyncDialog';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { Modal } from '../common/Modal';
import { useToastStore } from '../../store/toastStore';
import { useSettingStore } from '../../store/settingStore';
import { UploadProgressDialog } from '../common/UploadProgressDialog';
import { SectionLoadingOverlay } from '../common/LoadingState';
import { LocalModeBanner } from '../common/LocalModeBanner';
import { validateBBCode, type BBCodeError } from '../../utils/bbcodeValidator';
import { bbcodeToHtml } from '../../utils/ngaBBCodeToHtml';
import { htmlToNGABBCode } from '../../utils/ngaHtmlToBBCode';
import { exportSectionAsImages } from '../../utils/sectionImageExport';
import { askConfirm } from '../common/confirmPrompt';
import { isCapacitor, isElectron } from '../../utils/platform';
import { Keyboard } from '@capacitor/keyboard';
import { BBCodeEditor } from '../editor/BBCodeEditor';
import { RightPanel } from '../editor/EditorRightPanel';
import { EditorBreadcrumb, BottomStatusBar } from '../editor/EditorStatusBar';
import { NgaLinkDialog } from '../editor/NgaLinkDialog';
import { NgaSendDialog } from '../editor/NgaSendDialog';
import { NgaUpdateDialog, type NgaUpdateMeta } from '../editor/NgaUpdateDialog';
import { NgaScheduleDialog } from '../editor/NgaScheduleDialog';
import { useNgaScheduleStore } from '../../store/ngaSchedulerStore';
import { NGA_LINK_UPDATED_EVENT } from '../../utils/ngaScheduleRunner';
import {
  buildAppendRows,
  resolveAppendTarget,
  type IncomingSection,
} from '../../utils/ngaAppendSections';
import { EMPTY_NGA_LINK, type StoryNgaLink } from '../../types/nga';

interface EditorPageProps {
  onBack: () => void;
  onOpenReader?: () => void;
}

type EditorPanelKey = 'outline' | 'character';

/** 校验选项骰子是否可以插入编辑界面；返回 null 表示通过 */
function validateOptionDiceForInsert(payload: DiceBlockPayloadV2): string | null {
  const cfg = payload?.config;
  if (!cfg || cfg.kind !== 'option') return null;
  const faces = Math.max(1, Math.floor(cfg.faces ?? 2));
  const options = cfg.options ?? [];
  const pointError = validateOptionPointValues(options, faces);
  if (pointError) return pointError;
  const coverage = validateOptionCoverage(options, faces);
  if (!coverage.ok) {
    const parts: string[] = [];
    if (coverage.missing.length > 0) parts.push(`缺: ${compressValuesToDisplay(coverage.missing)}`);
    if (coverage.overlaps.length > 0) parts.push(`重复: ${compressValuesToDisplay(coverage.overlaps)}`);
    return `覆盖校验失败（${parts.join('，')}）`;
  }
  return null;
}

/** 基于 HTML 字符串统计字数（用于 contenteditable 编辑器）。
 * 规则：
 *  - 文本节点按非空白字符计数
 *  - 原子块（image-block / dice-card）各算 1 个"骰子/图片"项（不计入 words）
 *  - 返回 { words, dice }，dice 实际上是 "原子块总数"
 */
function countWordsFromHtml(html: string): { words: number; dice: number } {
  if (!html) return { words: 0, dice: 0 };
  try {
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    let words = 0;
    let dice = 0;
    const walker = document.createTreeWalker(tmp, NodeFilter.SHOW_ALL, {
      acceptNode(node: Node): number {
        if (node.nodeType === Node.ELEMENT_NODE) {
          const el = node as HTMLElement;
          if (
            el.dataset?.type === 'image-block' ||
            el.dataset?.type === 'dice-card'
          ) {
            dice++;
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_SKIP;
        }
        if (node.nodeType === Node.TEXT_NODE) {
          return NodeFilter.FILTER_ACCEPT;
        }
        return NodeFilter.FILTER_SKIP;
      },
    });
    let node: Node | null = walker.nextNode();
    while (node) {
      const text = (node.textContent || '').replace(/\s/g, '');
      words += text.length;
      node = walker.nextNode();
    }
    return { words, dice };
  } catch {
    return { words: 0, dice: 0 };
  }
}

export function countWordsAndDice(json: any): { words: number; dice: number } {
  let words = 0;
  let dice = 0;
  const walk = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (typeof node.text === 'string') {
      words += node.text.replace(/\s/g, '').length;
    }
    if (node.type === 'dice-card' || node.type === 'dice') {
      dice++;
    }
    if (Array.isArray(node.content)) {
      node.content.forEach(walk);
    }
  };
  walk(json);
  return { words, dice };
}

/** VS Code 风格的可拖动分隔条 */
function ResizeHandle({ onResize, side }: { onResize: (delta: number) => void; side: 'left' | 'right' }) {
  const dragging = useRef(false);
  const lastX = useRef(0);

  const onMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    dragging.current = true;
    lastX.current = e.clientX;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMouseMove = (ev: MouseEvent) => {
      if (!dragging.current) return;
      const delta = ev.clientX - lastX.current;
      lastX.current = ev.clientX;
      onResize(side === 'left' ? delta : -delta);
    };

    const onMouseUp = () => {
      dragging.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  };

  return (
    <div
      className="w-[4px] cursor-col-resize bg-[var(--border-color)] shrink-0 hover:opacity-100 transition-opacity opacity-40"
      onMouseDown={onMouseDown}
      onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--accent)'; e.currentTarget.style.opacity = '1'; }}
      onMouseLeave={(e) => { e.currentTarget.style.background = 'var(--border-color)'; e.currentTarget.style.opacity = ''; }}
    />
  );
}

/** 专注计时器展示格式：不足 1 小时为 mm:ss，超过 1 小时为 hh:mm:ss */
function formatFocusDuration(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function EditorPage({ onBack, onOpenReader }: EditorPageProps) {
  const {
    stories,
    activeStoryId,
    volumes,
    chapters,
    sections,
    activeChapterId,
    activeSectionId,
    expandedVolumeIds,
    expandedChapterIds,
    outlines,
    createVolume,
    createVolumeAt,
    createChapter,
    createChapterAt,
    createSection,
    createSectionAt,
    renameVolume,
    renameChapter,
    renameSection,
    deleteVolume,
    deleteChapter,
    deleteSection,
    renameStory,
    toggleVolume,
    toggleChapter,
    setActiveChapter,
    setActiveSection,
    reorderVolumes,
    reorderChapters,
    reorderSections,
    moveChapters,
    moveSections,
    refreshSections,
  } = useStoryStore();

  // 用 selector 订阅，避免每次 store 更新都触发整个 EditorPage 重渲染。
  // sectionContent / canUndo / canRedo 已下沉到 VisualEditorPane（编辑器独立订阅）。
  const sectionLoading = useEditorStore((s) => s.sectionLoading);
  const setSectionContent = useEditorStore((s) => s.setSectionContent);
  // BBCode 视图初始化需要：当前节是否已加载完成 + 与 content 同步的 BBCode 缓存
  const storeSectionId = useEditorStore((s) => s.sectionId);
  const storeSectionBbcode = useEditorStore((s) => s.sectionBbcode);

  // 大纲 / 人物角色 从编辑界面弹出的面板弹窗（同一时间只开一个）
  const [panelModal, setPanelModal] = useState<EditorPanelKey | null>(null);
  const [rightPanelTab, setRightPanelTab] = useState<
    'properties' | 'dice' | 'gallery' | 'characters'
  >('properties');
  // NGA 关联：作品 ↔ 帖子（存放在作品目录 nga.json）
  const [ngaLink, setNgaLink] = useState<StoryNgaLink | null>(null);
  const [ngaLinkOpen, setNgaLinkOpen] = useState(false);
  // 发送至 NGA：唯一入口 → 选节 + BBCode 预览 + 二次确认
  const [ngaSendOpen, setNgaSendOpen] = useState(false);
  // 从目录行快捷打开发送弹窗时，记录目标节（null=用当前选中节）
  const [ngaSendSectionId, setNgaSendSectionId] = useState<string | null>(null);
  // 从 NGA 更新：按已关联帖子爬取楼层 → 追加到作品末尾
  const [ngaUpdateOpen, setNgaUpdateOpen] = useState(false);
  // 按时发布更新：选择节与发布时间，到点自动发送至 NGA
  const [ngaScheduleOpen, setNgaScheduleOpen] = useState(false);
  const [ngaSending, setNgaSending] = useState(false);
  const ngaCookies = useSettingStore((s) => s.ngaCookies);
  const pendingScheduleCount = useNgaScheduleStore(
    (s) => s.tasks.filter((t) => t.storyId === activeStoryId).length,
  );
  // 编辑器视图模式：'visual' = 富文本 contenteditable；'bbcode' = 纯文本 BBCode
  const [editorMode, setEditorMode] = useState<'visual' | 'bbcode'>('visual');
  // 样式工具面板折叠态（与「导出图片」工具行合并，折叠后不再占据独立一行）
  const [stylePanelCollapsed, setStylePanelCollapsed] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < 768,
  );
  // BBCode 视图的本地草稿（受控 textarea 用）

  // 搜索面板需要访问的编辑器 DOM ref
  const bbcodeTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const visualEditorRef = useRef<HTMLDivElement | null>(null);

  const [bbcodeDraft, setBbcodeDraft] = useState('');
  // BBCode 草稿的同步引用：切节/切视图时需要拿到最新值（state 更新可能滞后于事件）
  const bbcodeDraftRef = useRef('');
  // 只有用户真正改过草稿才回写正文，避免"仅打开 BBCode 视图"就发生有损回转
  const bbcodeDirtyRef = useRef(false);
  const setBbcodeDraftValue = useCallback((value: string) => {
    bbcodeDraftRef.current = value;
    setBbcodeDraft(value);
  }, []);
  const handleBbcodeChange = useCallback(
    (value: string) => {
      bbcodeDirtyRef.current = true;
      setBbcodeDraftValue(value);
    },
    [setBbcodeDraftValue],
  );
  // 把 BBCode 草稿写回正文（content 是唯一事实来源，BBCode 由 content 派生）
  // 返回是否真的写入（目标节已不是当前编辑节时拒绝写入，避免串节）
  const commitBbcodeDraftToContent = useCallback((sectionId: string, bb: string): boolean => {
    if (useEditorStore.getState().sectionId !== sectionId) return false;
    try {
      useEditorStore.getState().setSectionContent(bbcodeToHtml(bb ?? ''), bb);
      return true;
    } catch (e) {
      useToastStore
        .getState()
        .showToast(`BBCode 解析失败，正文未更新：${(e as Error).message}`, 'error');
      return false;
    }
  }, []);

  // Phase E — 子卡点 3.2：BBCode 视图 Ctrl+Z/Y 拦截
  // BBCode 视图用原生 textarea，浏览器内置 undo 每次切节重置，无法跨节撤销。
  // 这里拦截 Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z，调用自定义栈，
  // 撤销结果按 mode 写回：visual → sectionContent，bbcode → bbcodeDraft。
  const handleUndoRedoForBBCode = useCallback(
    (kind: 'undo' | 'redo') => {
      const restored =
        kind === 'undo'
          ? useEditorHistoryStore.getState().undo()
          : useEditorHistoryStore.getState().redo();
      if (restored == null) return;
      if (editorMode === 'visual') {
        setSectionContent(restored.html);
      } else {
        setBbcodeDraftValue(restored.html);
        bbcodeDirtyRef.current = false;
        if (activeSectionId && bbcodeDraftSectionIdRef.current === activeSectionId) {
          commitBbcodeDraftToContent(activeSectionId, restored.html);
        }
      }
    },
    [editorMode, activeSectionId, setSectionContent, setBbcodeDraftValue, commitBbcodeDraftToContent],
  );
  // BBCode 语法校验错误（实时显示在编辑器下方，非阻塞）
  // v35: 改为 BBCodeError[] (含行号)，支持点击跳转
  const [bbcodeErrors, setBbcodeErrors] = useState<BBCodeError[]>([]);
  // v35: 错误面板展开/折叠状态
  const [bbcodeErrorsExpanded, setBbcodeErrorsExpanded] = useState(false);

  // v35: 点击错误行跳转到 BBCode textarea 对应行
  const jumpToBbcodeLine = useCallback((line: number) => {
    const ta = bbcodeTextareaRef.current;
    if (!ta) return;
    const text = ta.value;
    // 计算目标行的字符偏移
    let offset = 0;
    let curLine = 1;
    for (let i = 0; i < text.length && curLine < line; i++) {
      if (text[i] === '\n') curLine++;
      offset = i + 1;
    }
    // 选中目标行内容
    let endOffset = offset;
    while (endOffset < text.length && text[endOffset] !== '\n') endOffset++;
    ta.focus();
    ta.setSelectionRange(offset, endOffset);
    // 滚动到目标行（估算行高，与 textarea leading-relaxed 大致匹配）
    const lineHeight = 20;
    ta.scrollTop = Math.max(0, (line - 1) * lineHeight - ta.clientHeight / 3);
  }, []);
  // v35: 实时语法校验（非阻塞），内容相同时保持原数组引用，避免无意义重渲染
  const updateBbcodeErrors = useCallback((bb: string) => {
    const result = validateBBCode(bb);
    setBbcodeErrors((prev) => {
      if (
        prev.length === result.errors.length &&
        prev.every((e, i) => e.message === result.errors[i].message && e.line === result.errors[i].line)
      ) {
        return prev;
      }
      return result.errors;
    });
  }, []);
  // BBCode 防抖回调：仅当用户真实编辑过草稿才写回正文，避免"只查看"触发有损回转
  const handleBbcodeDebouncedChange = useCallback(
    (bb: string) => {
      updateBbcodeErrors(bb);
      if (!bbcodeDirtyRef.current) return;
      bbcodeDirtyRef.current = false;
      if (activeSectionId && bbcodeDraftSectionIdRef.current === activeSectionId) {
        commitBbcodeDraftToContent(activeSectionId, bb);
      }
    },
    [activeSectionId, commitBbcodeDraftToContent, updateBbcodeErrors],
  );
  // BBCode 草稿归属的节 id：切节时据此判断草稿是否属于上一节
  const bbcodeDraftSectionIdRef = useRef<string | null>(null);

  // 切节前把上一节的 BBCode 草稿写回 content。
  // 该 effect 必须注册在 useSectionEditor 之前，保证先于 loadSection 执行。
  const prevActiveSectionIdRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevActiveSectionIdRef.current;
    prevActiveSectionIdRef.current = activeSectionId;
    if (!prev || prev === activeSectionId) return;
    if (editorMode !== 'bbcode') return;
    if (bbcodeDraftSectionIdRef.current !== prev) return;
    // 只回写真正编辑过的草稿；仅浏览过则直接放弃草稿，避免有损回转
    if (bbcodeDirtyRef.current && !commitBbcodeDraftToContent(prev, bbcodeDraftRef.current)) return;
    // 已落盘：先清空草稿，等新节正文加载完成后回填，避免显示上一节内容
    setBbcodeDraftValue('');
    bbcodeDirtyRef.current = false;
    bbcodeDraftSectionIdRef.current = null;
  }, [activeSectionId, editorMode, commitBbcodeDraftToContent, setBbcodeDraftValue]);

  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleInput, setTitleInput] = useState('');
  const richTextEditorCommandsRef = useRef<RichTextEditorCommands | null>(null);
  const [selectedImage, setSelectedImage] = useState<{ width: number; height: number; src?: string; dataSize?: string } | null>(null);
  const [exportingImage, setExportingImage] = useState(false);
  // 导出进度（多张拆分时显示「2/5」）
  const [exportImageProgress, setExportImageProgress] = useState<{ done: number; total: number } | null>(null);
  const [leftSidebarWidth, setLeftSidebarWidth] = useState(260);
  const [rightSidebarWidth, setRightSidebarWidth] = useState(360);
  // 用户手动拖动记忆值（窗口放大后恢复到此值）
  const userLeftWidthRef = useRef(260);
  const userRightWidthRef = useRef(360);
  // 桌面端右栏折叠（窄窗口自动折叠，可手动展开）
  const [rightSidebarCollapsed, setRightSidebarCollapsed] = useState(false);
  // 桌面端左栏（目录）折叠：手动收起，释放正文宽度
  const [leftSidebarCollapsed, setLeftSidebarCollapsed] = useState(false);
  // 移动端 + 窄窗口响应式侧栏宽度：窗口缩小时自动收缩，窗口放大时恢复用户设定值
  useEffect(() => {
    const updateForViewport = () => {
      const w = window.innerWidth;
      if (w < 768) {
        // 移动端：左栏 200（仅缩小，不记为用户值）
        setLeftSidebarWidth((prev) => (prev > 200 ? 200 : prev));
      } else if (w < 1024) {
        // 窄窗口：左 200、右 240，自动折叠右栏释放编辑区空间
        setLeftSidebarWidth((prev) => (prev > 200 ? 200 : prev));
        setRightSidebarWidth((prev) => (prev > 240 ? 240 : prev));
        setRightSidebarCollapsed(true);
      } else if (w < 1280) {
        // 中等窗口：左 220、右 300
        setLeftSidebarWidth((prev) => (prev > 220 ? 220 : prev));
        setRightSidebarWidth((prev) => (prev > 300 ? 300 : prev));
        setRightSidebarCollapsed(false);
      } else {
        // 宽窗口（>=1280）：恢复用户设定值，展开右栏
        setLeftSidebarWidth(userLeftWidthRef.current);
        setRightSidebarWidth(userRightWidthRef.current);
        setRightSidebarCollapsed(false);
      }
    };
    updateForViewport();
    window.addEventListener('resize', updateForViewport);
    return () => window.removeEventListener('resize', updateForViewport);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 移动端判断：Capacitor 原生 App 或窗口宽度 < 768px
  const [isMobile, setIsMobile] = useState<boolean>(
    () => isCapacitor || (typeof window !== 'undefined' && window.innerWidth < 768),
  );
  // 移动端：左抽屉开关
  const [leftDrawerOpen, setLeftDrawerOpen] = useState(false);
  // 移动端：右面板折叠开关（默认折叠，点击 tab 展开）
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  // 移动端：全屏专注编辑模式（键盘弹出时编辑区占据全部可视空间）
  const [focusMode, setFocusMode] = useState(false);
  // 移动端：键盘弹出检测（智能折叠面包屑/底状态条/右面板）
  // Android 上 windowSoftInputMode=adjustNothing，visualViewport 不会变化，
  // 因此以 @capacitor/keyboard 事件为主、visualViewport 兜底。
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const prevKeyboardOpenRef = useRef(false);
  // 全屏专注编辑模式下的可视区域高度（跟随 visualViewport.height，避免被键盘遮挡）
  const [focusModeViewportHeight, setFocusModeViewportHeight] = useState<number>(
    typeof window !== 'undefined' && window.visualViewport
      ? window.visualViewport.height
      : typeof window !== 'undefined' ? window.innerHeight : 800
  );
  // 专注模式计时器：每次进入从 0 开始，仅展示不影响编辑
  const [focusElapsedSec, setFocusElapsedSec] = useState(0);
  useEffect(() => {
    if (!focusMode) {
      setFocusElapsedSec(0);
      return;
    }
    setFocusElapsedSec(0);
    const startedAt = Date.now();
    const timerId = window.setInterval(() => {
      setFocusElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timerId);
  }, [focusMode]);

  // 专注模式全屏状态（左上角按钮按是否全屏显示不同图标）
  const [isFocusFullscreen, setIsFocusFullscreen] = useState(false);
  const focusFullscreenRef = useRef(false);
  focusFullscreenRef.current = isFocusFullscreen;

  useEffect(() => {
    if (!focusMode) return;
    let cancelled = false;
    const api = window.electronAPI as unknown as {
      isFullScreen?: () => Promise<boolean>;
      onFullScreenStateChange?: (cb: (isFull: boolean) => void) => () => void;
      toggleFullScreen?: () => void;
    };
    const syncFromDocument = () => {
      // 没有 Electron 全屏桥接时（Web / Android），用 Fullscreen API 状态兜底
      if (!api?.onFullScreenStateChange) {
        setIsFocusFullscreen(!!document.fullscreenElement);
      }
    };
    api
      ?.isFullScreen?.()
      .then((v) => {
        if (!cancelled) setIsFocusFullscreen(!!v);
      })
      .catch(() => {});
    const unsubscribe = api?.onFullScreenStateChange?.((v) => {
      if (!cancelled) setIsFocusFullscreen(!!v);
    });
    document.addEventListener('fullscreenchange', syncFromDocument);
    // 兜底：部分平台全屏切换不一定派发事件，窗口尺寸变化后回查真实全屏状态
    let resizeTimer: number | undefined;
    const onWindowResize = () => {
      if (!api?.isFullScreen) return;
      if (resizeTimer) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        api
          .isFullScreen?.()
          .then((v) => {
            if (!cancelled) setIsFocusFullscreen(!!v);
          })
          .catch(() => {});
      }, 120);
    };
    window.addEventListener('resize', onWindowResize);
    return () => {
      cancelled = true;
      unsubscribe?.();
      if (resizeTimer) window.clearTimeout(resizeTimer);
      window.removeEventListener('resize', onWindowResize);
      document.removeEventListener('fullscreenchange', syncFromDocument);
      // 退出专注模式时，如果当前处于全屏则一并退出全屏
      if (focusFullscreenRef.current) {
        if (api?.toggleFullScreen) {
          api.toggleFullScreen();
        } else if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => {});
        }
      }
      setIsFocusFullscreen(false);
    };
  }, [focusMode]);

  const toggleFocusFullscreen = async () => {
    const api = window.electronAPI as unknown as {
      toggleFullScreen?: () => void;
      isFullScreen?: () => Promise<boolean>;
    };
    if (api?.toggleFullScreen) {
      // 立即切换图标，随后回查主进程真实全屏状态兜底
      const next = !focusFullscreenRef.current;
      setIsFocusFullscreen(next);
      api.toggleFullScreen();
      const sync = () => {
        api
          .isFullScreen?.()
          .then((v) => setIsFocusFullscreen(!!v))
          .catch(() => {});
      };
      window.setTimeout(sync, 120);
      window.setTimeout(sync, 420);
      return;
    }
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        setIsFocusFullscreen(false);
      } else if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
        setIsFocusFullscreen(!!document.fullscreenElement);
      }
    } catch {
      // 平台不支持 Fullscreen API 时忽略
    }
  };
  useEffect(() => {
    const onResize = () => setIsMobile(isCapacitor || window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  useEffect(() => {
    if (!isMobile) return;
    let nativeHeight = 0;
    const apply = () => {
      const vvGap = window.visualViewport
        ? window.innerHeight - window.visualViewport.height
        : 0;
      const isOpen = nativeHeight > 100 || vvGap > 100;
      setKeyboardOpen(isOpen);
      setFocusModeViewportHeight(
        window.visualViewport ? window.visualViewport.height : window.innerHeight,
      );
      // 键盘弹出时自动收起右面板，避免挤占编辑区；
      // 但焦点本来就在面板内（如在面板里输入搜索词）时保持展开，
      // 否则面板会被卸载 → 焦点丢失 → 键盘收起，用户无法在面板里输入。
      if (isOpen && mobilePanelOpen) {
        const active = document.activeElement as HTMLElement | null;
        const inPanel = !!active?.closest?.('[data-mobile-panel]');
        if (!inPanel) setMobilePanelOpen(false);
      }
      // 键盘刚弹出时，把光标所在位置滚动到可视区内（布局收缩后容易把光标留在下方）
      if (isOpen && !prevKeyboardOpenRef.current) {
        window.setTimeout(() => {
          try {
            const sel = window.getSelection();
            if (!sel || sel.rangeCount === 0) return;
            const node = sel.getRangeAt(0).startContainer;
            const el =
              node.nodeType === Node.TEXT_NODE
                ? (node.parentElement as HTMLElement | null)
                : (node as HTMLElement);
            el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          } catch {
            /* 忽略：选区不可用时不影响输入 */
          }
        }, 240);
      }
      prevKeyboardOpenRef.current = isOpen;
    };
    const listeners = isCapacitor
      ? [
          Keyboard.addListener('keyboardWillShow', (info) => {
            nativeHeight = info.keyboardHeight;
            apply();
          }),
          Keyboard.addListener('keyboardDidShow', (info) => {
            nativeHeight = info.keyboardHeight;
            apply();
          }),
          Keyboard.addListener('keyboardWillHide', () => {
            nativeHeight = 0;
            apply();
          }),
        ]
      : [];
    const vv = window.visualViewport;
    if (vv) {
      vv.addEventListener('resize', apply);
      vv.addEventListener('scroll', apply);
    }
    return () => {
      listeners.forEach((p) => p.then((l) => l.remove()).catch(() => {}));
      if (vv) {
        vv.removeEventListener('resize', apply);
        vv.removeEventListener('scroll', apply);
      }
      prevKeyboardOpenRef.current = false;
    };
  }, [isMobile, mobilePanelOpen]);

  // Android 物理返回键：优先关闭移动端抽屉/面板/专注模式，而不是直接退页或退出应用
  useEffect(() => {
    if (!isMobile) return;
    const onAndroidBack = (e: Event) => {
      if (leftDrawerOpen) {
        e.preventDefault();
        setLeftDrawerOpen(false);
        return;
      }
      if (mobilePanelOpen) {
        e.preventDefault();
        setMobilePanelOpen(false);
        return;
      }
      if (focusMode) {
        e.preventDefault();
        setFocusMode(false);
      }
    };
    window.addEventListener('anke:android-back', onAndroidBack);
    return () => window.removeEventListener('anke:android-back', onAndroidBack);
  }, [isMobile, leftDrawerOpen, mobilePanelOpen, focusMode]);

  // 专注模式：桌面端按 Esc 退出
  useEffect(() => {
    if (!focusMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFocusMode(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [focusMode]);

  // 同步对话框状态（支持双向：目录→大纲、大纲→目录）
  // 目录 ↔ 大纲同步（状态与差异应用见 hooks/useStructureSync）
  const structureSync = useStructureSync();

  // 节切换自动保存 / 加载逻辑（使用 useSectionEditor hook）
  useSectionEditor(activeSectionId);

  const story = stories.find((s) => s.id === activeStoryId);
  const section = sections.find((s) => s.id === activeSectionId);

  // 载入当前作品与 NGA 帖子的关联
  useEffect(() => {
    if (!isElectron || !activeStoryId) {
      setNgaLink(null);
      return;
    }
    let cancelled = false;
    window.electronAPI
      .ngaGetStoryLink(activeStoryId)
      .then((res: { ok: boolean; link?: unknown }) => {
        if (cancelled) return;
        setNgaLink(res?.ok ? ((res.link as StoryNgaLink | null) ?? EMPTY_NGA_LINK) : EMPTY_NGA_LINK);
      })
      .catch(() => {
        if (!cancelled) setNgaLink(EMPTY_NGA_LINK);
      });
    return () => {
      cancelled = true;
    };
  }, [activeStoryId]);

  // 定时发布在后台成功后，同步更新当前编辑页的 NGA 关联状态（楼层记录）
  useEffect(() => {
    const onLinkUpdated = (evt: Event) => {
      const detail = (evt as CustomEvent<{ storyId?: string; link?: StoryNgaLink }>).detail;
      if (!detail?.storyId || detail.storyId !== activeStoryId || !detail.link) return;
      setNgaLink(detail.link);
    };
    window.addEventListener(NGA_LINK_UPDATED_EVENT, onLinkUpdated);
    return () => window.removeEventListener(NGA_LINK_UPDATED_EVENT, onLinkUpdated);
  }, [activeStoryId]);

  /** 读取指定节的 BBCode：当前节优先取编辑区实时内容，其它节取持久化缓存 */
  const resolveSectionBbcode = useCallback(async (sectionId: string): Promise<string> => {
    const st = useEditorStore.getState();
    if (st.sectionId === sectionId) {
      await flushDebouncedSave();
      const cur = useEditorStore.getState();
      return (cur.sectionBbcode ?? htmlToNGABBCode(cur.sectionContent ?? '')).trim();
    }
    const cached = await db.getSectionBBCode(sectionId);
    if (cached && cached.trim()) return cached.trim();
    const html = await db.getSectionContent(sectionId);
    return htmlToNGABBCode(html ?? '').trim();
  }, []);

  /** 真正执行发送：调用主进程回帖并记录 pid；返回是否成功 */
  const performNgaSend = useCallback(
    async (sectionId: string, bbcode: string): Promise<boolean> => {
      if (!activeStoryId || !ngaLink?.thread || !ngaCookies) return false;
      setNgaSending(true);
      try {
        const res: { ok: boolean; pid?: string; error?: string } = await window.electronAPI.ngaReply(
          {
            baseUrl: ngaLink.thread.baseUrl,
            tid: ngaLink.thread.tid,
            fid: ngaLink.thread.fid,
            content: bbcode,
            cookie: ngaCookies,
          },
        );
        if (!res?.ok) {
          useToastStore.getState().showToast(res?.error || '发送失败', 'error');
          return false;
        }
        const next: StoryNgaLink = {
          ...ngaLink,
          posts: {
            ...ngaLink.posts,
            [sectionId]: {
              pid: res.pid,
              url: res.pid ? `${ngaLink.thread.baseUrl}/read.php?pid=${res.pid}` : undefined,
              postedAt: new Date().toISOString(),
            },
          },
        };
        setNgaLink(next);
        void window.electronAPI.ngaSaveStoryLink(activeStoryId, next);
        useToastStore
          .getState()
          .showToast(res.pid ? `已发送至 NGA（pid ${res.pid}）` : '已发送至 NGA', 'success');
        return true;
      } catch (e) {
        useToastStore.getState().showToast(`发送失败：${(e as Error).message}`, 'error');
        return false;
      } finally {
        setNgaSending(false);
      }
    },
    [activeStoryId, ngaLink, ngaCookies],
  );

  /** 打开发送弹窗（唯一入口）；入口在主进程不可用时直接提示 */
  const openNgaSendDialog = useCallback((sectionId?: string) => {
    if (!isElectron) {
      useToastStore.getState().showToast('发送至 NGA 仅在桌面版可用', 'error');
      return;
    }
    if (!ngaLink?.thread) {
      setNgaLinkOpen(true);
      useToastStore.getState().showToast('请先关联一个 NGA 帖子', 'info');
      return;
    }
    if (!ngaCookies) {
      useToastStore.getState().showToast('请先在设置中登录 NGA', 'error');
      return;
    }
    setNgaSendSectionId(sectionId ?? null);
    setNgaSendOpen(true);
  }, [ngaLink, ngaCookies]);

  /** 打开「按时发布更新」弹窗 */
  const openNgaScheduleDialog = useCallback(() => {
    if (!isElectron) {
      useToastStore.getState().showToast('按时发布更新仅在桌面版可用', 'error');
      return;
    }
    if (!activeStoryId) return;
    setNgaScheduleOpen(true);
  }, [activeStoryId]);

  /** 打开「从 NGA 更新」弹窗（需已关联帖子） */
  const openNgaUpdateDialog = useCallback(() => {
    if (!isElectron) {
      useToastStore.getState().showToast('从 NGA 更新仅在桌面版可用', 'error');
      return;
    }
    if (!ngaLink?.thread) {
      setNgaLinkOpen(true);
      useToastStore.getState().showToast('请先关联一个 NGA 帖子', 'info');
      return;
    }
    setNgaUpdateOpen(true);
  }, [ngaLink]);

  /** 把爬取到的节追加到作品最后一章末尾（复用 bulkCreateSections） */
  const handleAppendCollectedSections = useCallback(
    async (incoming: IncomingSection[], meta: NgaUpdateMeta): Promise<boolean> => {
      if (!activeStoryId || incoming.length === 0) return false;
      try {
        let target = resolveAppendTarget(volumes, chapters, sections);
        if (!target) {
          // 空作品：复用最后一个卷（没有卷才新建），补一个章节后追加
          const lastVolume = [...volumes].sort((a, b) => a.order_index - b.order_index).pop();
          const volumeId = lastVolume?.id ?? (await createVolume(activeStoryId, '第一卷'));
          const chapterId = await createChapter(activeStoryId, '新章节', volumeId);
          target = { chapterId, nextOrder: 0 };
        }
        const rows = buildAppendRows(target.chapterId, incoming, target.nextOrder);
        const created = await db.bulkCreateSections(rows);
        await refreshSections();
        if (created.length > 0) {
          useStoryStore.getState().setActiveSection(created[0].id);
        }
        const warn =
          meta.failedPages.length > 0
            ? `；${meta.failedPages.length} 页抓取失败已跳过（页码：${meta.failedPages.join(', ')}）`
            : '';
        useToastStore
          .getState()
          .showToast(
            `已追加 ${incoming.length} 节（${meta.totalFloors} 楼）到作品末尾${warn}`,
            meta.failedPages.length > 0 ? 'warning' : 'success',
          );
        return true;
      } catch (e) {
        useToastStore
          .getState()
          .showToast(`追加失败：${(e as Error).message}`, 'error');
        return false;
      }
    },
    [activeStoryId, volumes, chapters, sections, createVolume, createChapter, refreshSections],
  );

  // ===== 稳定回调（useCallback）=====
  // 传给 VisualEditorPane / RightPanel 的回调必须保持引用稳定，
  // 否则会破坏 React.memo 自定义比较器，导致打字时整页重渲染。
  const handleRenameSection = useCallback(
    (newTitle: string) => {
      if (section) renameSection(section.id, newTitle);
    },
    [section, renameSection],
  );

  const handleCollapseRightPanel = useCallback(() => {
    setRightSidebarCollapsed(true);
  }, []);

  const handleOpenSearchPanel = useCallback(() => {
    // 搜索面板在属性 tab 内常驻显示：保证切到属性 tab，并展开右侧栏与搜索区块
    setRightPanelTab('properties');
    setRightSidebarCollapsed(false);
    window.dispatchEvent(new CustomEvent('anke-open-search'));
  }, []);

  const handleJumpToDice = useCallback(
    (sectionId: string, payloadSnapshot: string) => {
      if (sectionId !== activeSectionId) {
        useStoryStore.getState().setActiveSection(sectionId);
      }
      // 等下一个 tick，编辑器内容被重新渲染后再滚动
      window.setTimeout(() => {
        richTextEditorCommandsRef.current?.scrollToDiceCard(payloadSnapshot);
      }, 80);
    },
    [activeSectionId],
  );

  const handleRestoreDice = useCallback(
    (sectionId: string, payloadSnapshot: string) => {
      // 跳到目标节
      if (sectionId !== activeSectionId) {
        useStoryStore.getState().setActiveSection(sectionId);
      }
      window.setTimeout(() => {
        try {
          const payload = JSON.parse(payloadSnapshot);
          // 给恢复的骰子换新 id（顶层 + config.id），与原骰子完全独立
          // 注意：isDiceCardInEditor 比对的是 config.id，必须更新此字段
          payload.config = { ...payload.config, id: createDiceId() };
          payload.id = `dice-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
          // 标记为"已恢复"结果
          payload.restored = true;
          richTextEditorCommandsRef.current?.insertDice(payload);
          setToast('已恢复骰子到编辑区');
        } catch (e) {
          setToast('恢复失败：骰子数据格式错误');
        }
      }, 80);
    },
    [activeSectionId],
  );

  const handleInsertUnrolledDice = useCallback((_: string, payloadSnapshot: string) => {
    try {
      const payload = JSON.parse(payloadSnapshot);
      const invalidReason = validateOptionDiceForInsert(payload);
      if (invalidReason) {
        setToast(`选项骰子未通过校验：${invalidReason}`);
        return;
      }
      // 生成全新 config.id，让插入的骰子与原骰子完全独立
      payload.config = { ...payload.config, id: createDiceId() };
      payload.id = `dice-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      payload.history = [];
      payload.lastResult = null;
      payload.restored = false;
      richTextEditorCommandsRef.current?.insertDice(payload);
      setToast('已插入未掷骰的骰子');
    } catch (e) {
      setToast('插入失败：骰子数据格式错误');
    }
  }, []);

  const handleCheckDiceExists = useCallback(
    (sectionId: string, payloadSnapshot: string) => {
      if (sectionId !== activeSectionId) return false;
      const el = visualEditorRef.current;
      if (!el) return false;
      return isDiceCardInEditor(el, payloadSnapshot);
    },
    [activeSectionId],
  );

  const handleSetImageSize = useCallback((size: string) => {
    richTextEditorCommandsRef.current?.setSelectedImageSize(size);
  }, []);

  // BBCode 视图初始化：等当前节正文加载完成后，用同一份正文（或已同步的 BBCode 缓存）填充草稿
  useEffect(() => {
    if (editorMode !== 'bbcode') return;
    if (!activeSectionId || storeSectionId !== activeSectionId) return;
    if (bbcodeDraftSectionIdRef.current === activeSectionId) return;
    const bb =
      storeSectionBbcode ??
      htmlToNGABBCode(useEditorStore.getState().sectionContent ?? '');
    setBbcodeDraftValue(bb);
    bbcodeDirtyRef.current = false;
    bbcodeDraftSectionIdRef.current = activeSectionId;
  }, [editorMode, activeSectionId, storeSectionId, storeSectionBbcode, setBbcodeDraftValue]);

  // 视图切换：content 是唯一事实来源，切换时双向自动同步，不再需要手动"同步"按钮
  const handleSwitchEditorMode = useCallback(
    async (mode: 'visual' | 'bbcode') => {
      if (mode === editorMode) return;
      if (mode === 'bbcode') {
        // 可视化 → BBCode：先把防抖中的正文落盘（保存时同步派生 BBCode）
        await flushDebouncedSave();
        const st = useEditorStore.getState();
        const bb = st.sectionBbcode ?? htmlToNGABBCode(st.sectionContent ?? '');
        setBbcodeDraftValue(bb);
        bbcodeDirtyRef.current = false;
        bbcodeDraftSectionIdRef.current = st.sectionId;
        setEditorMode('bbcode');
        return;
      }
      // BBCode → 可视化：仅当草稿被用户改动过才写回 content，避免只浏览就发生有损回转
      if (
        activeSectionId &&
        bbcodeDraftSectionIdRef.current === activeSectionId &&
        bbcodeDirtyRef.current
      ) {
        commitBbcodeDraftToContent(activeSectionId, bbcodeDraftRef.current);
        await flushDebouncedSave();
      }
      bbcodeDirtyRef.current = false;
      setEditorMode('visual');
    },
    [editorMode, activeSectionId, commitBbcodeDraftToContent, setBbcodeDraftValue],
  );

  // 当前节导出为图片：默认只导出一张；内容过长时询问改为多张导出还是取消
  const handleExportSectionAsImage = async () => {
    const el = visualEditorRef.current;
    if (!el) return;
    setExportingImage(true);
    setExportImageProgress(null);
    try {
      const result = await exportSectionAsImages(el, {
        title: section?.title || '当前节',
        onProgress: (done, total) => {
          if (total > 1) setExportImageProgress({ done, total });
        },
        confirmSplit: ({ chunks, chars }) =>
          askConfirm({
            title: '当前节内容过长',
            message: `当前节约有 ${chars} 字，一张图片放不下，需要拆分为 ${chunks} 张图片才能完整导出。\n\n是否改为多张图片全部导出？`,
            confirmText: `多张导出（${chunks} 张）`,
            cancelText: '取消',
          }),
      });
      useToastStore
        .getState()
        .showToast(result.message, result.type, result.duration ? { duration: result.duration } : undefined);
    } finally {
      setExportingImage(false);
      setExportImageProgress(null);
    }
  };

  // 稳定 onDiceRolled 引用，避免 RichTextEditor 的 useEffect 频繁卸载/重建骰子卡片交互
  const handleDiceRolled = useCallback(
    (payload: DiceBlockPayloadV2) => {
      const rec = buildDiceHistoryRecord({
        payload,
        storyId: activeStoryId ?? '',
        sectionId: section?.id ?? '',
        sectionTitle: section?.title ?? '',
      });
      if (rec) useDiceHistoryStore.getState().addRecord(rec);
    },
    [activeStoryId, section?.id, section?.title],
  );

  /** 需求4:编辑已有骰子块 — 打开配置弹窗,加载已有 config+style */
  const handleEditDiceBlock = useCallback((blockId: string, payload: DiceBlockPayloadV2) => {
    useDiceStore.getState().openDialog({
      draft: payload.config,
      targetBlockId: blockId,
      originalPayload: payload,
    });
  }, []);

  // 面包屑路径：section → chapter → volume
  const activeChapter = chapters.find((c) => c.id === section?.chapter_id);
  const activeVolume = volumes.find((v) => v.id === activeChapter?.volume_id);
  const volIdx = volumes.findIndex((v) => v.id === activeVolume?.id);
  const chapterListInVolume = activeVolume
    ? chapters.filter((c) => c.volume_id === activeVolume.id)
    : [];
  const chIdx = activeChapter
    ? chapterListInVolume.findIndex((c) => c.id === activeChapter.id)
    : -1;

  const [sectionStats, setSectionStats] = useState<Record<string, { words: number; dice: number }>>({});

  // 初始统计：直接从 SectionMeta.word_count 获取字数，无需加载 content
  useEffect(() => {
    const stats: Record<string, { words: number; dice: number }> = {};
    for (const sec of sections) {
      stats[sec.id] = { words: sec.word_count || 0, dice: 0 };
    }
    setSectionStats(stats);
  }, [sections]);

  // 当前编辑节字数：改用 800ms 轮询读取 store（不订阅），避免每次按键触发 EditorPage 重渲染。
  // 输入时 UI 立即响应，字数显示低频更新，长文档输入不卡顿。
  // 性能优化：内容未变化时跳过全量解析（大文档下 JSON.parse 失败回退 + TreeWalker
  // 每次都要花数毫秒，轮询期间空转纯属浪费）。
  const lastCountedContentRef = useRef<string | null>(null);
  useEffect(() => {
    if (!section) return;
    lastCountedContentRef.current = null; // 切节后强制重算一次
    const timer = window.setInterval(() => {
      if (useEditorStore.getState().sectionLoading) return; // 切节加载中跳过，防旧内容写入新节 stats
      const content = useEditorStore.getState().sectionContent;
      if (!content) return;
      if (content === lastCountedContentRef.current) return;
      lastCountedContentRef.current = content;
      let words = 0;
      try {
        const json = JSON.parse(content);
        if (json && typeof json === 'object') {
          words = countWordsAndDice(json).words;
        } else {
          words = countWordsFromHtml(content).words;
        }
      } catch {
        words = countWordsFromHtml(content).words;
      }
      setSectionStats((prev) => {
        const prevStat = prev[section.id] || { words: 0, dice: 0 };
        if (prevStat.words === words) return prev;
        return { ...prev, [section.id]: { ...prevStat, words } };
      });
    }, 800);
    return () => window.clearInterval(timer);
  }, [section?.id]);

  // 显示用字数：从 sectionStats 读取，切换节/加载中自动保留旧值避免跳变为 0
  const displayWordCount = section?.id ? (sectionStats[section.id]?.words || 0) : 0;

  const handleTitleEditCommit = () => {
    const trimmed = titleInput.trim();
    if (trimmed && story && trimmed !== story.title) {
      renameStory(story.id, trimmed);
    }
    setIsEditingTitle(false);
  };

  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 1800);
    return () => window.clearTimeout(t);
  }, [toast]);

  return (
    <div
      className="flex flex-col"
      style={{
        // 桌面端严格视口高：避免编辑内容撑大整个界面
        // 移动端保留 min-h-full 由 body 统一滚动（前两轮设计）
        ...(isMobile
          ? { minHeight: '100%' }
          : { height: isElectron ? 'calc(100vh - 32px)' : '100vh' }),
        background: 'var(--bg-page)',
        color: 'var(--text-primary)',
      }}
    >
      {/* 顶部导航栏 */}
      {isMobile ? (
        <>
          {/* 移动端第一行：极简顶栏（非 sticky，随 body 滚动） */}
          <header
            className="bg-[var(--bg-card)] border-b border-b-[color:var(--border-color)] shrink-0 flex items-center gap-2 px-3 py-1.5"
          >
            <button aria-label="打开目录"
              onClick={() => setLeftDrawerOpen(true)}
              className="text-[var(--text-secondary)] shrink-0 w-9 h-9 flex items-center justify-center rounded-lg"
              title="打开目录"
            >
              <Icon name="menu" size={16} />
            </button>
            <button
              onClick={onBack}
              className="text-[var(--text-secondary)] shrink-0 w-9 h-9 flex items-center justify-center rounded-lg"
              title="返回"
            >
              ←
            </button>
            <div className="flex-1 min-w-0">
              {isEditingTitle ? (
                <input
                  autoFocus
                  value={titleInput}
                  onChange={(e) => setTitleInput(e.target.value)}
                  onBlur={handleTitleEditCommit}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleTitleEditCommit();
                    if (e.key === 'Escape') setIsEditingTitle(false);
                  }}
                  className="border border-[color:var(--accent)] text-[var(--text-primary)] bg-[var(--bg-card)] text-sm font-semibold px-2 py-1 rounded outline-none w-full"
                />
              ) : (
                <button
                  onClick={() => {
                    if (story) {
                      setTitleInput(story.title);
                      setIsEditingTitle(true);
                    }
                  }}
                  className="text-[var(--text-primary)] text-left text-sm font-semibold px-2 py-1 rounded truncate block w-full"
                  title="点击重命名作品"
                >
                  {story?.title || '未命名作品'}
                </button>
              )}
            </div>
            <span
              className="text-[var(--text-secondary)] bg-[var(--bg-hover)] shrink-0 text-[12px] px-2 py-0.5 rounded-md flex items-center gap-1"
            >
              <span
                className="bg-[var(--accent)] w-1.5 h-1.5 rounded-full"
              />
              <WordCount variant="compact" />
            </span>
            {/* NGA 更新/发送依赖 Electron 主进程，移动端隐藏，避免出现点了没反应的死按钮 */}
            {isElectron && (
              <>
                <button
                  onClick={openNgaUpdateDialog}
                  className="text-[var(--text-secondary)] shrink-0 w-9 h-9 flex items-center justify-center rounded-lg"
                  title="从关联的 NGA 帖子爬取新楼层并追加到作品末尾"
                  aria-label="从 NGA 更新"
                >
                  <Icon name="refresh" size={15} />
                </button>
                <button
                  onClick={openNgaScheduleDialog}
                  className="text-[var(--text-secondary)] shrink-0 w-9 h-9 flex items-center justify-center rounded-lg relative"
                  title={`按时发布更新${pendingScheduleCount > 0 ? `（${pendingScheduleCount} 个待发布）` : ''}`}
                  aria-label="按时发布更新"
                >
                  <Icon name="clock" size={15} />
                  {pendingScheduleCount > 0 && (
                    <span
                      className="absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] px-1 rounded-full text-[9px] leading-[14px] text-center font-bold"
                      style={{ background: 'var(--an-pink)', color: '#3a2340', border: '1.5px solid var(--an-ink)' }}
                    >
                      {pendingScheduleCount}
                    </span>
                  )}
                </button>
                <button
                  onClick={() => openNgaSendDialog()}
                  disabled={ngaSending || !section}
                  className="text-[var(--accent)] shrink-0 w-9 h-9 flex items-center justify-center rounded-lg disabled:opacity-40"
                  title="发送至 NGA"
                  aria-label="发送至 NGA"
                >
                  <Icon name="upload" size={15} />
                </button>
              </>
            )}
            {section && (
              <button
                onClick={() => setFocusMode(true)}
                className="text-[var(--text-secondary)] shrink-0 w-9 h-9 flex items-center justify-center rounded-lg"
                title="全屏编辑"
              >
                ⤢
              </button>
            )}
            {onOpenReader && (
              <button
                onClick={onOpenReader}
                className="text-[var(--text-secondary)] shrink-0 w-9 h-9 flex items-center justify-center rounded-lg"
                title="阅读模式"
                aria-label="阅读模式"
              >
                <Icon name="bookText" size={14} />
              </button>
            )}
          </header>
          {/* 移动端第二行：常用操作合并为一行（大纲 / 人物 / 样式 / 导出），键盘弹出时隐藏 */}
          {!keyboardOpen && (
          <nav
            className="bg-[var(--bg-card)] border-[color:var(--border-color)] shrink-0 flex items-stretch border-b"
          >
            {([
              { key: 'outline', icon: 'pen', label: '大纲' },
              { key: 'character', icon: 'users', label: '人物' },
            ] as Array<{ key: EditorPanelKey; icon: IconName; label: string }>).map((item) => (
              <button
                key={item.label}
                onClick={() => setPanelModal(item.key)}
                className="flex-1 h-11 flex items-center justify-center gap-1.5 text-[12px] text-[var(--text-secondary)] active:bg-[var(--bg-hover)]"
              >
                <Icon name={item.icon} size={16} />
                <span>{item.label}</span>
              </button>
            ))}
            {editorMode === 'visual' && (
              <>
                <button
                  type="button"
                  onClick={() => setStylePanelCollapsed((v) => !v)}
                  className="flex-1 h-11 flex items-center justify-center gap-1.5 text-[12px] text-[var(--text-secondary)] active:bg-[var(--bg-hover)]"
                  title={stylePanelCollapsed ? '展开样式工具栏' : '折叠样式工具栏'}
                >
                  <Icon name="palette" size={16} />
                  <span>样式</span>
                  <Icon name={stylePanelCollapsed ? 'chevronRight' : 'chevronDown'} size={12} />
                </button>
                <button
                  type="button"
                  onClick={handleExportSectionAsImage}
                  disabled={exportingImage}
                  className="flex-1 h-11 flex items-center justify-center gap-1.5 text-[12px] text-[var(--text-secondary)] active:bg-[var(--bg-hover)] disabled:opacity-50"
                  title="把当前节导出为图片"
                >
                  <Icon name={exportingImage ? 'hourglass' : 'camera'} size={16} />
                  <span>
                    {exportingImage
                      ? exportImageProgress
                        ? `${exportImageProgress.done}/${exportImageProgress.total}`
                        : '导出中'
                      : '导出'}
                  </span>
                </button>
              </>
            )}
          </nav>
          )}
        </>
      ) : (
      <header
        className="ed-topbar shrink-0 flex items-center gap-2 md:gap-4 px-3 md:px-4 py-2 md:py-2.5"
        style={{ background: 'var(--an-paper-2)', borderBottom: '3px solid var(--an-ink)' }}
      >
        <button aria-label="返回"
          onClick={onBack}
          className="shrink-0 w-8 h-8 flex items-center justify-center rounded-[10px] text-[var(--an-ink-soft)] hover:bg-[var(--an-pink-soft)] hover:text-[var(--an-ink)] transition-colors"
          title="返回"
        >
          <Icon name="back" size={14} />
        </button>

        {section && (
          <button
            onClick={() => setFocusMode(true)}
            className="an-btn an-btn--sm an-btn--ghost shrink-0"
            title="专注模式（隐藏目录与侧栏）"
          >
            <Icon name="target" size={14} />
            <span className="hidden lg:inline">专注</span>
          </button>
        )}

        {onOpenReader && (
          <button
            onClick={onOpenReader}
            className="an-btn an-btn--sm an-btn--ghost shrink-0"
            title="阅读模式"
          >
            <Icon name="bookText" size={14} />
            <span className="hidden lg:inline">阅读</span>
          </button>
        )}

        <div className="shrink-0 min-w-0 max-w-[160px] md:max-w-[280px]">
          {isEditingTitle ? (
            <input
              autoFocus
              value={titleInput}
              onChange={(e) => setTitleInput(e.target.value)}
              onBlur={handleTitleEditCommit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleTitleEditCommit();
                if (e.key === 'Escape') setIsEditingTitle(false);
              }}
              className="text-sm font-semibold px-2 py-1 rounded-[var(--an-radius-sm)] outline-none w-full"
              style={{
                border: '2px solid var(--an-ink)',
                background: 'var(--an-card)',
                color: 'var(--an-ink)',
              }}
            />
          ) : (
            <button
              onClick={() => {
                if (story) {
                  setTitleInput(story.title);
                  setIsEditingTitle(true);
                }
              }}
              className="ed-topbar__title text-[var(--an-ink)] hover:bg-[var(--an-pink-soft)] text-left text-sm font-semibold px-2 py-1 min-w-[32px] min-h-[32px] rounded-[var(--an-radius-sm)] transition-colors truncate block w-full active:scale-95"
              title="点击重命名作品"
            >
              {story?.title || '未命名作品'}
            </button>
          )}
        </div>

        <div className="flex-1" />

        <div className="ed-topbar__actions shrink-0 flex items-center gap-1 md:gap-1.5">
          <button
            onClick={() => setNgaLinkOpen(true)}
            className="h-8 px-2.5 text-xs rounded-full flex items-center gap-1 text-[var(--an-ink)] hover:bg-[var(--an-pink-soft)] transition-colors"
            style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)' }}
            title={ngaLink?.thread ? `已关联：${ngaLink.thread.url}` : '关联 NGA 帖子'}
          >
            <Icon name="link" size={14} />
            <span className="hidden lg:inline">{ngaLink?.thread ? '已关联 NGA' : '关联 NGA'}</span>
          </button>
          <button
            onClick={openNgaUpdateDialog}
            className="h-8 px-2.5 text-xs rounded-full flex items-center gap-1 text-[var(--an-ink)] hover:bg-[var(--an-pink-soft)] transition-colors"
            style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)' }}
            title="从关联的 NGA 帖子爬取新楼层并追加到作品末尾"
            aria-label="从 NGA 更新"
          >
            <Icon name="refresh" size={14} />
            <span className="hidden lg:inline">更新</span>
          </button>
          <button
            onClick={openNgaScheduleDialog}
            className="h-8 px-2.5 text-xs rounded-full flex items-center gap-1 text-[var(--an-ink)] hover:bg-[var(--an-pink-soft)] transition-colors relative"
            style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)' }}
            title={`按时发布更新${pendingScheduleCount > 0 ? `（${pendingScheduleCount} 个待发布）` : ''}`}
            aria-label="按时发布更新"
          >
            <Icon name="clock" size={14} />
            <span className="hidden lg:inline">按时发布</span>
            {pendingScheduleCount > 0 && (
              <span
                className="min-w-[16px] h-[16px] px-1 rounded-full text-[10px] leading-[16px] text-center font-bold"
                style={{ background: 'var(--an-pink)', color: '#3a2340', border: '1.5px solid var(--an-ink)' }}
              >
                {pendingScheduleCount}
              </span>
            )}
          </button>
          <button
            onClick={() => openNgaSendDialog()}
            disabled={ngaSending || !section}
            className="h-8 px-2.5 text-xs rounded-full flex items-center gap-1 disabled:opacity-40 text-[#3a2340] transition-transform hover:-translate-y-0.5"
            style={{ background: 'var(--an-pink)', border: '2px solid var(--an-ink)', boxShadow: '0 2px 0 var(--an-ink)' }}
            title="发送至 NGA"
          >
            <Icon name="upload" size={14} />
            <span className="hidden lg:inline">{ngaSending ? '发送中…' : '发送至 NGA'}</span>
          </button>
          <span
            className="an-badge text-xs"
            style={{ background: 'var(--an-lemon-soft)', border: '2px solid var(--an-ink)' }}
          >
            <span style={{ background: 'var(--an-pink)', width: 6, height: 6, borderRadius: 999 }} />
            <WordCount />
          </span>
        </div>
      </header>
      )}

      {/* 本地保存模式常驻警告横幅（仅在 imageStoreMode === 'local' 时显示） */}
      <LocalModeBanner />

      {/* 主体：编辑区常驻；设定备忘录 / 大纲 / 人物角色 通过弹窗查看 */}
      {!focusMode && (
        <div className="flex-1 flex flex-col md:flex-row overflow-hidden min-h-0 relative md:min-h-[300px]">
          {/* ===== 桌面端：3 列布局（目录 + 编辑区 + 右侧栏） ===== */}
          {!isMobile && !leftSidebarCollapsed && (
            <>
              <div className="ed-pane--left shrink-0 flex flex-col overflow-hidden min-h-0" style={{ width: leftSidebarWidth }}>
                <DirectoryTree
                  onCollapse={() => setLeftSidebarCollapsed(true)}
                  volumes={volumes}
                  chapters={chapters}
                  sections={sections}
                  activeChapterId={activeChapterId}
                  activeSectionId={activeSectionId}
                  sectionStats={sectionStats}
                  expandedVolumeIds={expandedVolumeIds}
                  expandedChapterIds={expandedChapterIds}
                  onSelectChapter={setActiveChapter}
                  onSelectSection={setActiveSection}
                  onOpenOutline={() => setPanelModal('outline')}
                  onCreateVolume={() => {
                    if (activeStoryId) {
                      const volCount = volumes.length + 1;
                      createVolume(activeStoryId, `第${volCount}卷`);
                    }
                  }}
                  onCreateChapter={(volumeId) => {
                    if (activeStoryId) {
                      // 按 volumeId 过滤后的章序号（per-volume 计数）
                      const chapCount = chapters.filter((c) => c.volume_id === volumeId).length + 1;
                      createChapter(activeStoryId, `第${chapCount}章`, volumeId);
                    }
                  }}
                  onCreateSection={(chapterId) => createSection(chapterId, '新的节')}
                  onCreateVolumeAt={(anchorId, position) => {
                    if (activeStoryId) {
                      const volCount = volumes.length + 1;
                      createVolumeAt(activeStoryId, `第${volCount}卷`, anchorId, position);
                    }
                  }}
                  onCreateChapterAt={(volumeId, anchorId, position) => {
                    if (activeStoryId) {
                      const chapCount = chapters.filter((c) => c.volume_id === volumeId).length + 1;
                      createChapterAt(activeStoryId, `第${chapCount}章`, volumeId, anchorId, position);
                    }
                  }}
                  onCreateSectionAt={(chapterId, anchorId, position) => createSectionAt(chapterId, '新的节', anchorId, position)}
                  onRenameVolume={renameVolume}
                  onRenameChapter={renameChapter}
                  onRenameSection={renameSection}
                  onDeleteVolume={deleteVolume}
                  onDeleteChapter={deleteChapter}
                  onDeleteSection={deleteSection}
                  onToggleVolume={toggleVolume}
                  onToggleChapter={toggleChapter}
                  onReorderVolumes={(orderedIds) =>
                    activeStoryId && reorderVolumes(orderedIds)
                  }
                  onReorderChapters={(orderedIds) =>
                    activeStoryId && reorderChapters(orderedIds)
                  }
                  onMoveChapters={(targetVolumeId, orderedIds) =>
                    activeStoryId && moveChapters(activeStoryId, targetVolumeId, orderedIds)
                  }
                  onMoveSections={(targetChapterId, orderedIds) =>
                    moveSections(targetChapterId, orderedIds)
                  }
                  onReorderSections={reorderSections}
                  onSyncToOutline={structureSync.openDialog}
                />
              </div>

              <ResizeHandle
                side="left"
                onResize={(delta) => setLeftSidebarWidth((w) => {
                  const next = Math.min(400, Math.max(160, w + delta));
                  userLeftWidthRef.current = next;
                  return next;
                })}
              />
            </>
          )}

          {/* 桌面端左栏折叠状态：显示展开按钮 */}
          {!isMobile && leftSidebarCollapsed && (
            <button
              onClick={() => setLeftSidebarCollapsed(false)}
              title="展开目录面板"
              aria-label="展开目录面板"
              className="bg-[var(--bg-card)] border-[color:var(--border-color)] text-[var(--text-secondary)] cursor-pointer shrink-0 flex items-center justify-center w-8 border-r transition-colors hover:text-[var(--accent)] active:scale-95"
            >
              <Icon name="chevronRight" size={14} />
            </button>
          )}

          <div className="flex-1 min-w-0 flex flex-col overflow-hidden min-h-0">
          <main
            className="flex-1 min-w-0 flex flex-col overflow-hidden"
            style={{ borderLeft: !isMobile ? '1px solid var(--border-color)' : 'none', borderRight: !isMobile ? '1px solid var(--border-color)' : 'none', minHeight: 0 }}
          >
            {section && activeChapter ? (
              <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                {!(isMobile && keyboardOpen) && (
                  <EditorBreadcrumb
                    volumeIdx={volIdx >= 0 ? volIdx : 0}
                    volumeTitle={activeVolume?.title || '未归卷'}
                    chapterIdx={chIdx >= 0 ? chIdx : 0}
                    chapterTitle={activeChapter.title}
                    sectionTitle={section.title}
                  />
                )}
                {editorMode === 'visual' ? (
                  <div className="flex-1 min-h-0 flex flex-col overflow-hidden relative">
                    {!isMobile && (
                      <div
                        className="shrink-0 flex items-center gap-2 px-3 py-1.5 text-[11.5px] text-[var(--text-secondary)]"
                        style={{ background: 'var(--an-paper-2)', borderBottom: '1px solid var(--an-ink-faint)' }}
                      >
                        <button
                          type="button"
                          onClick={() => setStylePanelCollapsed((v) => !v)}
                          className="an-chip"
                          title={stylePanelCollapsed ? '展开样式工具' : '折叠样式工具'}
                        >
                          <Icon name="palette" size={13} />
                          样式
                          <Icon name={stylePanelCollapsed ? 'chevronRight' : 'chevronDown'} size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={handleExportSectionAsImage}
                          className="an-chip"
                          title="把当前节导出为图片"
                          disabled={exportingImage}
                        >
                          <Icon name={exportingImage ? 'hourglass' : 'camera'} size={13} />
                          {exportingImage
                            ? exportImageProgress
                              ? `导出中 ${exportImageProgress.done}/${exportImageProgress.total}`
                              : '导出中…'
                            : '导出图片'}
                        </button>
                      </div>
                    )}
                    <VisualEditorPane
                      commandsRef={richTextEditorCommandsRef}
                      editorRef={visualEditorRef}
                      onDiceRolled={handleDiceRolled}
                      onEditDiceBlock={handleEditDiceBlock}
                      onImageSelected={setSelectedImage}
                      onShowToast={setToast}
                      onSearchOpen={handleOpenSearchPanel}
                      stylePanelCollapsed={stylePanelCollapsed}
                      onToggleStylePanel={() => setStylePanelCollapsed((v) => !v)}
                    />
                  </div>
                ) : (
                  <div className="flex-1 min-h-0 flex flex-col overflow-hidden relative">
                    <BBCodeEditor
                      value={bbcodeDraft}
                      onChange={handleBbcodeChange}
                      onDebouncedChange={handleBbcodeDebouncedChange}
                      onUndo={() => handleUndoRedoForBBCode('undo')}
                      onRedo={() => handleUndoRedoForBBCode('redo')}
                      textareaRef={bbcodeTextareaRef}
                      onSearchOpen={() => {
                        // 搜索面板在属性 tab 内常驻显示：保证切到属性 tab
                        setRightPanelTab('properties');
                      }}
                    />
                    {bbcodeErrors.length > 0 && (
                      <div className="border-t border-t-[color:var(--border-color)] bg-[var(--bg-card)]">
                        {/* v35: 展开/折叠按钮 */}
                        <div
                          onClick={() => setBbcodeErrorsExpanded(prev => !prev)}
                          className="py-[6px] px-[12px] cursor-pointer flex items-center gap-[6px]"
                        >
                          <span className="text-[var(--tone-danger)] text-[12px] select-none inline-flex items-center gap-[6px]">
                            <Icon name={bbcodeErrorsExpanded ? 'chevronDown' : 'chevronRight'} size={12} /> BBCode 语法错误（{bbcodeErrors.length} 个）
                          </span>
                        </div>
                        {/* v35: 最大高度 + 滚动条 + 点击跳转 */}
                        {bbcodeErrorsExpanded && (
                          <div className="max-h-[200px] overflow-y-auto pt-[0px] px-[12px] pb-[6px]">
                            {bbcodeErrors.map((err, i) => (
                              <div
                                key={i}
                                onClick={() => jumpToBbcodeLine(err.line)}
                                className="text-[var(--tone-danger)] text-[12px] mt-[2px] cursor-pointer py-[2px] px-[4px] rounded-[var(--radius-chip)]"
                                onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--tone-danger-soft)'; }}
                                onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                                title="点击跳转到对应行"
                              >
                                行 {err.line}：{err.message}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
                {sectionLoading && <SectionLoadingOverlay label="正在加载本节内容…" />}
              </div>
            ) : (
              <div
                className="bg-[var(--bg-card)] text-[var(--text-secondary)] flex-1 flex items-center justify-center text-xs"
              >
                请在左侧选择一个节开始编辑
              </div>
            )}
          </main>

          {/* 底部状态栏：移出 main，放外层 flex 容器中 shrink-0 贴底 */}
          {section && !(isMobile && keyboardOpen) && (
            <BottomStatusBar
              editorMode={editorMode}
              onSwitchMode={handleSwitchEditorMode}
            />
          )}
          </div>

          {/* ===== 安卓版：右侧面板默认折叠（只露 tab 头，点击展开，不盖编辑区） =====
              键盘弹出时隐藏面板头，把纵向空间让给正文输入；
              例外：焦点在面板内（正在面板里输入）时保持展开，否则输入框会被卸载 */}
          {isMobile && (!keyboardOpen || mobilePanelOpen) && (
            <aside
              data-mobile-panel
              className="border-[color:var(--border-color)] bg-[var(--bg-card)] shrink-0 flex flex-col border-t"
              style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
            >
              {/* 移动端面板头：4 个带文字的 tab（切换内容并自动展开）+ 折叠按钮 */}
              <div className="border-[color:var(--border-color)] shrink-0 flex items-stretch border-b">
                <div className="flex-1 grid grid-cols-4">
                  {([
                    { key: 'properties', icon: 'settings', label: '属性' },
                    { key: 'dice', icon: 'dices', label: '骰子' },
                    { key: 'gallery', icon: 'image', label: '资源库' },
                    { key: 'characters', icon: 'users', label: '人物' },
                  ] as const).map((t) => {
                    const active = rightPanelTab === t.key;
                    return (
                      <button
                        key={t.key}
                        aria-label={t.label}
                        aria-pressed={active}
                        title={t.label}
                        onClick={() => {
                          setRightPanelTab(t.key);
                          if (!mobilePanelOpen) setMobilePanelOpen(true);
                        }}
                        className="flex flex-col items-center justify-center gap-0.5 h-11"
                        style={{
                          color: active ? 'var(--accent)' : 'var(--text-secondary)',
                          background: active ? 'var(--accent-soft)' : 'transparent',
                        }}
                      >
                        <Icon name={t.icon} size={16} />
                        <span className="text-[10px] leading-none">{t.label}</span>
                      </button>
                    );
                  })}
                </div>
                {/* 独立展开/折叠按钮 */}
                <button
                  onClick={() => setMobilePanelOpen(!mobilePanelOpen)}
                  className="text-[var(--text-secondary)] border-l border-l-[color:var(--border-color)] shrink-0 w-11 h-11 flex items-center justify-center"
                  title={mobilePanelOpen ? '收起面板' : '展开面板'}
                  aria-label={mobilePanelOpen ? '收起面板' : '展开面板'}
                  aria-expanded={mobilePanelOpen}
                >
                  <span
                    className="flex items-center justify-center"
                    style={{ transform: mobilePanelOpen ? 'none' : 'rotate(180deg)' }}
                  >
                    <Icon name="chevronDown" size={16} />
                  </span>
                </button>
              </div>
              {/* 内容区：仅展开时渲染，max-h 限制 + 可滚动 */}
              {mobilePanelOpen && (
                <div className="max-h-[35vh] overflow-y-auto">
                  <RightPanel
                    activeTab={rightPanelTab}
                    setActiveTab={setRightPanelTab}
                    section={section}
                    onRenameSection={handleRenameSection}
                    onJumpToDice={handleJumpToDice}
                    onRestoreDice={handleRestoreDice}
                    onInsertUnrolledDice={handleInsertUnrolledDice}
                    onCheckDiceExists={handleCheckDiceExists}
                    selectedImage={selectedImage}
                    onSetImageSize={handleSetImageSize}
                    richTextEditorCommandsRef={richTextEditorCommandsRef}
                    onShowToast={(msg) => setToast(msg)}
                    width={undefined}
                    editorMode={editorMode}
                    bbcodeTextareaRef={bbcodeTextareaRef}
                    visualEditorRef={visualEditorRef}
                    bbcodeValue={bbcodeDraft}
                    onBBCodeChange={setBbcodeDraft}
                    hideHeader
                  />
                </div>
              )}
            </aside>
          )}

          {!isMobile && !rightSidebarCollapsed && (
            <>
              <ResizeHandle
                side="right"
                onResize={(delta) => setRightSidebarWidth((w) => {
                  const next = Math.min(480, Math.max(280, w + delta));
                  userRightWidthRef.current = next;
                  return next;
                })}
              />

              <RightPanel
                activeTab={rightPanelTab}
                setActiveTab={setRightPanelTab}
                section={section}
                onCollapse={handleCollapseRightPanel}
                onRenameSection={handleRenameSection}
                onJumpToDice={handleJumpToDice}
                onRestoreDice={handleRestoreDice}
                onInsertUnrolledDice={handleInsertUnrolledDice}
                onCheckDiceExists={handleCheckDiceExists}
                selectedImage={selectedImage}
                onSetImageSize={handleSetImageSize}
                richTextEditorCommandsRef={richTextEditorCommandsRef}
                onShowToast={(msg) => setToast(msg)}
                width={rightSidebarWidth}
                editorMode={editorMode}
                bbcodeTextareaRef={bbcodeTextareaRef}
                visualEditorRef={visualEditorRef}
                bbcodeValue={bbcodeDraft}
                onBBCodeChange={setBbcodeDraft}
              />
            </>
          )}

          {/* 桌面端右栏折叠状态：显示展开按钮 */}
          {!isMobile && rightSidebarCollapsed && (
            <button
              onClick={() => setRightSidebarCollapsed(false)}
              title="展开右侧面板"
              className="bg-[var(--bg-card)] border-[color:var(--border-color)] text-[var(--text-secondary)] cursor-pointer shrink-0 flex items-center justify-center w-8 border-l active:scale-95"
              onMouseEnter={(e) => {
                e.currentTarget.style.background = 'var(--bg-hover)';
                e.currentTarget.style.color = 'var(--accent)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = 'var(--bg-card)';
                e.currentTarget.style.color = 'var(--text-secondary)';
              }}
            >
              ◀
            </button>
          )}

          {/* ===== 移动端：左抽屉（目录） ===== */}
          {isMobile && leftDrawerOpen && (
            <div
              className="mobile-drawer-backdrop absolute inset-0 z-30 bg-black/50"
              onClick={() => setLeftDrawerOpen(false)}
            >
              <div
                className="bg-[var(--bg-card)] mobile-drawer-panel-left absolute left-0 top-0 bottom-0 w-[85%] max-w-[320px] shadow-2xl flex flex-col"
                onClick={(e) => e.stopPropagation()}
              >
                {/* 抽屉头部：关闭按钮 + 标题 */}
                <div
                  className="border-[color:var(--border-color)] shrink-0 flex items-center justify-between px-3 py-2 border-b"
                >
                  <div className="text-[var(--text-primary)] text-sm font-semibold">目录</div>
                  <button aria-label="关闭"
                    onClick={() => setLeftDrawerOpen(false)}
                    className="text-[var(--text-secondary)] w-11 h-11 flex items-center justify-center rounded-lg"
                  >
                    <Icon name="x" size={14} />                  </button>
                </div>
                <div className="flex-1 overflow-hidden">
                  <DirectoryTree
                    volumes={volumes}
                    chapters={chapters}
                    sections={sections}
                    activeChapterId={activeChapterId}
                    activeSectionId={activeSectionId}
                    sectionStats={sectionStats}
                    expandedVolumeIds={expandedVolumeIds}
                    expandedChapterIds={expandedChapterIds}
                    onSelectChapter={(id) => { setActiveChapter(id); }}
                    onSelectSection={(id) => { setActiveSection(id); setLeftDrawerOpen(false); }}
                    onOpenOutline={() => { setLeftDrawerOpen(false); setPanelModal('outline'); }}
                    onCreateVolume={() => {
                      if (activeStoryId) {
                        const volCount = volumes.length + 1;
                        createVolume(activeStoryId, `第${volCount}卷`);
                      }
                    }}
                    onCreateChapter={(volumeId) => {
                      if (activeStoryId) {
                        const chapCount = chapters.filter((c) => c.volume_id === volumeId).length + 1;
                        createChapter(activeStoryId, `第${chapCount}章`, volumeId);
                      }
                    }}
                    onCreateSection={(chapterId) => createSection(chapterId, '新的节')}
                    onCreateVolumeAt={(anchorId, position) => {
                      if (activeStoryId) {
                        const volCount = volumes.length + 1;
                        createVolumeAt(activeStoryId, `第${volCount}卷`, anchorId, position);
                      }
                    }}
                    onCreateChapterAt={(volumeId, anchorId, position) => {
                      if (activeStoryId) {
                        const chapCount = chapters.filter((c) => c.volume_id === volumeId).length + 1;
                        createChapterAt(activeStoryId, `第${chapCount}章`, volumeId, anchorId, position);
                      }
                    }}
                    onCreateSectionAt={(chapterId, anchorId, position) => createSectionAt(chapterId, '新的节', anchorId, position)}
                    onRenameVolume={renameVolume}
                    onRenameChapter={renameChapter}
                    onRenameSection={renameSection}
                    onDeleteVolume={deleteVolume}
                    onDeleteChapter={deleteChapter}
                    onDeleteSection={deleteSection}
                    onToggleVolume={toggleVolume}
                    onToggleChapter={toggleChapter}
                    onReorderVolumes={(orderedIds) =>
                      activeStoryId && reorderVolumes(orderedIds)
                    }
                    onReorderChapters={(orderedIds) =>
                      activeStoryId && reorderChapters(orderedIds)
                    }
                    onMoveChapters={(targetVolumeId, orderedIds) =>
                      activeStoryId && moveChapters(activeStoryId, targetVolumeId, orderedIds)
                    }
                    onMoveSections={(targetChapterId, orderedIds) =>
                      moveSections(targetChapterId, orderedIds)
                    }
                    onReorderSections={reorderSections}
                    onSyncToOutline={structureSync.openDialog}
                  />
                </div>
              </div>
            </div>
          )}

        </div>
      )}

      {/* 关联 NGA 帖子弹窗 */}
      <NgaLinkDialog
        open={ngaLinkOpen}
        onClose={() => setNgaLinkOpen(false)}
        storyId={activeStoryId}
        link={ngaLink}
        onChange={setNgaLink}
      />

      {/* 大纲 / 人物角色 弹窗 */}
      <Modal
        open={panelModal !== null}
        onClose={() => setPanelModal(null)}
        contentClassName="flex flex-col overflow-hidden w-[min(1120px,94vw)] h-[min(86vh,880px)] max-md:w-screen max-md:h-screen max-md:max-h-none max-md:rounded-none"
      >
        <header
          className="flex items-center justify-between px-3 md:px-4 py-2 md:py-2.5 shrink-0"
          style={{ background: 'var(--an-paper-2)', borderBottom: '3px solid var(--an-ink)' }}
        >
          <div className="text-[var(--an-ink)] flex items-center gap-1.5" style={{ fontFamily: 'var(--an-font-display)', fontSize: 16 }}>
            <Icon name={panelModal === 'outline' ? 'pen' : 'users'} size={16} />
            {panelModal === 'outline' ? '大纲' : '人物角色'}
          </div>
          <button
            aria-label="关闭面板"
            onClick={() => setPanelModal(null)}
            className="w-8 h-8 flex items-center justify-center rounded-[10px] text-[var(--an-ink-soft)] hover:bg-[var(--an-pink-soft)] hover:text-[var(--an-ink)] transition-colors"
            title="关闭"
          >
            ✕
          </button>
        </header>
        <div className="flex-1 overflow-hidden min-h-0 flex flex-col md:flex-row">
          {panelModal === 'character' && (
            <CharacterPanel richTextEditorCommandsRef={richTextEditorCommandsRef} />
          )}
          {panelModal === 'outline' && (
            <>
              <OutlineTree
                onJumpToChapter={(chapterId) => {
                  setActiveChapter(chapterId);
                  setPanelModal(null);
                }}
              />
              <main className="bg-[var(--an-paper)] min-h-[0px] flex-1 flex flex-col overflow-hidden md:border-l-2 md:border-l-[color:var(--an-ink)]">
                <div
                  className="shrink-0 flex flex-wrap items-center justify-end gap-1.5 md:gap-2 px-2.5 md:px-4 py-2"
                  style={{ background: 'var(--an-paper-2)', borderBottom: '2px solid var(--an-ink)', borderTop: '2px solid var(--an-ink)' }}
                >
                  <button
                    onClick={() => structureSync.openDialog('outline')}
                    className="an-btn an-btn--sm an-btn--mint text-[11px] md:text-xs"
                  >
                    <span className="inline-flex items-center gap-1">
                      <Icon name="copy" size={13} />
                      大纲 → 目录
                    </span>
                  </button>
                  <button
                    onClick={() => structureSync.openDialog('directory')}
                    className="an-btn an-btn--sm an-btn--ghost text-[11px] md:text-xs"
                  >
                    <span className="inline-flex items-center gap-1">
                      <Icon name="copy" size={13} />
                      目录 → 大纲
                    </span>
                  </button>
                </div>
                <OutlineEditor />
              </main>
            </>
          )}
        </div>
      </Modal>

      {/* 发送至 NGA：选节 → BBCode 预览 → 二次确认 */}
      <NgaSendDialog
        open={ngaSendOpen}
        onClose={() => setNgaSendOpen(false)}
        volumes={volumes}
        chapters={chapters}
        sections={sections}
        defaultSectionId={ngaSendSectionId ?? activeSectionId}
        ngaLink={ngaLink}
        sending={ngaSending}
        isElectron={isElectron}
        onOpenLink={() => {
          setNgaSendOpen(false);
          setNgaLinkOpen(true);
        }}
        resolveBbcode={resolveSectionBbcode}
        onSend={performNgaSend}
      />

      {/* 从 NGA 更新：检测楼层 → 选范围/切分 → 追加到作品末尾 */}
      <NgaUpdateDialog
        open={ngaUpdateOpen}
        onClose={() => setNgaUpdateOpen(false)}
        threadUrl={ngaLink?.thread?.url ?? null}
        cookies={ngaCookies ?? ''}
        onAppend={handleAppendCollectedSections}
      />

      {/* 按时发布更新：选节 + 发布时间 → 到点自动发送至 NGA */}
      <NgaScheduleDialog
        open={ngaScheduleOpen}
        onClose={() => setNgaScheduleOpen(false)}
        storyId={activeStoryId}
        storyTitle={story?.title || ''}
        volumes={volumes}
        chapters={chapters}
        sections={sections}
        ngaLink={ngaLink}
        defaultSectionId={activeSectionId}
        hasCookie={!!ngaCookies}
        isElectron={isElectron}
        onOpenLink={() => {
          setNgaScheduleOpen(false);
          setNgaLinkOpen(true);
        }}
      />

      {/* Toast 提示 */}
      {toast && (
        <div
          className="bg-[var(--text-primary)] text-[var(--bg-card)] absolute left-1/2 top-6 z-50 -translate-x-1/2 px-4 py-2 rounded-lg shadow-lg text-xs font-medium"
        >
          {toast}
        </div>
      )}

      {/* 骰子配置弹窗 */}
      <DiceConfigDialog
        onSaveNew={(payload) => {
          richTextEditorCommandsRef.current?.insertDice(payload as DiceBlockPayloadV2);
        }}
        onSaveEdit={(blockId, payload) => {
          richTextEditorCommandsRef.current?.updateDiceBlock(blockId, payload);
        }}
      />

      {/* 同步对话框（支持大纲→目录 和 目录→大纲 两个方向） */}
      <SyncDialog
        open={structureSync.open}
        onClose={structureSync.close}
        source={structureSync.source}
        volumeDiffs={structureSync.volumeDiffs}
        chapterDiffs={structureSync.chapterDiffs}
        onConfirm={structureSync.applySync}
      />

      {/* ===== 移动端全屏专注编辑模式 =====
          用户点 ⤢ 按钮进入，编辑器占据全部可视空间（键盘弹出时编辑区不被挤窄） */}
      {focusMode && section && activeChapter && (
        <div
          className="fixed top-0 left-0 right-0 z-50 flex flex-col"
          style={{
            // 键盘弹出时 fixed 浮层不随根容器收缩，需要自行减去键盘高度
            height: keyboardOpen
              ? 'calc(100dvh - var(--keyboard-height, 0px))'
              : isMobile
                ? focusModeViewportHeight
                : '100dvh',
            background: 'var(--bg-page)',
          }}
        >
          <header
            className="bg-[var(--bg-card)] border-b border-b-[color:var(--border-color)] shrink-0 flex items-center gap-2 px-3 py-2"
          >
            <button
              onClick={() => void toggleFocusFullscreen()}
              className="text-[var(--an-ink-soft)] shrink-0 w-8 h-8 flex items-center justify-center rounded-[10px] transition-all duration-150 hover:bg-[var(--an-pink-soft)] hover:text-[var(--an-ink)] active:scale-90 active:bg-[var(--an-pink)] active:text-[#fff]"
              title={isFocusFullscreen ? '退出全屏' : '进入全屏'}
              aria-label={isFocusFullscreen ? '退出全屏' : '进入全屏'}
            >
              {isFocusFullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </button>
            <div className="flex-1 min-w-0">
              <div className="text-[var(--text-primary)] text-sm font-semibold truncate">
                {activeVolume?.title || '未命名卷'} - {activeChapter.title} - {section.title}
              </div>
            </div>
            <span
              className="shrink-0 inline-flex items-center gap-1.5 px-2.5 h-8 rounded-lg text-[16px] font-bold tabular-nums select-none pointer-events-none"
              style={{ color: '#e5484d' }}
              title="本次专注计时（每次进入专注模式从 0 开始）"
              aria-label={`本次专注时长 ${formatFocusDuration(focusElapsedSec)}`}
            >
              <Icon name="clock" size={18} />
              {formatFocusDuration(focusElapsedSec)}
            </span>
            <button aria-label="退出专注模式"
              onClick={() => setFocusMode(false)}
              className="text-[var(--an-ink-soft)] shrink-0 w-8 h-8 flex items-center justify-center rounded-[10px] transition-all duration-150 hover:bg-[var(--an-pink-soft)] hover:text-[var(--an-ink)] active:scale-90 active:bg-[var(--an-pink)] active:text-[#fff]"
              title="退出专注模式"
            >
              <Icon name="x" size={14} />
            </button>
          </header>
          <div className="flex-1 flex flex-col overflow-hidden min-h-0">
            {editorMode === 'visual' ? (
              <VisualEditorPane
                commandsRef={richTextEditorCommandsRef}
                editorRef={visualEditorRef}
                onDiceRolled={handleDiceRolled}
                onEditDiceBlock={handleEditDiceBlock}
                onImageSelected={setSelectedImage}
                onShowToast={setToast}
                onSearchOpen={handleOpenSearchPanel}
              />
            ) : (
              <BBCodeEditor
                value={bbcodeDraft}
                onChange={handleBbcodeChange}
                onDebouncedChange={handleBbcodeDebouncedChange}
                onUndo={() => handleUndoRedoForBBCode('undo')}
                onRedo={() => handleUndoRedoForBBCode('redo')}
                textareaRef={bbcodeTextareaRef}
                onSearchOpen={() => {
                  setRightPanelTab('properties');
                }}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

