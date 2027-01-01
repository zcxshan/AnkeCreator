// ============================================================
// 搜索面板（嵌入右侧属性面板）
// ------------------------------------------------------------
// 参考 VSCode 搜索面板，根据 editorMode 搜索对应视图内容：
// - bbcode 模式：基于 textarea value.indexOf + setSelectionRange
// - visual 模式：基于 window.find + execCommand insertText
// 支持查找、替换、上一个/下一个、全部替换、匹配数显示
// ============================================================

import React, { useEffect, useRef, useState } from 'react';
import { Icon } from '../common/Icon';
import { askConfirm } from '../common/confirmPrompt';
import { isCapacitor } from '../../utils/platform';
import { getActiveAnkeEditor } from '../../editor/tiptap/activeEditor';
import {
  clearVisualSearch,
  findVisualMatches,
  replaceAllVisualMatches,
  replaceVisualMatch,
  selectVisualMatch,
  setVisualSearch,
} from '../../editor/tiptap/visualSearch';

interface Props {
  editorMode: 'visual' | 'bbcode';
  bbcodeTextareaRef: React.RefObject<HTMLTextAreaElement | null>;
  visualEditorRef: React.RefObject<HTMLDivElement | null>;
  bbcodeValue: string;
  onBBCodeChange: (v: string) => void;
  /** 来自跨节搜索（GlobalSearchPanel）跳转的初始 query；非空时自动 doFind 第一个匹配 */
  initialQuery?: string;
  /** initialQuery 被消费后的回调（父组件借此清空 pendingSearchQuery） */
  onInitialQueryConsumed?: () => void;
}

