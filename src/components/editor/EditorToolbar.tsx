import React, { useEffect, useState, useRef } from 'react';
import type { Editor } from '@tiptap/core';
import { useEditorState } from '@tiptap/react';
import {
  Bold,
  Italic,
  Underline,
  Strikethrough,
  Superscript,
  Subscript,
  Dices,
  Image as ImageIcon,
  Import,
  Smile,
  Quote,
  ChevronDown,
  Table,
  Code,
  Link,
  Unlink,
  Undo2,
  Redo2,
  Minus,
  Eraser,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  Clock,
  Calendar,
} from 'lucide-react';
import {
  NGA_COLORS,
  NGA_DEFAULT_FONT,
  NGA_DEFAULT_FONT_SIZE,
  NGA_DEFAULT_COLOR,
  NGA_DEFAULT_IMAGE_SIZE,
  percentToCssFontSize,
} from '../../types';
import {
  // 选区 ALL 语义判定：供工具栏激活态（B/I/U/S 高亮）实时计算使用
  isBoldFullyActive,
  isItalicFullyActive,
  isUnderlineFullyActive,
  isStrikeFullyActive,
} from '../../editor/tiptap/selectionPredicates';
import { createAnkeToolbarCommands, type AnkeToolbarCommands } from '../../editor/tiptap/toolbarCommands';
import { useEditorStore } from '../../store/editorStore';
import { useDiceStore } from '../../store/diceStore';
// 改动 2：夜间模式感知（字色下拉弹窗的黑色色块翻转）
import { useThemeStore } from '../../store/themeStore';
import { DiceNGAImportDialog } from '../dice/DiceNGAImportDialog';
import { FontPicker } from './FontPicker';
import { SmileyPicker } from './SmileyPicker';
import { toSmileCode } from '../../types/ngaSmiles';
import {
  ToolbarBtn,
  GroupDivider,
  useDismiss,
  selectToolbarActiveState,
  isCollapsedSelection,
  rowContainer,
  groupContainer,
  popoverPanel,
  fontSizeGroupStyle,
} from './editorToolbar/toolbarPrimitives';
import {
  ImageSizePopover,
  CollapsePopover,
  TablePopover,
  LinkPopover,
} from './editorToolbar/ToolbarPopovers';
import {
  cssColorToNga,
  cssFontToNga,
  ptToSizePercent,
} from '../../utils/ngaHtmlToBBCode';

interface EditorToolbarProps {
  /** Tiptap（ProseMirror）编辑器实例 */
  editor?: Editor | null;
  /**
   * 兼容保留：调用方（TiptapEditorPane / 测试）仍会传入，
   * 迁移到 Tiptap 内核后本组件内部已不再使用该引用。
   */
  editorElRef: React.MutableRefObject<HTMLElement | null>;
  savedRangeRef?: React.MutableRefObject<Range | null>;
  onInsertImage: (src: string, size?: string) => void;
  onInsertDice: () => void;
  onShowToast?: (msg: string) => void;
  /** 撤销回调（走自定义历史栈，替代 execCommand('undo')） */
  onUndo?: () => void;
  /** 重做回调（走自定义历史栈，替代 execCommand('redo')） */
  onRedo?: () => void;
  /** 是否可撤销（控制按钮禁用态） */
  canUndo?: boolean;
  /** 是否可重做（控制按钮禁用态） */
  canRedo?: boolean;
  /** 需求2: 快捷键处理函数注册回调 */
  onShortcutReady?: (handlers: ShortcutHandlers) => void;
  /** 样式面板折叠态（受控；不传时内部自行管理，默认移动端折叠） */
  collapsed?: boolean;
  /** 切换样式面板折叠态（受控时必传） */
  onToggleCollapsed?: () => void;
}

/** 需求2: 工具栏快捷键处理函数集合 */
export interface ShortcutHandlers {
  bold: () => void;
  italic: () => void;
  underline: () => void;
  strike: () => void;
  collapse: () => void;
}

