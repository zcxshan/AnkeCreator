// ============================================================
// 全作品搜索面板（嵌入右侧属性面板，与 SearchPanel 并存）
// ------------------------------------------------------------
// 功能：
// - 输入关键字 → 扫描所有作品的所有节
// - 在 section.title + section.content（HTML 剥离为纯文本）中查找
// - 大小写不敏感；结果按 作品 → 章 → 节 自然顺序排序
// - 上限 200 条，避免 UI 卡顿
// - 点击结果调用 onNavigate(storyId, sectionId) 跳转
// ============================================================

import { useEffect, useRef, useState } from 'react';
import { Icon } from '../common/Icon';
import { askConfirm } from '../common/confirmPrompt';
import * as db from '../../db';
import { useEditorStore } from '../../store/editorStore';
import { useStoryStore } from '../../store/storyStore';
import { useToastStore } from '../../store/toastStore';
import { replaceTextInHtml, replaceTextInString } from '../../utils/htmlTextReplace';
import type { Story, Chapter, Section } from '../../types';

interface Hit {
  storyId: string;
  storyTitle: string;
  chapterId: string;
  chapterTitle: string;
  sectionId: string;
  sectionTitle: string;
  /** 命中上下文（已剥离 HTML 标签，前后各 30 字符） */
  snippet: string;
  /** 命中字段：'title' = 节标题命中，'content' = 正文命中 */
  field: 'title' | 'content';
}

interface GlobalSearchPanelProps {
  onNavigate: (storyId: string, sectionId: string) => void;
  currentStoryId?: string | null;
}

const MAX_RESULTS = 200;
const SNIPPET_RADIUS = 30;

/** 剥离 HTML 标签，反转义常见实体，结果用于显示与查找 */
function htmlToPlainText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** 构建命中上下文片段 */
function buildSnippet(text: string, matchIndex: number, queryLen: number): string {
  const start = Math.max(0, matchIndex - SNIPPET_RADIUS);
  const end = Math.min(text.length, matchIndex + queryLen + SNIPPET_RADIUS);
  let snippet = text.slice(start, end);
  if (start > 0) snippet = '…' + snippet;
  if (end < text.length) snippet = snippet + '…';
  return snippet;
}

type SearchScope = 'current' | 'all';