export function SearchPanel({
  editorMode,
  bbcodeTextareaRef,
  visualEditorRef,
  bbcodeValue,
  onBBCodeChange,
  initialQuery = '',
  onInitialQueryConsumed,
}: Props) {
  const [query, setQuery] = useState(initialQuery);
  const [replaceValue, setReplaceValue] = useState('');
  const [showReplace, setShowReplace] = useState(false);
  const [matches, setMatches] = useState<number[]>([]);
  const [matchIndex, setMatchIndex] = useState(-1);
  const [visualFound, setVisualFound] = useState<boolean | null>(null);
  const [visualCount, setVisualCount] = useState(0);
  const [visualMatchIndex, setVisualMatchIndex] = useState(-1);
  const [replaceCount, setReplaceCount] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // 跨节搜索跳转的 initialQuery 只能消费一次（避免重复触发自动 doFind）
  const consumedInitialQueryRef = useRef<string>('');

  // 跨节搜索跳转时，initialQuery 变化 → 同步到 query 并等待编辑器就绪后自动 doFind
  // 由于 setActiveSection + useSectionEditor + loadSection 都是异步的，
  // 简单的 setTimeout(0) 触发 doFind 时 RichTextEditor 可能还没 mount / sectionContent 还在加载
  // 用重试机制（最多 20 次 × 100ms = 2 秒）等到编辑器就绪再 doFind
  useEffect(() => {
    if (initialQuery && consumedInitialQueryRef.current !== initialQuery) {
      consumedInitialQueryRef.current = initialQuery;
      setQuery(initialQuery);
      setReplaceCount(null);
      // 重试机制：等到 visualEditorRef.current 非空且 innerHTML 加载完成才 doFind
      const MAX_ATTEMPTS = 20;
      const RETRY_DELAY = 100;
      let attempts = 0;
      let cancelled = false;
      const tryDoFind = () => {
        if (cancelled) return;
        const el = visualEditorRef.current;
        // 编辑器已挂载且内容已加载（非空 + 不是占位 <br>）
        if (el && el.innerHTML && el.innerHTML !== '<br>') {
          inputRef.current?.focus();
          doFind(false);
          onInitialQueryConsumed?.();
          return;
        }
        attempts++;
        if (attempts < MAX_ATTEMPTS) {
          setTimeout(tryDoFind, RETRY_DELAY);
        } else {
          // 超时：放弃自动搜索，让用户手动按 Enter
          onInitialQueryConsumed?.();
        }
      };
      // 立即尝试一次（快速路径：编辑器已就绪）
      setTimeout(tryDoFind, 0);
      return () => {
        // 组件卸载或 effect 重新执行时取消重试，防止错误调用
        cancelled = true;
      };
    } else if (!initialQuery) {
      // 清空时重置（允许后续再次消费）
      consumedInitialQueryRef.current = '';
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQuery]);

  // 切换 editorMode 时重置；离开可视化模式时清掉搜索高亮
  useEffect(() => {
    setMatches([]);
    setMatchIndex(-1);
    setVisualFound(null);
    setVisualCount(0);
    setVisualMatchIndex(-1);
    setReplaceCount(null);
    const editor = getActiveAnkeEditor();
    if (editor) clearVisualSearch(editor);
  }, [editorMode]);

  // 自动 focus 输入框（仅非移动端）
  // 移动端打开面板即聚焦会立刻弹出软键盘：面板被键盘避让逻辑收起，
  // 用户还没开始输入就“面板自动关闭”了，体验很差。
  useEffect(() => {
    if (isCapacitor || (typeof window !== 'undefined' && window.innerWidth < 768)) return;
    inputRef.current?.focus();
  }, []);

  // Ctrl+F 打开搜索：右侧面板展开搜索区块后，聚焦并选中查找输入框
  useEffect(() => {
    const focusInput = () => {
      let attempts = 0;
      const tryFocus = () => {
        const input = inputRef.current;
        if (input) {
          input.focus();
          input.select();
          return;
        }
        attempts += 1;
        if (attempts < 8) setTimeout(tryFocus, 30);
      };
      tryFocus();
    };
    window.addEventListener('anke-open-search', focusInput);
    return () => window.removeEventListener('anke-open-search', focusInput);
  }, []);

  // BBCode 模式：query 或 value 变化时重算匹配
  useEffect(() => {
    if (editorMode !== 'bbcode') return;
    const q = query;
    if (!q) {
      setMatches([]);
      setMatchIndex(-1);
      return;
    }
    const positions: number[] = [];
    const value = bbcodeValue;
    let idx = value.indexOf(q);
    while (idx >= 0) {
      positions.push(idx);
      idx = value.indexOf(q, idx + q.length);
    }
    setMatches(positions);
    setMatchIndex((prev) => {
      if (positions.length === 0) return -1;
      return Math.min(prev < 0 ? 0 : prev, positions.length - 1);
    });
  }, [query, bbcodeValue, editorMode]);

  // 可视化模式：query 变化时实时高亮全部匹配（不依赖 DOM 选区，搜索框保持焦点也可见）
  useEffect(() => {
    if (editorMode !== 'visual') return;
    const q = query.trim();
    const editor = getActiveAnkeEditor();
    setReplaceCount(null);
    if (!q) {
      if (editor) clearVisualSearch(editor);
      setVisualFound(null);
      setVisualCount(0);
      setVisualMatchIndex(-1);
      return;
    }
    if (!editor) {
      setVisualFound(null);
      setVisualCount(0);
      setVisualMatchIndex(-1);
      return;
    }
    const allMatches = findVisualMatches(editor, q);
    setVisualFound(allMatches.length > 0);
    setVisualCount(allMatches.length);
    setVisualMatchIndex(-1);
    setVisualSearch(editor, q, -1);
  }, [query, editorMode]);

  // 面板卸载时清理搜索高亮
  useEffect(() => {
    return () => {
      const editor = getActiveAnkeEditor();
      if (editor) clearVisualSearch(editor);
    };
  }, []);

  // --- BBCode 模式查找 ---
  const highlightBBCodeMatch = (idx: number) => {
    if (matches.length === 0) return;
    const pos = matches[idx];
    const ta = bbcodeTextareaRef.current;
    if (!ta) return;
    ta.focus();
    ta.setSelectionRange(pos, pos + query.length);
    // VSCode 风格：把目标行滚到视口中央（textarea 不支持 scrollIntoView，手动算 scrollTop）
    try {
      const textBefore = ta.value.substring(0, pos);
      const lineNum = textBefore.split('\n').length - 1;
      const computed = window.getComputedStyle(ta);
      const lineHeight = parseFloat(computed.lineHeight) || 20;
      const targetLineTop = lineNum * lineHeight;
      // 中央对齐：scrollTop = 目标行 - 视口一半 + 半行
      const targetScrollTop = Math.max(
        0,
        targetLineTop - ta.clientHeight / 2 + lineHeight / 2,
      );
      // 兜底：考虑 scrollHeight 上限（避免目标超出滚动范围）
      const maxScrollTop = Math.max(0, ta.scrollHeight - ta.clientHeight);
      ta.scrollTop = Math.min(targetScrollTop, maxScrollTop);
    } catch {
      // 静默失败
    }
  };

  const doFindBBCode = (next: boolean) => {
    if (matches.length === 0) return;
    const newIdx = next
      ? (matchIndex + 1) % matches.length
      : (matchIndex - 1 + matches.length) % matches.length;
    setMatchIndex(newIdx);
    setReplaceCount(null);
    highlightBBCodeMatch(newIdx);
  };

  // --- 可视化模式查找/替换（基于 ProseMirror 文档模型与事务）---
  // 支持跨行内标记匹配（如 <b>苹</b>果 中查找「苹果」），替换继承起点格式且可撤销。
  const getVisualEditor = () => getActiveAnkeEditor();

  const doFindVisual = (direction: 'next' | 'prev' | number) => {
    const q = query.trim();
    if (!q) return;
    const editor = getVisualEditor();
    if (!editor) {
      setVisualFound(false);
      setVisualCount(0);
      setVisualMatchIndex(-1);
      return;
    }
    const allMatches = findVisualMatches(editor, q);
    if (allMatches.length === 0) {
      setVisualFound(false);
      setVisualCount(0);
      setVisualMatchIndex(-1);
      setReplaceCount(null);
      return;
    }
    let targetIdx: number;
    if (typeof direction === 'number') {
      targetIdx = Math.max(0, Math.min(direction - 1, allMatches.length - 1));
    } else if (visualMatchIndex < 0) {
      targetIdx = 0;
    } else if (direction === 'next') {
      targetIdx = (visualMatchIndex + 1) % allMatches.length;
    } else {
      targetIdx = (visualMatchIndex - 1 + allMatches.length) % allMatches.length;
    }
    selectVisualMatch(editor, allMatches, targetIdx);
    setVisualSearch(editor, q, targetIdx);
    setVisualFound(true);
    setVisualCount(allMatches.length);
    setVisualMatchIndex(targetIdx);
    setReplaceCount(null);
  };

  // --- 统一查找入口 ---
  const doFind = (next: boolean) => {
    if (editorMode === 'bbcode') {
      doFindBBCode(next);
    } else {
      // next=false → 向下查找（Enter 默认），next=true → 向上查找
      doFindVisual(next ? 'prev' : 'next');
    }
  };

  // --- BBCode 模式替换 ---
  const doReplaceBBCode = () => {
    if (matches.length === 0 || matchIndex < 0 || !query) return;
    const pos = matches[matchIndex];
    const newValue =
      bbcodeValue.slice(0, pos) +
      replaceValue +
      bbcodeValue.slice(pos + query.length);
    onBBCodeChange(newValue);
    setReplaceCount(null);
    // value 变化后 useEffect 重算 matches，matchIndex 保持指向下一个
  };

  const doReplaceAllBBCode = () => {
    if (!query || matches.length === 0) return;
    const count = matches.length;
    const newValue = bbcodeValue.split(query).join(replaceValue);
    onBBCodeChange(newValue);
    setReplaceCount(count);
    setMatches([]);
    setMatchIndex(-1);
  };

  // --- 可视化模式替换 ---
  const doReplaceVisual = () => {
    const q = query.trim();
    if (!q) return;
    const editor = getVisualEditor();
    if (!editor) return;
    const before = findVisualMatches(editor, q);
    if (before.length === 0) {
      setVisualFound(false);
      setVisualCount(0);
      setVisualMatchIndex(-1);
      return;
    }
    const idx = visualMatchIndex >= 0 && visualMatchIndex < before.length ? visualMatchIndex : 0;
    replaceVisualMatch(editor, q, replaceValue, idx);
    const after = findVisualMatches(editor, q);
    if (after.length === 0) {
      setVisualSearch(editor, q, -1);
      setVisualFound(false);
      setVisualCount(0);
      setVisualMatchIndex(-1);
    } else {
      const next = idx < after.length ? idx : 0;
      selectVisualMatch(editor, after, next);
      setVisualSearch(editor, q, next);
      setVisualFound(true);
      setVisualCount(after.length);
      setVisualMatchIndex(next);
    }
    setReplaceCount(null);
  };

  const doReplaceAllVisual = () => {
    const q = query.trim();
    if (!q) return;
    const editor = getVisualEditor();
    if (!editor) return;
    const count = replaceAllVisualMatches(editor, q, replaceValue);
    setVisualSearch(editor, q, -1);
    setReplaceCount(count);
    setVisualCount(0);
    setVisualFound(false);
    setVisualMatchIndex(-1);
  };

  // --- 统一替换入口 ---
  const doReplace = () => {
    if (editorMode === 'bbcode') {
      doReplaceBBCode();
    } else {
      doReplaceVisual();
    }
  };

  const doReplaceAll = () => {
    if (editorMode === 'bbcode') {
      doReplaceAllBBCode();
    } else {
      doReplaceAllVisual();
    }
  };

  // --- 状态文本 ---
  const statusText = (() => {
    if (editorMode === 'bbcode') {
      if (replaceCount !== null) return `已替换 ${replaceCount} 处`;
      if (matches.length === 0) {
        return query.trim() ? '未找到匹配' : '输入关键词后按 Enter 查找';
      }
      return `已找到 ${matches.length} 处，当前 ${matchIndex + 1}/${matches.length}`;
    }
    // visual
    if (replaceCount !== null) return `已替换 ${replaceCount} 处`;
    if (visualFound === null) return '输入关键词后按 Enter 查找';
    if (!visualFound) return '未找到匹配';
    if (visualCount === 0) return '已找到匹配';
    if (visualMatchIndex < 0) return `已找到 ${visualCount} 处，按 Enter 跳转`;
    return `已找到 ${visualCount} 处，当前 ${visualMatchIndex + 1}/${visualCount}`;
  })();

  const btnDisabled = !query.trim();
  const replaceBtnDisabled =
    editorMode === 'bbcode'
      ? !query.trim() || matches.length === 0
      : !query.trim();

  return (
    <div className="flex flex-col gap-[6px] min-w-0 w-full">
      {/* 模式提示 */}
      <div className="text-[12px] text-[var(--text-muted)] mb-[2px] flex items-center gap-[4px]">
        <Icon name={editorMode === 'bbcode' ? 'scroll' : 'pen'} size={12} />
        {editorMode === 'bbcode' ? 'BBCode 视图' : '可视化视图'} · 按 Ctrl+F 快速打开
      </div>

      {/* 查找行 */}
      <div className="flex gap-[3px] items-center min-w-0 w-full">
        <button
          type="button"
          onClick={() => setShowReplace((s) => !s)}
          title={showReplace ? '隐藏替换' : '展开替换'}
          aria-label={showReplace ? '隐藏替换' : '展开替换'}
          className="rounded-md hover:bg-[var(--bg-hover)] active:scale-90"
          style={{
            background: 'transparent',
            border: 'none',
            color: 'var(--text-secondary)',
            cursor: 'pointer',
            fontSize: 13,
            padding: 0,
            width: 28,
            height: 28,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            lineHeight: 1,
            transform: showReplace ? 'rotate(90deg)' : 'none',
            transition: 'transform 0.15s, background 0.15s',
          }}
        >
          ▸
        </button>
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setReplaceCount(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              doFind(false);
            }
          }}
          placeholder="查找…"
          style={{
            flex: '1 1 0%',
            minWidth: 0,
            width: 0,
            padding: '4px 6px',
            border: '1.5px solid var(--an-ink)',
            borderRadius: 'var(--an-radius-sm)',
            background: 'var(--an-card)',
            color: 'var(--text-primary)',
            fontSize: 12.5,
            outline: 'none',
          }}
        />
        <button
          type="button"
          onClick={() => doFind(true)}
          disabled={btnDisabled}
          className="active:scale-90"
          style={{
            padding: 0,
            width: 28,
            height: 28,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            background: 'var(--an-paper)',
            border: '1.5px solid var(--an-ink)',
            borderRadius: 'var(--an-radius-sm)',
            color: 'var(--text-primary)',
            cursor: btnDisabled ? 'not-allowed' : 'pointer',
            fontSize: 12,
            lineHeight: 1,
            opacity: btnDisabled ? 0.5 : 1,
          }}
          title="上一个"
        >
          ↑
        </button>
        {(() => {
          const total = editorMode === 'bbcode' ? matches.length : visualCount;
          const current =
            editorMode === 'bbcode'
              ? matchIndex < 0
                ? 0
                : matchIndex + 1
              : visualMatchIndex < 0
                ? 0
                : visualMatchIndex + 1;
          const numInputDisabled = btnDisabled || total === 0;
          return (
            <input
              type="number"
              min={1}
              max={total}
              value={total === 0 ? '' : current}
              disabled={numInputDisabled}
              onChange={(e) => {
                const v = parseInt(e.target.value, 10);
                if (Number.isNaN(v)) return;
                if (editorMode === 'bbcode') {
                  if (matches.length === 0) return;
                  const newIdx = Math.max(0, Math.min(v - 1, matches.length - 1));
                  setMatchIndex(newIdx);
                  highlightBBCodeMatch(newIdx);
                  setReplaceCount(null);
                } else {
                  if (visualCount === 0) return;
                  doFindVisual(v);
                }
              }}
              placeholder="N"
              style={{
                width: 36,
                flexShrink: 0,
                padding: '5px 2px',
                background: 'var(--an-card)',
                border: '1.5px solid var(--an-ink)',
                borderRadius: 'var(--an-radius-sm)',
                color: 'var(--text-primary)',
                fontSize: 11,
                textAlign: 'center',
                outline: 'none',
                opacity: numInputDisabled ? 0.5 : 1,
              }}
              title="直接跳到第几个匹配"
            />
          );
        })()}
        <button
          type="button"
          onClick={() => doFind(false)}
          disabled={btnDisabled}
          className="active:scale-90"
          style={{
            padding: 0,
            width: 28,
            height: 28,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            background: 'var(--an-pink)',
            border: '1.5px solid var(--an-ink)',
            borderRadius: 'var(--an-radius-sm)',
            color: 'var(--text-on-accent)',
            cursor: btnDisabled ? 'not-allowed' : 'pointer',
            fontSize: 12,
            lineHeight: 1,
            opacity: btnDisabled ? 0.5 : 1,
          }}
          title="下一个"
        >
          ↓
        </button>
      </div>

      {/* 替换行（可折叠） */}
      {showReplace && (
        <div className="flex gap-[3px] items-center pl-[31px] min-w-0 w-full">
          <input
            type="text"
            value={replaceValue}
            onChange={(e) => {
              setReplaceValue(e.target.value);
              setReplaceCount(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                doReplace();
              }
            }}
            placeholder="替换为…"
            style={{
              flex: '1 1 0%',
              minWidth: 0,
              width: 0,
              padding: '5px 6px',
              border: '1.5px solid var(--an-ink)',
              borderRadius: 'var(--an-radius-sm)',
              background: 'var(--an-card)',
              color: 'var(--text-primary)',
              fontSize: 12.5,
              outline: 'none',
            }}
          />
          <button
            type="button"
            onClick={doReplace}
            disabled={replaceBtnDisabled}
            className="active:scale-95"
            style={{
              padding: '0 8px',
              height: 28,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
              background: 'var(--an-paper)',
              border: '1.5px solid var(--an-ink)',
              borderRadius: 'var(--an-radius-sm)',
              color: 'var(--text-primary)',
              cursor: replaceBtnDisabled ? 'not-allowed' : 'pointer',
              fontSize: 11.5,
              lineHeight: 1.2,
              whiteSpace: 'nowrap',
              opacity: replaceBtnDisabled ? 0.5 : 1,
            }}
            title="替换当前匹配"
          >
            替换
          </button>
          <button
            type="button"
            onClick={async () => {
              if (replaceBtnDisabled) return;
              const q = query.trim();
              if (!q) return;
              // #5：全部替换需二次确认
              const editor = getVisualEditor();
              const count = editor ? findVisualMatches(editor, q).length : 0;
              if (count === 0) return;
              const ok = await askConfirm({
                title: '全部替换',
                message: `将把当前节内所有 ${count} 处「${q}」替换为「${replaceValue}」\n此操作可在历史记录中撤销（Ctrl+Z）。`,
                confirmText: '全部替换',
              });
              if (!ok) return;
              doReplaceAll();
            }}
            disabled={replaceBtnDisabled}
            className="active:scale-95"
            style={{
              padding: '0 8px',
              height: 28,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
              background: 'var(--an-paper)',
              border: '1.5px solid var(--an-ink)',
              borderRadius: 'var(--an-radius-sm)',
              color: 'var(--text-primary)',
              cursor: replaceBtnDisabled ? 'not-allowed' : 'pointer',
              fontSize: 11.5,
              lineHeight: 1.2,
              whiteSpace: 'nowrap',
              opacity: replaceBtnDisabled ? 0.5 : 1,
            }}
            title="全部替换"
          >
            全部
          </button>
        </div>
      )}

      {/* 状态文本 */}
      <div className="text-[12px] text-[var(--text-muted)] min-h-[14px]">
        {statusText}
      </div>
    </div>
  );
}