export function EditorToolbar({
  editor: tiptapEditor = null,
  savedRangeRef,
  onInsertImage,
  onInsertDice,
  onShowToast,
  onUndo,
  onRedo,
  canUndo = false,
  canRedo = false,
  onShortcutReady,
  collapsed: collapsedProp,
  onToggleCollapsed,
}: EditorToolbarProps) {
  const [urlInput, setUrlInput] = useState('');
  const [showUrlBox, setShowUrlBox] = useState(false);
  const [styleRowCollapsedInternal, setStyleRowCollapsedInternal] = useState(
    () => {
      if (typeof window === 'undefined') return false;
      return window.innerWidth < 768;
    }
  );
  const styleRowCollapsed = collapsedProp ?? styleRowCollapsedInternal;
  const toggleStyleRow = () => {
    if (onToggleCollapsed) onToggleCollapsed();
    else setStyleRowCollapsedInternal((v) => !v);
  };

  // 状态
  const [smileyOpen, setSmileyOpen] = useState(false);
  const smileyRef = useDismiss(smileyOpen, () => setSmileyOpen(false));

  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [linkLabel, setLinkLabel] = useState('');
  const linkRef = useDismiss(linkOpen, () => setLinkOpen(false));

  const [collapseOpen, setCollapseOpen] = useState(false);
  const [collapseTitle, setCollapseTitle] = useState('');
  const collapseRef = useDismiss(collapseOpen, () => setCollapseOpen(false));

  const [tableOpen, setTableOpen] = useState(false);
  const [tableRows, setTableRows] = useState(3);
  const [tableCols, setTableCols] = useState(3);
  const tableRef = useDismiss(tableOpen, () => setTableOpen(false));

  const [imageSizeOpen, setImageSizeOpen] = useState(false);
  const [imageSize, setImageSize] = useState<typeof NGA_DEFAULT_IMAGE_SIZE>(
    NGA_DEFAULT_IMAGE_SIZE,
  );
  const imageSizeRef = useDismiss(imageSizeOpen, () => setImageSizeOpen(false));

  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const colorPickerRef = useDismiss(colorPickerOpen, () => setColorPickerOpen(false));
  // 改动 2：暗色模式下字色下拉弹窗的黑色色块要翻转为白色，避免与暗色背景混淆
  const isDark = useThemeStore((s) => s.mode === 'dark');

  // 字号 input 本地态：允许用户输入 < 20 或 > 500 临时值，失焦时自动钳位到 [20, 500]
  // 这样用户可以连续输入多位数字且不丢焦点（每次 onChange 不触发 focusEditor）
  const [fontSizeInputValue, setFontSizeInputValue] = useState<string>('');
  const fontSizeInputRef = useRef<HTMLInputElement>(null);

  // NGA 安价导入弹窗状态
  const [showNGAImport, setShowNGAImport] = useState(false);

  // 激活状态 —— v17 修复：cursorStyles 严格优先
  //   - activeStylesLocked=true 时：优先读 activeStyles（用户主动点击设置的样式意图，后续输入会延续）
  //   - activeStylesLocked=false 时：只读 cursorStyles（光标处实际样式），不再 fallback activeStyles
  //   - 效果：工具栏高亮 = 光标处实际样式，cursorStyles.bold=false 时 B 按钮不高亮
  // v26: 选区非折叠时,优先用 isXxxFullyActive() (ALL 语义) 覆盖 cursorStyles
  //   - 选区全部加粗 → B 按钮高亮
  //   - 选区部分加粗部分未加粗 → B 按钮不高亮(原 cursorStyles 可能是加粗,被覆盖)
  // v26:isCollapsedSelection 在文件下方定义为 function declaration (可被 hoisting)
  const activeStylesFromStore = useEditorStore((s) => s.activeStyles);
  const cursorStylesFromStore = useEditorStore((s) => s.cursorStyles);
  const activeStylesLocked = useEditorStore((s) => s.activeStylesLocked);

  // v26:每次 render 时实时计算选区 ALL 状态
  const selIsCollapsed = isCollapsedSelection();
  const isAllBold = !selIsCollapsed && isBoldFullyActive();
  const isAllItalic = !selIsCollapsed && isItalicFullyActive();
  const isAllUnderline = !selIsCollapsed && isUnderlineFullyActive();
  const isAllStrike = !selIsCollapsed && isStrikeFullyActive();

  const activeBold = activeStylesLocked
    ? (activeStylesFromStore.bold ?? false)
    : isAllBold || (cursorStylesFromStore.bold ?? false);
  const activeItalic = activeStylesLocked
    ? (activeStylesFromStore.italic ?? false)
    : isAllItalic || (cursorStylesFromStore.italic ?? false);
  const activeUnderline = activeStylesLocked
    ? (activeStylesFromStore.underline ?? false)
    : isAllUnderline || (cursorStylesFromStore.underline ?? false);
  const activeStrike = activeStylesLocked
    ? (activeStylesFromStore.strike ?? false)
    : isAllStrike || (cursorStylesFromStore.strike ?? false);
  const activeSup = activeStylesLocked
    ? (activeStylesFromStore.sup ?? false)
    : (cursorStylesFromStore.sup ?? false);
  const activeSub = activeStylesLocked
    ? (activeStylesFromStore.sub ?? false)
    : (cursorStylesFromStore.sub ?? false);

  // 颜色：activeStyles.color (CSS) → cssColorToNga → NGA name；fallback cursorStyles 反查
  // v17 修复：未锁定时只读 cursorStyles（去掉 activeStyles fallback，确保高亮严格对应光标处实际样式）
  const activeColorNgaName = (() => {
    if (activeStylesLocked) {
      // locked 时只读 activeStyles
      if (activeStylesFromStore.color) {
        const n = cssColorToNga(activeStylesFromStore.color);
        if (n) return n;
      }
      return NGA_DEFAULT_COLOR;
    }
    // 未锁定时只读 cursorStyles
    if (cursorStylesFromStore.color) {
      const n = cssColorToNga(cursorStylesFromStore.color);
      if (n) return n;
    }
    return NGA_DEFAULT_COLOR;
  })();
  // 字号：activeStyles.fontSize (CSS) → ptToSizePercent → 实际百分比
  // v17 修复：未锁定时只读 cursorStyles
  const activeFontSizePct = (() => {
    if (activeStylesLocked) {
      if (activeStylesFromStore.fontSize) {
        const pct = ptToSizePercent(activeStylesFromStore.fontSize);
        if (pct != null) return pct;
      }
      return NGA_DEFAULT_FONT_SIZE;
    }
    if (cursorStylesFromStore.fontSize) {
      const pct = ptToSizePercent(cursorStylesFromStore.fontSize);
      if (pct != null) return pct;
    }
    return NGA_DEFAULT_FONT_SIZE;
  })();
  // 字号 input 本地态：仅在 input 未聚焦时同步 store 变化 → 显示（避免打断用户输入）
  useEffect(() => {
    if (
      document.activeElement !== fontSizeInputRef.current &&
      String(activeFontSizePct) !== fontSizeInputValue
    ) {
      setFontSizeInputValue(String(activeFontSizePct));
    }
    // 仅依赖 activeFontSizePct 即可；fontSizeInputValue 自身变化不应触发此 effect
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeFontSizePct]);
  // 字体：activeStyles.fontFamily (CSS) → cssFontToNga → NGA value
  // v17 修复：未锁定时只读 cursorStyles
  const activeFontNga = (() => {
    if (activeStylesLocked) {
      if (activeStylesFromStore.fontFamily) {
        const n = cssFontToNga(activeStylesFromStore.fontFamily);
        if (n) return n;
      }
      return NGA_DEFAULT_FONT;
    }
    if (cursorStylesFromStore.fontFamily) {
      const n = cssFontToNga(cursorStylesFromStore.fontFamily);
      if (n) return n;
    }
    return NGA_DEFAULT_FONT;
  })();

  // 激活态：列表 / 对齐（Tiptap 内核，等价于旧 DOM 判定）
  // S12：改为 useEditorState 订阅事务驱动重渲染，取数与 TiptapEditorPane 的 store
  // 更新策略解耦（store 仅在 cursorStyles 真正变化时写入，不能作为唯一重渲染源）。
  const toolbarActiveState = useEditorState({
    editor: tiptapEditor,
    selector: selectToolbarActiveState,
  });
  const activeUL = toolbarActiveState?.isBulletList ?? false;
  const activeOL = toolbarActiveState?.isOrderedList ?? false;
  const activeAlign = toolbarActiveState?.textAlign ?? 'left';
  const isInTable = toolbarActiveState?.isInTable ?? false;

  const showToast = (msg: string) => {
    onShowToast?.(msg);
  };

  // ------------------------------------------------------------
  // Tiptap 内核命令桥（改造方案 S8）：工具栏「命令层」分派点
  //   传入 editor（TiptapEditorPane）→ 走 ProseMirror 事务；
  //   首帧 editor 尚未初始化时（ttCmd 为 null）相关命令为空操作。
  //   UI / 图标 / 布局 / 折叠行为完全不变，只替换命令调用层。
  // ------------------------------------------------------------
  const ttCmd: AnkeToolbarCommands | null = tiptapEditor
    ? createAnkeToolbarCommands({ getEditor: () => tiptapEditor, onToast: showToast })
    : null;

  // 需求2: 快捷键按钮 ref — 通过 .click() 复用按钮 onClick 逻辑
  const boldBtnRef = useRef<HTMLButtonElement>(null);
  const italicBtnRef = useRef<HTMLButtonElement>(null);
  const underlineBtnRef = useRef<HTMLButtonElement>(null);
  const strikeBtnRef = useRef<HTMLButtonElement>(null);
  const collapseBtnRef = useRef<HTMLButtonElement>(null);

  // 需求2: 通过 onShortcutReady 把快捷键处理函数注册到 RichTextEditor
  useEffect(() => {
    if (!onShortcutReady) return;
    const triggerClick = (ref: React.RefObject<HTMLButtonElement>) => {
      if (ref.current) {
        ref.current.click();
      } else {
        // 工具栏折叠时先展开再延迟点击
        if (onToggleCollapsed) {
          if (styleRowCollapsed) onToggleCollapsed();
        } else {
          setStyleRowCollapsedInternal(false);
        }
        requestAnimationFrame(() => {
          ref.current?.click();
        });
      }
    };
    onShortcutReady({
      bold: () => triggerClick(boldBtnRef),
      italic: () => triggerClick(italicBtnRef),
      underline: () => triggerClick(underlineBtnRef),
      strike: () => triggerClick(strikeBtnRef),
      collapse: () => triggerClick(collapseBtnRef),
    });
  }, [onShortcutReady]);

  const handleUrlConfirm = () => {
    const url = urlInput.trim();
    if (!url) return;
    if (tiptapEditor) {
      onInsertImage(url, imageSize);
    }
    setUrlInput('');
    setShowUrlBox(false);
  };

  // 字号改变：实时应用到选区（Tiptap 事务）
  //   editor 尚未初始化的首帧：仅同步 activeStyles（不触碰 DOM 命令）
  const handleFontSizeChange = (percent: number, _opts: { skipFocus?: boolean } = {}): void => {
    if (ttCmd) {
      ttCmd.setFontSizePercent(percent);
      return;
    }
    const cssSize = percentToCssFontSize(percent);
    useEditorStore.getState().setActiveStyles({ fontSize: cssSize });
    useEditorStore.getState().lockActiveStyles();
  };

  /**
   * 插入 NGA 表情 BBCode（[s:pack:face]）。
   * 面板保持打开，方便连续插入多个表情。
   */
  const handleSmileyPick = (pack: string, face: string) => {
    const text = toSmileCode(pack, face);
    ttCmd?.insertText(text);
    showToast(`已插入 ${text}`);
  };

  const handleLinkConfirm = () => {
    const url = linkUrl.trim();
    if (!url) return;
    if (ttCmd) {
      ttCmd.insertLink(url, linkLabel);
    }
    setLinkUrl('');
    setLinkLabel('');
    setLinkOpen(false);
  };

  const handleCollapseConfirm = () => {
    if (ttCmd) {
      ttCmd.insertCollapse(collapseTitle);
    }
    setCollapseTitle('');
    setCollapseOpen(false);
  };

  const handleTableConfirm = () => {
    if (ttCmd) {
      ttCmd.insertTable(tableRows, tableCols);
    }
    setTableOpen(false);
  };

  // 移动端：折叠态由外部按钮统一控制（编辑页第二行「样式」；
  // 键盘弹出时改由本工具栏内的 ▾ 按钮兜底）。
  // 此时不渲染空工具栏——否则编辑区上方会多出一条空白条，看起来像渲染异常。
  if (styleRowCollapsed && collapsedProp !== undefined) return null;

  return (
    <div
      className="flex flex-col py-[7px] px-[12px] relative mobile-toolbar-root"
      style={{
        background: 'var(--an-paper-2)',
        borderBottom: '1px solid var(--an-ink-faint)',
      }}
    >
      {/* 折叠状态下：样式开关由外部（编辑区「导出图片」工具行）承载，这里不再占用整行 */}
      {styleRowCollapsed && collapsedProp === undefined && (
        <div className="flex justify-end py-[2px]">
          <ToolbarBtn
            title="展开所有样式工具"
            onClick={toggleStyleRow}
            style={{ minWidth: 24, fontSize: 12 }}
          >
            ▸ 样式
          </ToolbarBtn>
        </div>
      )}

      {/* 第一行：B/I/U/del + 上下标 + 颜色/字号/字体 + 列表/对齐 */}
      {!styleRowCollapsed && (
      <div style={rowContainer}>
        <div style={groupContainer}>
          <ToolbarBtn
            btnRef={boldBtnRef}
            title="粗体 (Ctrl+B)"
            onClick={() => {
              if (ttCmd) {
                ttCmd.toggleSimpleMark('bold');
                return;
              }
            }}
            active={activeBold}
          >
            <Bold size={14} />
          </ToolbarBtn>
          <ToolbarBtn
            btnRef={italicBtnRef}
            title="斜体 (Ctrl+I)"
            onClick={() => {
              if (ttCmd) {
                ttCmd.toggleSimpleMark('italic');
                return;
              }
            }}
            active={activeItalic}
          >
            <Italic size={14} />
          </ToolbarBtn>
          <ToolbarBtn
            btnRef={underlineBtnRef}
            title="下划线 (Ctrl+U)"
            onClick={() => {
              if (ttCmd) {
                ttCmd.toggleSimpleMark('underline');
                return;
              }
            }}
            active={activeUnderline}
          >
            <Underline size={14} />
          </ToolbarBtn>
          <ToolbarBtn
            btnRef={strikeBtnRef}
            title="删除线 (Ctrl+Shift+S)"
            onClick={() => {
              if (ttCmd) {
                ttCmd.toggleSimpleMark('strike');
                return;
              }
            }}
            active={activeStrike}
          >
            <Strikethrough size={14} />
          </ToolbarBtn>
          <ToolbarBtn
            title={isCollapsedSelection() ? '请先选中文本' : '上标 [sup]…[/sup]'}
            active={activeSup && !isCollapsedSelection()}
            disabled={isCollapsedSelection()}
            className="tb-mobile-hide"
            onClick={() => {
              if (ttCmd) {
                ttCmd.toggleScriptMark('superscript');
                return;
              }
            }}
          >
            <Superscript size={14} />
          </ToolbarBtn>
          <ToolbarBtn
            title={isCollapsedSelection() ? '请先选中文本' : '下标 [sub]…[/sub]'}
            active={activeSub && !isCollapsedSelection()}
            disabled={isCollapsedSelection()}
            className="tb-mobile-hide"
            onClick={() => {
              if (ttCmd) {
                ttCmd.toggleScriptMark('subscript');
                return;
              }
            }}
          >
            <Subscript size={14} />
          </ToolbarBtn>
        </div>

        <GroupDivider />

        <div style={groupContainer}>
          {/* 颜色：24 色，NGA 标准，带色块下拉 */}
          <div className="relative" ref={colorPickerRef}>
            <ToolbarBtn
              title="文字颜色"
              onClick={() => setColorPickerOpen((v) => !v)}
              active={colorPickerOpen}
            >
              <span
                style={{
                  display: 'inline-block',
                  width: 12,
                  height: 12,
                  borderRadius: 'var(--radius-chip)',
                  // 改动 2：暗色模式下当前色为黑色时，按钮上显示白色（与下拉弹窗一致）
                  background: (() => {
                    const found = NGA_COLORS.find((c) => c.value === activeColorNgaName);
                    if (!found) return 'var(--text-primary)';
                    if (found.value === 'black' && isDark) return 'var(--text-primary)';
                    return found.cssColor;
                  })(),
                  border: '1px solid var(--border-color)',
                  verticalAlign: 'middle',
                  marginRight: 2,
                }}
              />
              <span className="tb-label">颜色</span>
            </ToolbarBtn>
            {colorPickerOpen && (
              <div className="tb-popover" style={{ ...popoverPanel, top: 30, left: 0, minWidth: 220, flexDirection: 'row', flexWrap: 'wrap', gap: 4, maxHeight: 260, overflowY: 'auto' }}>
                {NGA_COLORS.map((c, idx) => {
                  // 改动 2：最后一个色块（黑色）根据主题翻转：
                  // - 暗色模式：value='white', cssColor='#ffffff'（显示白色 + 应用白色）
                  // - 亮色模式：value='black', cssColor='#000000'（显示黑色 + 应用黑色）
                  // 用户原话：夜间模式点击白色色块输出的字色应该是白色
                  const isLast = idx === NGA_COLORS.length - 1;
                  const effectiveCssColor = isLast && isDark ? '#ffffff' : c.cssColor;
                  const displayColor = effectiveCssColor;
                  // 防御性边框：暗色背景下所有色块加亮色细边，避免相近色混淆
                  const baseBorder = isDark
                    ? 'var(--on-accent-border)'
                    : 'var(--swatch-border)';
                  return (
                    <button
                      key={c.value}
                      onClick={() => {
                        if (ttCmd) {
                          ttCmd.setColor(effectiveCssColor);
                        }
                        setColorPickerOpen(false);
                      }}
                      title={isLast && isDark ? '白色' : c.label}
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: 'var(--radius-sm)',
                        background: displayColor,
                        border:
                          c.value === activeColorNgaName
                            ? '2px solid var(--accent)'
                            : `1px solid ${baseBorder}`,
                        cursor: 'pointer',
                        outline: 'none',
                      }}
                    />
                  )
                })}
              </div>
            )}
          </div>

          {/* 字号：6 档百分比 + 自定义百分比（成组美化 #7） */}
          <div
            style={fontSizeGroupStyle}
            onMouseEnter={(e) => { e.currentTarget.style.borderColor = 'var(--accent)'; }}
            onMouseLeave={(e) => { e.currentTarget.style.borderColor = 'var(--border-color)'; }}
          >
            <span className="tb-label">字号</span>

            {/* 自定义字号百分比（input + range 滑动条 20-500%） */}
            <input
              ref={fontSizeInputRef}
              type="number"
              min={20}
              max={500}
              step={1}
              value={fontSizeInputValue}
              onChange={(e) => {
                const raw = e.target.value;
                // 立即更新本地态，允许任意整数（含 < 20 / > 500 / 空 / 非法）
                setFontSizeInputValue(raw);
                if (raw === '') return;
                const v = parseInt(raw, 10);
                if (isNaN(v)) return;
                // 仅在 20-500 范围内实时应用到选区；越界仅更新显示，失焦时再钳位
                if (v < 20 || v > 500) return;
                handleFontSizeChange(v, { skipFocus: true });
              }}
              style={{
                width: 48,
                fontSize: 12,
                padding: '3px 4px',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--border-color)',
                background: 'var(--bg-card)',
                color: 'var(--text-primary)',
                transition: 'border-color 0.15s, box-shadow 0.15s',
              }}
              onFocus={(e) => {
                e.currentTarget.style.borderColor = 'var(--accent)';
                e.currentTarget.style.boxShadow = '0 0 0 2px var(--accent-bg)';
              }}
              onBlur={() => {
                // 失焦时把越界值钳到 20-500，再应用到选区
                let v = parseInt(fontSizeInputValue, 10);
                if (isNaN(v)) v = 20;
                const clamped = Math.max(20, Math.min(500, v));
                if (String(clamped) !== fontSizeInputValue) {
                  setFontSizeInputValue(String(clamped));
                }
                // 若原值越界（<20 或 >500），需要主动应用一次（onChange 中已跳过）
                // 若原值在范围内，onChange 已应用过；但这里统一再应用一次以保证状态一致
                if (clamped !== v || isNaN(parseInt(fontSizeInputValue, 10))) {
                  handleFontSizeChange(clamped, { skipFocus: true });
                } else {
                  // 即使没变也调用一次（确保锁定的 activeStyles 仍反映当前值）
                  handleFontSizeChange(clamped, { skipFocus: true });
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
              }}
              title="输入 20-500 的整数；按 Enter 确认；输入中允许任意整数，失焦时自动钳到 20%"
            />
            {/* 字号左右滑动条 */}
            <input
              type="range"
              min={20}
              max={500}
              step={1}
              value={activeFontSizePct}
              onChange={(e) => {
                const v = parseInt(e.target.value, 10);
                if (isNaN(v)) return;
                setFontSizeInputValue(String(v)); // 同步本地态
                handleFontSizeChange(v, { skipFocus: true });
              }}
              style={{
                width: 80,
                accentColor: 'var(--accent)',
                cursor: 'pointer',
                margin: '0 2px',
              }}
              title="拖动调整字号 20%-500%"
            />
            <span className="text-[12px] text-[var(--text-muted)] mr-[2px]">%</span>
          </div>

          {/* 字体：16 字体（贴纸风下拉，替代原生 select） */}
          <span className="tb-label">字体</span>
          <FontPicker
            value={activeFontNga}
            onChange={(v) => {
              if (!v) return;
              ttCmd?.setFontFamily(v);
            }}
          />

          {/* 当前日期 / 时间 / 分割线 / 清格式：挪到第一行右侧空白处，窄窗口时整组换行到下一行 */}
          <div className="tb-row-tail" style={{ ...groupContainer, marginLeft: 'auto' }}>
            <ToolbarBtn
              title="插入当前日期（年-月-日）"
              onClick={() => {
                const d = new Date();
                const pad = (n: number) => String(n).padStart(2, '0');
                ttCmd?.insertText(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
              }}
            >
              <Calendar size={14} />
            </ToolbarBtn>
            <ToolbarBtn
              title="插入当前时间（时:分:秒）"
              onClick={() => {
                const d = new Date();
                const pad = (n: number) => String(n).padStart(2, '0');
                ttCmd?.insertText(`${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`);
              }}
            >
              <Clock size={14} />
            </ToolbarBtn>
            <ToolbarBtn
              title="分割线 [h][/h]"
              onClick={() => {
                if (ttCmd) {
                  ttCmd.insertHorizontalRule();
                  return;
                }
              }}
            >
              <Minus size={14} />
            </ToolbarBtn>
            <ToolbarBtn
              title="清除格式"
              onClick={() => {
                // 用保存的 range 判断点击前的选区状态（工具栏点击会让编辑器失焦）
                const saved = savedRangeRef?.current;
                const collapsed = !saved || saved.collapsed;
                if (ttCmd) {
                  ttCmd.clearFormat();
                }
                if (collapsed) {
                  // 无选区：重置工具栏样式状态到默认
                  useEditorStore.getState().clearActiveStyles();
                  useEditorStore.getState().unlockActiveStyles();
                  useEditorStore.getState().setCursorStyles({});
                }
                // 有选区：仅清选中文本格式，工具栏由 cursorStyles 后续自然同步
              }}
            >
              <Eraser size={14} />
            </ToolbarBtn>
          </div>
        </div>
      </div>
      )}

      {/* 第二行：列表/对齐 + 图片(含尺寸)/骰子/表情/引用/折叠/表格/代码/链接/取消链接 + 撤销/重做 */}
      {!styleRowCollapsed && (
      <div style={rowContainer}>
        <div style={groupContainer}>
          <ToolbarBtn
            title="无序列表 [list]"
            onClick={() => {
              if (ttCmd) {
                ttCmd.setList('bullet');
                return;
              }
            }}
            active={activeUL}
          >
            • <span className="tb-label">列表</span>
          </ToolbarBtn>
          <ToolbarBtn
            title="有序列表 [list=1]"
            onClick={() => {
              if (ttCmd) {
                ttCmd.setList('ordered');
                return;
              }
            }}
            active={activeOL}
          >
            1. <span className="tb-label">列表</span>
          </ToolbarBtn>

          <ToolbarBtn
            title="左对齐"
            onClick={() => {
              if (ttCmd) {
                ttCmd.setAlign('left');
                return;
              }
            }}
            active={activeAlign === 'left'}
          >
            <ArrowLeft size={14} />
          </ToolbarBtn>
          <ToolbarBtn
            title="居中"
            onClick={() => {
              if (ttCmd) {
                ttCmd.setAlign('center');
                return;
              }
            }}
            active={activeAlign === 'center'}
          >
            <ArrowLeftRight size={14} />
          </ToolbarBtn>
          <ToolbarBtn
            title="右对齐"
            onClick={() => {
              if (ttCmd) {
                ttCmd.setAlign('right');
                return;
              }
            }}
            active={activeAlign === 'right'}
          >
            <ArrowRight size={14} />
          </ToolbarBtn>
        </div>

        <GroupDivider />
        {/* 图片 + 尺寸下拉 */}
        <div className="relative" ref={imageSizeRef}>
          <ToolbarBtn
            title="插入图片（带尺寸）"
            onClick={() => setImageSizeOpen((v) => !v)}
            active={imageSizeOpen}
          >
            <ImageIcon size={14} /> <span className="tb-label">图片</span>
          </ToolbarBtn>
          {imageSizeOpen && (
            <ImageSizePopover
              value={imageSize}
              onChange={(size) => setImageSize(size as typeof NGA_DEFAULT_IMAGE_SIZE)}
              ttCmd={ttCmd}
              onUseUrl={() => {
                setImageSizeOpen(false);
                setShowUrlBox(true);
              }}
            />
          )}
        </div>

        <ToolbarBtn title="插入骰子 (Ctrl+Shift+D)" onClick={onInsertDice}>
          <Dices size={14} /> <span className="tb-label">骰子</span>
        </ToolbarBtn>

        <ToolbarBtn
          title="导入安价：粘贴文本，或直接选择「收集安价」的历史记录"
          onClick={() => setShowNGAImport(true)}
        >
          <Import size={14} /> <span className="tb-label">安价</span>
        </ToolbarBtn>

        <GroupDivider />

        {/* 表情（NGA 分类面板） */}
        <div className="relative" ref={smileyRef}>
          <ToolbarBtn
            title="插入表情（NGA 分类表情）"
            onClick={() => setSmileyOpen((v) => !v)}
            active={smileyOpen}
          >
            <Smile size={14} /> <span className="tb-label">表情</span>
          </ToolbarBtn>
          {smileyOpen && (
            <div className="tb-popover" style={{ position: 'absolute', top: 30, left: 0, zIndex: 4100 }}>
              <SmileyPicker
                onPick={handleSmileyPick}
                onClose={() => setSmileyOpen(false)}
              />
            </div>
          )}
        </div>

        {/* 引用（行级，#f2eddf） */}
        <ToolbarBtn
          title="引用 (Ctrl+Shift+Q)"
          onClick={() => {
            if (ttCmd) {
              ttCmd.toggleQuote();
              return;
            }
          }}
        >
          <Quote size={14} /> <span className="tb-label">引用</span>
        </ToolbarBtn>

        {/* 折叠 */}
        <div className="relative" ref={collapseRef}>
          <ToolbarBtn
            btnRef={collapseBtnRef}
            title="折叠 (Ctrl+Shift+C)"
            onClick={() => setCollapseOpen((v) => !v)}
            active={collapseOpen}
          >
            <ChevronDown size={14} /> <span className="tb-label">折叠</span>
          </ToolbarBtn>
          {collapseOpen && (
            <CollapsePopover
              title={collapseTitle}
              onTitleChange={setCollapseTitle}
              onConfirm={handleCollapseConfirm}
              onCancel={() => setCollapseOpen(false)}
            />
          )}
        </div>

        {/* 表格（行/列 popover，默认 3x3） */}
        <div className="relative" ref={tableRef}>
          <ToolbarBtn
            title="插入表格 / 编辑表格行列（表格内可右键）"
            onClick={() => setTableOpen((v) => !v)}
            active={tableOpen}
          >
            <Table size={14} /> <span className="tb-label">表格</span>
          </ToolbarBtn>
          {tableOpen && (
            <TablePopover
              rows={tableRows}
              cols={tableCols}
              onRowsChange={setTableRows}
              onColsChange={setTableCols}
              onConfirm={handleTableConfirm}
              onCancel={() => setTableOpen(false)}
              isInTable={isInTable}
              ttCmd={ttCmd}
            />
          )}
        </div>

        {/* 代码 */}
        <ToolbarBtn
          title="代码块 [code]…[/code]（再次点击还原为普通段落）"
          onClick={() => {
            if (ttCmd) {
              ttCmd.setCodeBlock();
              return;
            }
          }}
        >
          <Code size={14} /> <span className="tb-label">代码</span>
        </ToolbarBtn>

        {/* 链接 */}
        <div className="relative" ref={linkRef}>
          <ToolbarBtn
            title="插入链接 [url=链接]文字[/url]"
            onClick={() => setLinkOpen((v) => !v)}
            active={linkOpen}
          >
            <Link size={14} /> <span className="tb-label">链接</span>
          </ToolbarBtn>
          {linkOpen && (
            <LinkPopover
              url={linkUrl}
              label={linkLabel}
              onUrlChange={setLinkUrl}
              onLabelChange={setLinkLabel}
              onConfirm={handleLinkConfirm}
              onCancel={() => setLinkOpen(false)}
            />
          )}
        </div>

        <ToolbarBtn
          title="取消链接"
          onClick={() => {
            if (ttCmd) {
              ttCmd.unlink();
              return;
            }
          }}
        >
          <Unlink size={14} /> <span className="tb-label">取消链接</span>
        </ToolbarBtn>

        <GroupDivider />

        <div className="tb-row-tail" style={{ ...groupContainer, marginLeft: 'auto' }}>
          <ToolbarBtn
            title="撤销 (Ctrl+Z)"
            disabled={!canUndo}
            onClick={() => onUndo?.()}
          >
            <Undo2 size={14} /> <span className="tb-label">撤销</span>
          </ToolbarBtn>
          <ToolbarBtn
            title="重做 (Ctrl+Y)"
            disabled={!canRedo}
            onClick={() => onRedo?.()}
          >
            <Redo2 size={14} /> <span className="tb-label">重做</span>
          </ToolbarBtn>
        </div>

        {showUrlBox && (
          <div
            className="inline-flex items-center gap-[4px] ml-[8px]"
          >
            <input
              type="text"
              value={urlInput}
              placeholder="粘贴图片 URL..."
              onChange={(e) => setUrlInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleUrlConfirm();
              }}
              className="an-input !w-[240px] !py-[3px] !text-[11.5px]"
            />
            <ToolbarBtn onClick={handleUrlConfirm}>插入</ToolbarBtn>
            <ToolbarBtn onClick={() => setShowUrlBox(false)}>取消</ToolbarBtn>
          </div>
        )}

        {/* 移动端键盘弹出时的兜底折叠入口（桌面端由 CSS 隐藏） */}
        <ToolbarBtn
          title="折叠所有样式工具"
          onClick={toggleStyleRow}
          className="tb-mobile-hide tb-toolbar-collapse tb-collapse-desktop"
          style={{ marginLeft: 'auto', minWidth: 24, fontSize: 12 }}
        >
          ▾<span className="tb-label">样式</span>
        </ToolbarBtn>
      </div>
      )}

      {/* NGA 安价导入弹窗 */}
      <DiceNGAImportDialog
        open={showNGAImport}
        onClose={() => setShowNGAImport(false)}
        onConfirm={(options) => {
          setShowNGAImport(false);
          // 打开骰子配置弹窗（由父组件 EditorPage 渲染）
          // - store 中预填选项（DiceConfigDialog 会自动读 store 中的 draft）
          // - faces 自动 = options.length
          useDiceStore.getState().openDialog({
            initialKind: 'option',
            initialOptions: options,
          });
        }}
      />
    </div>
  );
}