export function GlobalSearchPanel({ onNavigate, currentStoryId }: GlobalSearchPanelProps) {
  const [query, setQuery] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [scope, setScope] = useState<SearchScope>(currentStoryId ? 'current' : 'all');
  const [hits, setHits] = useState<Hit[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [replacing, setReplacing] = useState(false);
  // 用于中断过期搜索请求（用户连续按 Enter 时只采纳最新一次结果）
  const requestIdRef = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // 自动 focus
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // 切换作品时默认回到「当前作品」范围，并清空旧结果
  useEffect(() => {
    setScope(currentStoryId ? 'current' : 'all');
    setHits([]);
    setSearched(false);
  }, [currentStoryId]);

  const doSearch = async (scopeOverride?: SearchScope) => {
    const q = query.trim();
    if (!q) {
      setHits([]);
      setSearched(false);
      return;
    }
    const activeScope = scopeOverride ?? scope;
    const lowerQuery = q.toLowerCase();
    const queryLen = q.length;
    const myRequestId = ++requestIdRef.current;
    setLoading(true);
    setSearched(true);
    try {
      const allStories: Story[] = await db.listStories();
      const stories: Story[] =
        activeScope === 'current' && currentStoryId
          ? allStories.filter((s) => s.id === currentStoryId)
          : allStories;
      const results: Hit[] = [];

      // 串行扫描每个 story，避免一次性发起过多并发查询压垮 sqlite
      for (const story of stories) {
        if (myRequestId !== requestIdRef.current) return; // 已被新请求取代
        const chapters: Chapter[] = await db.listChapters(story.id);
        for (const chapter of chapters) {
          if (myRequestId !== requestIdRef.current) return;
          const sections: Section[] = await db.listSections(chapter.id);
          for (const section of sections) {
            // 命中节标题
            const titleLower = (section.title || '').toLowerCase();
            const titleIdx = titleLower.indexOf(lowerQuery);
            if (titleIdx >= 0) {
              results.push({
                storyId: story.id,
                storyTitle: story.title,
                chapterId: chapter.id,
                chapterTitle: chapter.title,
                sectionId: section.id,
                sectionTitle: section.title,
                snippet: buildSnippet(section.title || '', titleIdx, queryLen),
                field: 'title',
              });
              if (results.length >= MAX_RESULTS) break;
              continue; // 同一节不重复加 content 命中
            }
            // 命中正文
            const contentHtml = section.content || '';
            if (!contentHtml) continue;
            const plain = htmlToPlainText(contentHtml);
            const contentLower = plain.toLowerCase();
            const contentIdx = contentLower.indexOf(lowerQuery);
            if (contentIdx >= 0) {
              results.push({
                storyId: story.id,
                storyTitle: story.title,
                chapterId: chapter.id,
                chapterTitle: chapter.title,
                sectionId: section.id,
                sectionTitle: section.title,
                snippet: buildSnippet(plain, contentIdx, queryLen),
                field: 'content',
              });
              if (results.length >= MAX_RESULTS) break;
            }
          }
          if (results.length >= MAX_RESULTS) break;
        }
        if (results.length >= MAX_RESULTS) break;
      }

      if (myRequestId !== requestIdRef.current) return;
      setHits(results);
    } catch (e) {
      if (myRequestId !== requestIdRef.current) return;
      console.error('[GlobalSearchPanel] search failed:', e);
      setHits([]);
    } finally {
      if (myRequestId === requestIdRef.current) {
        setLoading(false);
      }
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void doSearch();
    }
  };

  const switchScope = (next: SearchScope) => {
    if (next === scope) return;
    if (next === 'current' && !currentStoryId) return;
    setScope(next);
    setHits([]);
    setSearched(false);
    if (query.trim()) void doSearch(next);
  };

  const handleReplaceClick = async () => {
    const q = query.trim();
    if (!q || !currentStoryId || replacing) return;
    const rep = replaceText;
    const confirmed = await askConfirm({
      title: '全书替换确认',
      message:
        `将在当前作品中把所有「${q}」替换为「${rep || '（空）'}」，范围包括节标题与正文。\n\n` +
        '此操作会直接修改多个节，替换前建议先在设置中创建快照。确定继续？',
      confirmText: '全部替换',
      danger: true,
    });
    if (!confirmed) return;
    setReplacing(true);
    try {
      // 先把当前节未落盘的编辑写入，避免替换完成后被防抖保存覆盖
      const flushed = await useEditorStore.getState().flushSectionContent();
      if (!flushed) {
        useToastStore.getState().showToast('当前节保存失败，已取消替换', 'error');
        return;
      }
      const chapters: Chapter[] = await db.listChapters(currentStoryId);
      let total = 0;
      let changedSections = 0;
      const contentChangedIds = new Set<string>();
      for (const chapter of chapters) {
        const sections: Section[] = await db.listSections(chapter.id);
        for (const section of sections) {
          const patch: Partial<Pick<Section, 'title' | 'content'>> = {};
          let changed = false;
          if (section.title) {
            const titleRes = replaceTextInString(section.title, q, rep);
            if (titleRes.count > 0) {
              patch.title = titleRes.text;
              total += titleRes.count;
              changed = true;
            }
          }
          if (section.content) {
            const contentRes = replaceTextInHtml(section.content, q, rep);
            if (contentRes.count > 0) {
              patch.content = contentRes.html;
              total += contentRes.count;
              changed = true;
              contentChangedIds.add(section.id);
            }
          }
          if (changed) {
            await db.updateSection(section.id, patch);
            changedSections++;
          }
        }
      }
      if (total === 0) {
        useToastStore.getState().showToast('未找到可替换的内容', 'info');
        return;
      }
      // 当前打开节的正文被替换时，从数据库重新载入，避免编辑器继续显示旧内容
      const activeSectionId = useEditorStore.getState().sectionId;
      if (activeSectionId && contentChangedIds.has(activeSectionId)) {
        await useEditorStore.getState().loadSection(activeSectionId);
      }
      await useStoryStore.getState().refreshSections();
      useToastStore
        .getState()
        .showToast(`已替换 ${total} 处（涉及 ${changedSections} 节）`, 'success');
      setSearched(false);
      void doSearch();
    } catch (e) {
      console.error('[GlobalSearchPanel] replace failed:', e);
      useToastStore.getState().showToast(`替换失败：${(e as Error).message}`, 'error');
    } finally {
      setReplacing(false);
    }
  };

  const handleClickHit = async (hit: Hit) => {
    // onNavigate 现在是 async（跨作品时 await setActiveStory），用 try/catch 防止错误冒泡
    try {
      await onNavigate(hit.storyId, hit.sectionId);
    } catch (e) {
      console.error('[GlobalSearchPanel] navigate failed:', e);
    }
  };

  // 状态文本
  const statusText = (() => {
    if (loading) return '搜索中…';
    if (!searched) {
      return scope === 'current' && currentStoryId
        ? '输入关键字后按 Enter 搜索当前作品'
        : '输入关键字后按 Enter 搜索所有作品';
    }
    if (hits.length === 0) return `未找到包含「${query}」的节`;
    if (hits.length >= MAX_RESULTS) return `找到 ${hits.length}+ 条（已截断到 ${MAX_RESULTS}）`;
    return `找到 ${hits.length} 条结果`;
  })();

  const canReplace = scope === 'current' && !!currentStoryId;

  return (
    <div className="p-[12px] flex flex-col gap-[8px]">
      {/* 搜索范围：当前作品 / 全部作品 */}
      <div className="flex gap-[4px]">
        {([
          { key: 'current' as const, label: '当前作品', disabled: !currentStoryId },
          { key: 'all' as const, label: '全部作品', disabled: false },
        ]).map((item) => {
          const active = scope === item.key;
          return (
            <button
              key={item.key}
              type="button"
              disabled={item.disabled}
              onClick={() => switchScope(item.key)}
              style={{
                flex: 1,
                padding: '6px 6px',
                fontSize: 12,
                borderRadius: 'var(--an-radius-sm)',
                border: `2px solid ${active ? 'var(--an-ink)' : 'var(--an-ink-faint)'}`,
                background: active ? 'var(--an-pink)' : 'var(--an-card)',
                color: active ? 'var(--text-on-accent)' : 'var(--text-primary)',
                fontWeight: active ? 700 : 500,
                cursor: item.disabled ? 'not-allowed' : 'pointer',
                opacity: item.disabled ? 0.45 : 1,
              }}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      <div className="text-[12px] text-[var(--text-muted)] mb-[2px] flex items-center gap-[4px]">
        <Icon name="globe" size={12} />
        {scope === 'current' && currentStoryId
          ? '当前作品搜索 · 扫描当前作品的所有节'
          : '全作品搜索 · 扫描所有作品的所有节'}
      </div>

      {/* 搜索框 */}
      <div className="flex gap-[4px] items-center">
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSearched(false);
          }}
          onKeyDown={handleKeyDown}
          placeholder={
            scope === 'current' && currentStoryId
              ? '关键字（搜索当前作品正文与标题）…'
              : '关键字（搜索所有作品正文与标题）…'
          }
          style={{
            flex: 1,
            padding: '5px 8px',
            border: '2px solid var(--an-ink)',
            borderRadius: 'var(--an-radius-sm)',
            background: 'var(--an-card)',
            color: 'var(--text-primary)',
            fontSize: 13,
            outline: 'none',
          }}
        />
        <button
          type="button"
          onClick={() => void doSearch()}
          disabled={!query.trim() || loading}
          style={{
            padding: '6px 10px',
            background: 'var(--an-pink)',
            border: '2px solid var(--an-ink)',
            borderRadius: 'var(--an-radius-sm)',
            color: 'var(--text-on-accent)',
            cursor: !query.trim() || loading ? 'not-allowed' : 'pointer',
            fontSize: 12,
            opacity: !query.trim() || loading ? 0.5 : 1,
          }}
          title="搜索"
        >
          搜索
        </button>
      </div>

      {/* 替换（仅当前作品范围；参考 FlowWrite 全书搜索替换） */}
      {canReplace && (
        <>
          <div className="flex gap-[4px] items-center">
            <input
              type="text"
              value={replaceText}
              onChange={(e) => setReplaceText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleReplaceClick();
                }
              }}
              placeholder="替换为（可留空）…"
              style={{
                flex: 1,
                minWidth: 0,
                padding: '5px 8px',
                border: '2px solid var(--an-ink)',
                borderRadius: 'var(--an-radius-sm)',
                background: 'var(--an-card)',
                color: 'var(--text-primary)',
                fontSize: 13,
                outline: 'none',
              }}
            />
            <button
              type="button"
              onClick={() => void handleReplaceClick()}
              disabled={!query.trim() || replacing}
              style={{
                padding: '6px 10px',
                background: 'var(--an-mint)',
                border: '2px solid var(--an-ink)',
                borderRadius: 'var(--an-radius-sm)',
                color: 'var(--an-ink)',
                cursor: !query.trim() || replacing ? 'not-allowed' : 'pointer',
                fontSize: 12,
                opacity: !query.trim() || replacing ? 0.5 : 1,
                whiteSpace: 'nowrap',
              }}
              title="把当前作品中所有匹配的文字替换为上方内容"
            >
              {replacing ? '替换中…' : '全部替换'}
            </button>
          </div>
          <div className="text-[11px] text-[var(--text-muted)] leading-snug">
            替换范围：当前作品的节标题与正文；替换前建议先创建快照。
          </div>
        </>
      )}

      {/* 状态文本 */}
      <div className="text-[12px] text-[var(--text-muted)] min-h-[14px]">
        {statusText}
      </div>

      {/* 结果列表 */}
      {hits.length > 0 && (
        <div
          className="flex flex-col gap-[4px] max-h-[360px] overflow-y-auto pr-[4px]"
        >
          {hits.map((hit, i) => {
            const isCurrent = hit.storyId === currentStoryId;
            return (
              <button
                key={`${hit.sectionId}-${i}`}
                type="button"
                onClick={() => handleClickHit(hit)}
                style={{
                  textAlign: 'left',
                  padding: '6px 8px',
                  background: isCurrent ? 'var(--an-paper)' : 'transparent',
                  border: '2px solid var(--an-ink)',
                  borderRadius: 'var(--an-radius-sm)',
                  cursor: 'pointer',
                  color: 'var(--text-primary)',
                  transition: 'background 0.1s',
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = 'var(--bg-hover)';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = isCurrent ? 'var(--bg-hover)' : 'transparent';
                }}
              >
                <div
                  className="text-[12px] text-[var(--text-secondary)] mb-[2px] flex items-center gap-[4px] flex-wrap"
                >
                  <span>{hit.storyTitle}</span>
                  <span className="text-[var(--text-muted)]">›</span>
                  <span>{hit.chapterTitle}</span>
                  <span className="text-[var(--text-muted)]">›</span>
                  <span className="font-medium">{hit.sectionTitle}</span>
                  {isCurrent && (
                    <span
                      className="text-[12px] py-[0px] px-[4px] bg-[var(--accent)] text-[var(--text-on-accent)] rounded-[var(--radius-tight)]"
                    >
                      当前
                    </span>
                  )}
                  {hit.field === 'title' && (
                    <span
                      className="text-[12px] py-[0px] px-[4px] bg-[var(--bg-hover)] text-[var(--text-secondary)] rounded-[var(--radius-tight)]"
                    >
                      标题命中
                    </span>
                  )}
                </div>
                {hit.field === 'content' && (
                  <div
                    style={{
                      fontSize: 12,
                      color: 'var(--text-primary)',
                      lineHeight: 1.4,
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                    }}
                  >
                    {hit.snippet}
                  </div>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
