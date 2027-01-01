import { useState, useMemo, useEffect, useCallback, useRef, memo } from 'react';
import { useStoryStore } from '../../store/storyStore';
import { useMetaStore } from '../../store/metaStore';
import { useToastStore } from '../../store/toastStore';
import { openImageLightbox } from '../../store/lightboxStore';
import { Icon, type IconName } from '../common/Icon';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { InputDialog } from '../common/InputDialog';
import { ImageLibraryPicker, type PickedLibraryImage } from '../common/ImageLibraryPicker';
import { NGA_DEFAULT_IMAGE_SIZE } from '../../types';
import type { RichTextEditorCommands } from '../../editor/tiptap/TiptapEditorPane';
import { RelationshipPanel } from './RelationshipPanel';
import { ImportCharacterTemplateButton } from '../character/CharacterEditor';
import { Modal as TemplateModal, parseBatchEntries } from '../templates/shared';
import {
  CharacterAttributesPanel,
  RelationGraphPanel,
} from '../character/CharacterOverviewPanels';
import { VariantGroupHeader } from '../character/VariantCategoryInput';
import { VariantCategoryDialog } from '../character/VariantCategoryDialog';
import { AttributeCopyDialog } from '../character/AttributeCopyDialog';
import { useMarqueeSelection, MarqueeOverlay } from '../common/useMarqueeSelection';
import {
  collectVariantCategories,
  findSiblingVariantIndex,
  groupVariantsByCategory,
} from '../../utils/variantGroups';

// ========== 紧凑型人物角色面板 ==========

export function CompactCharacterPanel({
  richTextEditorCommandsRef,
  onShowToast,
}: {
  richTextEditorCommandsRef: React.MutableRefObject<RichTextEditorCommands | null>;
  onShowToast?: (msg: string) => void;
}) {
  const activeStoryId = useStoryStore((s) => s.activeStoryId);
  const [panelTab, setPanelTab] = useState<
    'by-character' | 'by-variant' | 'attributes' | 'relation'
  >('by-character');
  // 按名称搜索人物 / 差分（大小写不敏感）
  const [keyword, setKeyword] = useState('');

  return (
    <div className="flex flex-col h-full bg-[var(--bg-card)]">
      {/* === 主导航 Tab：按人物 / 按差分 / 属性 / 关系 === */}
      <div
        className="shrink-0 flex border-b border-[var(--border-color)] bg-[var(--bg-toolbar)]"
      >
        {[
          { key: 'by-character', label: '人物', icon: 'users' as IconName, tip: '按人物管理角色' },
          { key: 'by-variant', label: '差分', icon: 'layoutGrid' as IconName, tip: '按差分查看立绘' },
          { key: 'attributes', label: '属性', icon: 'chartBar' as IconName, tip: '查看单个角色的属性雷达图' },
          { key: 'relation', label: '关系', icon: 'link' as IconName, tip: '当前作品的人物关系与图谱' },
        ].map((t) => {
          const active = panelTab === t.key;
          return (
            <button
              key={t.key}
              onClick={() =>
                setPanelTab(t.key as 'by-character' | 'by-variant' | 'attributes' | 'relation')
              }
              title={t.tip}
              className={`flex-1 py-2 px-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                active
                  ? 'text-[var(--accent)] bg-[var(--bg-card)] border-b-2 border-b-[color:var(--accent)]'
                  : 'text-[var(--text-secondary)] bg-transparent border-b-2 border-b-transparent'
              }`}
            >
              <span className="inline-flex items-center gap-1">
                <Icon name={t.icon} size={14} />
                <span>{t.label}</span>
              </span>
            </button>
          );
        })}
      </div>

      {/* 搜索：人物名 / 笔记 / 差分名（属性 / 关系面板自带筛选，不显示） */}
      {(panelTab === 'by-character' || panelTab === 'by-variant') && (
        <div className="shrink-0 px-2 py-1.5 border-b border-[var(--border-color)]">
          <div className="flex items-center gap-1.5 px-2 py-1 rounded-md bg-[var(--bg-input)] border border-[var(--border-color)]">
            <Icon name="search" size={13} />
            <input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜索人物 / 差分名"
              className="flex-1 min-w-0 bg-transparent text-[var(--text-primary)] text-[12px] outline-none"
            />
            {keyword && (
              <button
                onClick={() => setKeyword('')}
                className="text-[var(--text-secondary)] text-[12px] shrink-0"
                aria-label="清空搜索"
              >
                ✕
              </button>
            )}
          </div>
        </div>
      )}

      {panelTab === 'by-character' && (
        <ByCharacterContent
          richTextEditorCommandsRef={richTextEditorCommandsRef}
          onShowToast={onShowToast}
          keyword={keyword}
        />
      )}

      {panelTab === 'by-variant' && (
        <ByVariantContent
          richTextEditorCommandsRef={richTextEditorCommandsRef}
          onShowToast={onShowToast}
          keyword={keyword}
        />
      )}

      {/* 属性面板：只属于角色自己（内嵌，不弹窗） */}
      {panelTab === 'attributes' && <CharacterAttributesPanel />}

      {/* 关系面板：当前作品的人物关系全局（内嵌，不弹窗） */}
      {panelTab === 'relation' && activeStoryId && (
        <RelationSection storyId={activeStoryId} />
      )}
    </div>
  );
}

/**
 * 关系 Tab：列表（可编辑） / 图谱（只读全局） 双视图切换
 * 两者都属于"当前作品的人物关系全局"，不针对单个角色。
 */
function RelationSection({ storyId }: { storyId: string }) {
  const [view, setView] = useState<'list' | 'graph'>('list');
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="shrink-0 flex items-center gap-1 px-2 py-1.5 border-b border-[var(--border-color)]">
        {[
          { key: 'list' as const, label: '关系列表', icon: 'scroll' as IconName },
          { key: 'graph' as const, label: '关系图谱', icon: 'link' as IconName },
        ].map((v) => {
          const active = view === v.key;
          return (
            <button
              key={v.key}
              type="button"
              onClick={() => setView(v.key)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] transition-colors"
              style={{
                background: active ? 'var(--an-pink)' : 'var(--an-paper)',
                border: `1.5px solid ${active ? 'var(--an-ink)' : 'var(--an-ink-faint)'}`,
                color: active ? 'var(--text-on-accent)' : 'var(--text-primary)',
                fontWeight: active ? 700 : 500,
              }}
            >
              <Icon name={v.icon} size={12} />
              {v.label}
            </button>
          );
        })}
      </div>
      <div className="flex-1 min-h-0">
        {view === 'list' ? <RelationshipPanel storyId={storyId} /> : <RelationGraphPanel />}
      </div>
    </div>
  );
}

/**
 * 「按人物」面板：原角色卡片列表 + 编辑区
 */
function ByCharacterContent({
  richTextEditorCommandsRef,
  onShowToast,
  keyword,
}: {
  richTextEditorCommandsRef: React.MutableRefObject<RichTextEditorCommands | null>;
  onShowToast?: (msg: string) => void;
  keyword: string;
}) {
  const activeStoryId = useStoryStore((s) => s.activeStoryId);
  const characters = useMetaStore((s) => s.characters);
  const editingCharacterId = useMetaStore((s) => s.editingCharacterId);
  const createCharacter = useMetaStore((s) => s.createCharacter);
  const setEditingCharacter = useMetaStore((s) => s.setEditingCharacter);
  const deleteCharacter = useMetaStore((s) => s.deleteCharacter);

  const editing = characters.find((c) => c.id === editingCharacterId) ?? null;

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [pendingBatchDelete, setPendingBatchDelete] = useState<{ ids: string[]; names: string[] } | null>(null);

  // useMemo: 缓存过滤+排序结果，避免每次 render 都重算（人物多时卡顿）
  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return activeStoryId
      ? characters
          .filter((c) => c.story_id === activeStoryId)
          .filter(
            (c) =>
              !kw ||
              (c.name || '').toLowerCase().includes(kw) ||
              (c.notes || '').toLowerCase().includes(kw) ||
              (c.variants || []).some((v) => (v.name || '').toLowerCase().includes(kw)),
          )
          .slice()
          .sort((a, b) => (a.order_index || 0) - (b.order_index || 0))
      : [];
  }, [activeStoryId, characters, keyword]);

  const { rect: marqueeRect, containerRef: charListRef } = useMarqueeSelection<HTMLDivElement>({
    enabled: filtered.length > 0,
    allowFromItem: true,
    onMarquee: (ids, additive) => {
      setSelectedIds((prev) => (additive ? [...new Set([...prev, ...ids])] : ids));
    },
  });

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };
  const clearSelection = () => setSelectedIds([]);
  const handleBatchDelete = async () => {
    if (!pendingBatchDelete) return;
    const target = pendingBatchDelete;
    setPendingBatchDelete(null);
    let deleted = 0;
    for (const id of target.ids) {
      await deleteCharacter(id);
      deleted++;
    }
    useToastStore.getState().showToast(`已批量删除 ${deleted} 个角色`, 'success');
    clearSelection();
  };

  const handleInsertVariant = (variantName: string, url: string) => {
    if (!richTextEditorCommandsRef.current) {
      onShowToast?.('没有可用的编辑器');
      return;
    }
    richTextEditorCommandsRef.current.insertImage(url, NGA_DEFAULT_IMAGE_SIZE);
    onShowToast?.(`已插入差分：${variantName}`);
  };

  return (
    <div className="flex flex-col h-full bg-[var(--bg-card)]">
      {/* 顶部工具条 */}
      <div
        className="shrink-0 min-h-[48px] flex items-center justify-between px-3 py-2 border-b bg-[var(--bg-toolbar)] border-[var(--border-color)]"
      >
        <div className="text-xs font-semibold text-[var(--text-primary)]">人物角色</div>
        {selectedIds.length > 0 ? (
          <div className="flex items-center gap-1">
            <span className="text-[12px] text-[var(--text-secondary)]">已选 {selectedIds.length}</span>
            <button
              onClick={() => {
                const names = filtered.filter((c) => selectedIds.includes(c.id)).map((c) => c.name || '未命名');
                setPendingBatchDelete({ ids: [...selectedIds], names });
              }}
              className="text-[12px] px-2 py-1 rounded transition-colors ancke-btn ancke-btn-danger"
              title="删除所选"
            >
              <span className="inline-flex items-center gap-1">
                <Icon name="trash" size={12} />
                批量删除
              </span>
            </button>
            <button
              onClick={clearSelection}
              className="text-[12px] px-2 py-1 rounded transition-colors bg-[var(--bg-card)] text-[var(--text-primary)] border border-[var(--border-color)]"
            >
              取消
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-1">
            <ImportCharacterTemplateButton />
            <button
              onClick={() => activeStoryId && createCharacter(activeStoryId)}
              disabled={!activeStoryId}
              className="text-[12px] px-2 h-8 rounded-full font-semibold transition-transform hover:-translate-y-[1px] disabled:opacity-40 disabled:cursor-not-allowed"
              style={{ background: 'var(--an-pink)', color: '#fff', border: '2px solid var(--an-ink)', boxShadow: '0 2px 0 var(--an-ink)' }}
            >
              + 新建角色
            </button>
          </div>
        )}
      </div>

      {/* 角色卡片列表 */}
      <div
        className="shrink-0 p-2 border-b max-h-48 overflow-y-auto border-[var(--border-color)]"
      >
        {!activeStoryId && (
          <div className="text-[12px] italic px-2 py-3 text-center text-[var(--text-secondary)]">请先选择一个故事</div>
        )}
        {activeStoryId && filtered.length === 0 && (
          <div className="text-[12px] italic px-2 py-3 text-center text-[var(--text-secondary)]">
            暂无角色，点击上方"新建"
          </div>
        )}
        {activeStoryId && filtered.length > 0 && (
          <div ref={charListRef} className="space-y-1.5 pb-8">
            {filtered.map((ch) => {
              const isActive = ch.id === editingCharacterId;
              const isSel = selectedIds.includes(ch.id);
              const variants = ch.variants || [];
              return (
                <div
                  key={ch.id}
                  data-marquee-item="1"
                  data-marquee-id={ch.id}
                  className="rounded-[12px] border-2 relative overflow-hidden transition-transform hover:-translate-y-0.5"
                  style={{
                    borderColor: isSel || isActive ? 'var(--an-pink)' : 'var(--an-ink)',
                    background: isSel || isActive ? 'var(--an-pink-soft)' : 'var(--an-card)',
                    boxShadow: '0 2px 0 var(--an-ink)',
                  }}
                >
                  {/* 选中态左侧色条 */}
                  {(isActive || isSel) && (
                    <div
                      className="absolute left-0 top-0 bottom-0 w-[3px]"
                      style={{ background: 'var(--an-pink)' }}
                    />
                  )}
                  <div className="flex items-center gap-2 px-2.5 py-2">
                    <input
                      type="checkbox"
                      checked={isSel}
                      onChange={() => toggleSelect(ch.id)}
                      onClick={(e) => e.stopPropagation()}
                      onMouseDown={(e) => e.stopPropagation()}
                      onDragStart={(e) => e.preventDefault()}
                      className="cursor-pointer"
                      title="勾选以加入批量删除"
                    />
                    <button
                      data-marquee-allow="1"
                      onClick={() => setEditingCharacter(isActive ? null : ch.id)}
                      className="flex-1 flex items-center gap-2.5 text-left"
                    >
                      {ch.avatar ? (
                        <img
                          src={ch.avatar}
                          alt={ch.name}
                          loading="lazy"
                          className="w-9 h-9 rounded-full shrink-0 object-cover"
                          onError={(e) => {
                            (e.currentTarget as HTMLImageElement).style.display = 'none';
                          }}
                        />
                      ) : (
                        <div
                          className="w-9 h-9 rounded-full shrink-0 flex items-center justify-center"
                          style={{ background: 'var(--an-lilac-soft)', color: 'var(--an-ink)', border: '2px solid var(--an-ink)' }}
                        >
                          <Icon name="users" size={16} />
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        <div className="text-xs font-semibold truncate">{ch.name || '未命名'}</div>
                        <div className="text-[12px] truncate mt-0.5 text-[var(--text-secondary)]">
                          {(ch.personality || '暂无角色描述').slice(0, 30)}
                        </div>
                      </div>
                      {variants.length > 0 && (
                        <span
                          className="text-[12px] px-1.5 py-0.5 rounded-full shrink-0 bg-[var(--bg-tag,var(--bg-hover))] text-[var(--text-secondary)]"
                        >
                          差分 {variants.length}
                        </span>
                      )}
                    </button>
                  </div>
                  {/* 差分缩略图条 */}
                  {variants.length > 0 && (
                    <div className="flex flex-wrap gap-1 px-2.5 pb-2">
                      {variants.map((v) => (
                        <button
                          key={v.id}
                          onClick={() => handleInsertVariant(v.name, v.url)}
                          className="w-7 h-7 rounded border overflow-hidden shrink-0 transition relative border-[var(--border-color)] hover:outline hover:outline-2 hover:outline-[var(--accent)]"
                          title={`点击插入差分：${v.name}`}
                        >
                          <img
                            src={v.url}
                            alt={v.name}
                            loading="lazy"
                            className="absolute inset-0 w-full h-full object-cover"
                            onError={(e) => {
                              const img = e.currentTarget as HTMLImageElement;
                              img.style.display = 'none';
                              const fallback = img.parentElement?.querySelector('.img-fallback') as HTMLElement | null;
                              if (fallback) fallback.style.display = 'flex';
                              console.warn('[VariantImage] 加载失败:', v.url);
                            }}
                          />
                          <div
                            className="img-fallback absolute inset-0 hidden items-center justify-center text-[12px] font-semibold text-[var(--text-muted)]"
                          >
                            {(v.name || '?').charAt(0)}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 编辑区 */}
      <div className="flex-1 overflow-y-auto">
        {editing ? (
          <CharacterEditorInline character={editing} onShowToast={onShowToast} richTextEditorCommandsRef={richTextEditorCommandsRef} />
        ) : (
          <div className="p-6">
            <div className="anke-card flex flex-col items-center gap-2 px-6 py-10 text-center border-dashed">
              <Icon name="users" size={48} className="opacity-40" />
              <div className="text-xs text-[var(--text-secondary)]">选择或新建一个角色</div>
              <div className="text-[12px] text-[var(--text-secondary)]">点击上方列表中的角色进行编辑</div>
            </div>
          </div>
        )}
      </div>

      {pendingBatchDelete && (
        <ConfirmDialog
          open={true}
          title="批量删除角色"
          message={`确定删除以下 ${pendingBatchDelete.ids.length} 个角色？${pendingBatchDelete.names.length <= 5 ? `\n• ${pendingBatchDelete.names.join('\n• ')}` : ''}\n此操作不可撤销。`}
          danger
          onConfirm={handleBatchDelete}
          onCancel={() => setPendingBatchDelete(null)}
        />
      )}
      <MarqueeOverlay rect={marqueeRect} />
    </div>
  );
}

/**
 * 「按差分」面板：作品所有人物的所有差分平铺/分组展示，点击插入到光标位置
 * - 顶部子导航：全部 / 按人物
 * - 「全部」：所有差分混合在 4 列网格
 * - 「按人物」：按人物分组，每个分区内是 4 列网格
 */
function ByVariantContent({
  richTextEditorCommandsRef,
  onShowToast,
  keyword,
}: {
  richTextEditorCommandsRef: React.MutableRefObject<RichTextEditorCommands | null>;
  onShowToast?: (msg: string) => void;
  keyword: string;
}) {
  const activeStoryId = useStoryStore((s) => s.activeStoryId);
  const characters = useMetaStore((s) => s.characters);
  const [subTab, setSubTab] = useState<'all' | 'grouped'>('all');

  const kw = keyword.trim().toLowerCase();

  // useMemo: 缓存过滤+排序结果，避免每次 render 都重算（人物多时卡顿）
  const filteredChars = useMemo(() => {
    return activeStoryId
      ? characters
          .filter((c) => c.story_id === activeStoryId)
          .filter(
            (c) =>
              !kw ||
              (c.name || '').toLowerCase().includes(kw) ||
              (c.notes || '').toLowerCase().includes(kw) ||
              (c.variants || []).some(
                (v) =>
                  (v.name || '').toLowerCase().includes(kw) ||
                  (v.category || '').toLowerCase().includes(kw),
              ),
          )
          .slice()
          .sort((a, b) => (a.order_index || 0) - (b.order_index || 0))
      : [];
  }, [activeStoryId, characters, kw]);

  // 拍平所有差分（带所属人物名）—— 依赖 filteredChars，缓存避免每次 render 重算 flatMap
  const allVariants = useMemo(
    () =>
      filteredChars.flatMap((ch) =>
        (ch.variants || [])
          .filter(
            (v) =>
              !kw ||
              (v.name || '').toLowerCase().includes(kw) ||
              (v.category || '').toLowerCase().includes(kw),
          )
          .map((v) => ({
            ...v,
            characterName: ch.name || '未命名',
            characterId: ch.id,
          })),
      ),
    [filteredChars, kw],
  );

  // 按人物分组时只保留命中的差分
  const groupedChars = useMemo(
    () =>
      filteredChars
        .map((ch) => ({
          ...ch,
          variants: (ch.variants || []).filter(
            (v) =>
              !kw ||
              (v.name || '').toLowerCase().includes(kw) ||
              (v.category || '').toLowerCase().includes(kw),
          ),
        }))
        .filter((ch) => ch.variants.length > 0),
    [filteredChars, kw],
  );

  const handleInsert = (variantName: string, url: string, charName: string) => {
    if (!richTextEditorCommandsRef.current) {
      onShowToast?.('没有可用的编辑器');
      return;
    }
    richTextEditorCommandsRef.current.insertImage(url, NGA_DEFAULT_IMAGE_SIZE);
    onShowToast?.(`已插入差分：${charName} · ${variantName}`);
  };

  return (
    <div className="flex flex-col h-full">
      {/* 子导航：全部 / 按人物 */}
      <div
        className="shrink-0 flex items-center gap-1 px-3 py-2 border-b border-[var(--border-color)]"
      >
        {[
          { key: 'all', label: `全部（${allVariants.length}）` },
          { key: 'grouped', label: '按人物' },
        ].map((t) => {
          const active = subTab === t.key;
          return (
            <button
              key={t.key}
              onClick={() => setSubTab(t.key as 'all' | 'grouped')}
              className={`text-[12px] px-2.5 py-1 rounded-md transition-colors border ${
                active
                  ? 'bg-[var(--accent)] text-[var(--text-on-accent)] border-[var(--accent)]'
                  : 'bg-[var(--bg-toolbar)] text-[var(--text-secondary)] border-[var(--border-color)]'
              }`}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {/* 差分网格 */}
      <div className="flex-1 overflow-y-auto p-3">
        {!activeStoryId && (
          <div
            className="text-[12px] italic py-6 text-center text-[var(--text-secondary)]"
          >
            请先选择一个故事
          </div>
        )}
        {activeStoryId && allVariants.length === 0 && (
          <div
            className="text-[12px] italic py-6 text-center text-[var(--text-secondary)]"
          >
            暂无差分
          </div>
        )}

        {/* 全部子 tab：平铺网格 */}
        {activeStoryId && allVariants.length > 0 && subTab === 'all' && (
          <div className="grid grid-cols-4 gap-2">
            {allVariants.map((v) => (
              <VariantThumbnail
                key={v.id}
                variant={v}
                onClick={() => handleInsert(v.name, v.url, v.characterName)}
              />
            ))}
          </div>
        )}

        {/* 按人物子 tab：分组 */}
        {activeStoryId && allVariants.length > 0 && subTab === 'grouped' && (
          <div className="space-y-4">
            {groupedChars.map((ch) => (
                <div key={ch.id}>
                  <div
                    className="text-[12px] font-semibold mb-1.5 flex items-baseline gap-1.5 text-[var(--text-primary)]"
                  >
                    <span>{ch.name || '未命名'}</span>
                    <span
                      className="text-[12px] font-normal text-[var(--text-muted)]"
                    >
                      {ch.variants.length} 个差分
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-2">
                    {ch.variants.map((v) => (
                      <VariantThumbnail
                        key={v.id}
                        variant={{ ...v, characterName: ch.name || '未命名' }}
                        onClick={() => handleInsert(v.name, v.url, ch.name || '未命名')}
                      />
                    ))}
                  </div>
                </div>
              ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** 差分缩略图：方形 + 下方差分名标签；hover 高亮 */
function VariantThumbnail({
  variant,
  onClick,
}: {
  variant: {
    id: string;
    name: string;
    url: string;
    characterName: string;
  };
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="rounded-md border overflow-hidden transition border-[var(--border-color)] bg-[var(--bg-page)] hover:border-[var(--accent)] hover:shadow-[0_0_0_2px_var(--accent-soft)]"
      title={`点击插入：${variant.characterName} · ${variant.name}`}
    >
      <div className="aspect-square w-full relative overflow-hidden bg-[var(--bg-toolbar)]">
        <img
          src={variant.url}
          alt={variant.name}
          className="absolute inset-0 w-full h-full object-cover"
          loading="lazy"
          onError={(e) => {
            const img = e.currentTarget as HTMLImageElement;
            img.style.display = 'none';
            const fallback = img.parentElement?.querySelector('.img-fallback') as HTMLElement | null;
            if (fallback) fallback.style.display = 'flex';
            console.warn('[VariantImage] 加载失败:', variant.url);
          }}
        />
        <div
          className="img-fallback absolute inset-0 hidden items-center justify-center text-base font-semibold text-[var(--text-muted)]"
        >
          {(variant.name || '?').charAt(0)}
        </div>
      </div>
      <div
        className="text-[12px] px-1 py-0.5 truncate text-[var(--text-secondary)]"
      >
        {variant.name}
      </div>
    </button>
  );
}

// P1-3: 抽离属性行为独立 memo 组件，避免单个属性编辑触发全部属性行重渲染
// - editingVal 是 string 原始值，memo 比较生效
// - 回调用 useCallback 稳定化，避免引用变化导致重渲染
interface AttributeRowProps {
  attrKey: string;
  editingVal: string;
  onEditingChange: (key: string, val: string) => void;
  onCommit: (key: string, val: string) => void;
  onDelete: (key: string) => void;
}

const AttributeRow = memo(function AttributeRow({
  attrKey,
  editingVal,
  onEditingChange,
  onCommit,
  onDelete,
}: AttributeRowProps) {
  return (
    <div
      className="flex items-center gap-2 px-2 py-1"
      style={{ background: 'var(--an-card)', border: '1px solid var(--an-ink-faint)', borderRadius: 10 }}
    >
      <span className="text-[11.5px] font-semibold w-16 shrink-0 truncate text-[var(--an-ink)]">
        {attrKey}
      </span>
      <input
        value={editingVal}
        onChange={(e) => onEditingChange(attrKey, e.target.value)}
        onBlur={() => onCommit(attrKey, editingVal)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            onCommit(attrKey, editingVal);
            (e.target as HTMLInputElement).blur();
          }
        }}
        className="an-input flex-1 !py-1 !text-[11.5px]"
      />
      <button
        onClick={() => onDelete(attrKey)}
        className="text-[11px] px-1 text-[var(--danger)] opacity-70 hover:opacity-100"
        title="删除此属性"
      >
        <Icon name="x" size={13} />
      </button>
    </div>
  );
});

// 简易内嵌版角色编辑器
function CharacterEditorInline({
  character,
  onShowToast,
  richTextEditorCommandsRef,
}: {
  character: {
    id: string;
    name: string;
    personality?: string;
    notes?: string;
    avatar?: string;
    variants?: { id: string; name: string; url: string; category?: string; order_index: number }[];
    attributes?: Record<string, string | number>;
  };
  onShowToast?: (msg: string) => void;
  richTextEditorCommandsRef?: React.MutableRefObject<RichTextEditorCommands | null>;
}) {
  const updateCharacter = useMetaStore((s) => s.updateCharacter);
  const deleteCharacter = useMetaStore((s) => s.deleteCharacter);
  const setEditingCharacter = useMetaStore((s) => s.setEditingCharacter);
  const addVariant = useMetaStore((s) => s.addCharacterVariant);
  const updateVariant = useMetaStore((s) => s.updateCharacterVariant);
  const deleteVariant = useMetaStore((s) => s.deleteCharacterVariant);
  const reorderVariants = useMetaStore((s) => s.reorderCharacterVariants);

  // 属性相关状态
  const [attributes, setAttributes] = useState<Record<string, string | number>>(character.attributes || {});
  // 编辑中的属性值：key=属性名, value=正在输入的值；blur 后清空
  // 修复：原先在 .map() 回调里调 useState 违反 Rules of Hooks，会触发 React error #310
  const [editingAttrs, setEditingAttrs] = useState<Record<string, string>>({});

  const updateAttributes = (next: Record<string, string | number>) => {
    setAttributes(next);
    updateCharacter(character.id, { attributes: next });
  };

  // P1-3: 稳定的属性行回调，用 functional setState 避免闭包 stale，使 AttributeRow memo 生效
  // - handleAttrEditingChange: 输入时仅更新 editingAttrs（不影响 attributes，其他行不重渲染）
  // - handleAttrCommit: blur/Enter 时提交到 attributes + store，并清空 editingAttrs[key]
  // - handleAttrDelete: 从 attributes 删除 key + 同步 store
  const handleAttrEditingChange = useCallback((key: string, val: string) => {
    setEditingAttrs((prev) => ({ ...prev, [key]: val }));
  }, []);
  const handleAttrCommit = useCallback((key: string, val: string) => {
    setAttributes((prev) => {
      const next = { ...prev, [key]: val };
      updateCharacter(character.id, { attributes: next });
      return next;
    });
    setEditingAttrs((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, [character.id, updateCharacter]);
  const handleAttrDelete = useCallback((key: string) => {
    setAttributes((prev) => {
      const next = { ...prev };
      delete next[key];
      updateCharacter(character.id, { attributes: next });
      return next;
    });
  }, [character.id, updateCharacter]);

  const [name, setName] = useState(character.name || '');
  const [personality, setPersonality] = useState(character.personality || '');
  const [notes, setNotes] = useState(character.notes || '');
  const [avatar, setAvatar] = useState(character.avatar || '');
  // 有头像时延迟单击换图，避免双击放大时误触发选图
  const avatarClickTimer = useRef<number | null>(null);

  const [newVariantName, setNewVariantName] = useState('');
  const [newVariantUrl, setNewVariantUrl] = useState('');
  const [collapsedVariantGroups, setCollapsedVariantGroups] = useState<Record<string, boolean>>({});
  const [selectedVariantIds, setSelectedVariantIds] = useState<string[]>([]);
  const [categoryDialogOpen, setCategoryDialogOpen] = useState(false);
  const [pendingVariantCategory, setPendingVariantCategory] = useState<string | null>(null);
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);
  const [variantPickerOpen, setVariantPickerOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState(false);
  const [pendingDeleteVariant, setPendingDeleteVariant] = useState<{ id: string; name: string } | null>(null);
  const [pendingNewAttr, setPendingNewAttr] = useState(false);
  const [newAttrName, setNewAttrName] = useState('');
  const [copyAttrOpen, setCopyAttrOpen] = useState(false);

  // 批量添加：属性（属性名:属性值 多行） / 差分（名称|URL 或纯 URL 多行）
  const [batchAttrOpen, setBatchAttrOpen] = useState(false);
  const [batchAttrText, setBatchAttrText] = useState('');
  const [batchVariantOpen, setBatchVariantOpen] = useState(false);
  const [batchVariantText, setBatchVariantText] = useState('');

  // 性格特征与备注合并成一个描述框：首行 = 性格特征，其余 = 备注
  const mergedProfile = useMemo(
    () => [personality, notes].filter((s) => s && s.trim()).join('\n'),
    [personality, notes],
  );
  const applyMergedProfile = (text: string) => {
    const lines = text.split('\n');
    setPersonality((lines[0] ?? '').trim());
    setNotes(lines.slice(1).join('\n').replace(/^\n+/, ''));
  };

  useEffect(() => {
    setName(character.name || '');
    setPersonality(character.personality || '');
    setNotes(character.notes || '');
    setAvatar(character.avatar || '');
    setAttributes(character.attributes || {});
    setEditingAttrs({});  // 切换人物时清空编辑状态
    setCollapsedVariantGroups({});
    setSelectedVariantIds([]);
    setPendingVariantCategory(null);
  }, [character.id]);

  const toggleVariantSelect = (id: string) => {
    setSelectedVariantIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const applyVariantCategory = (ids: string[], category: string) => {
    if (ids.length === 0) return;
    const next = category.trim() || undefined;
    ids.forEach((id) => updateVariant(id, { category: next }));
    useToastStore
      .getState()
      .showToast(`已将 ${ids.length} 个差分放入「${next || '未分类'}」`, 'success');
    setSelectedVariantIds([]);
    setPendingVariantCategory(null);
  };

  const handleCategoryDialogConfirm = (category: string) => {
    setCategoryDialogOpen(false);
    if (selectedVariantIds.length > 0) {
      applyVariantCategory(selectedVariantIds, category);
    } else {
      setPendingVariantCategory(category);
      useToastStore
        .getState()
        .showToast(
          `请勾选要放入「${category || '未分类'}」的差分，然后点「放入分类」`,
          'info',
        );
    }
  };

  const handleSave = () => {
    updateCharacter(character.id, { name, personality, notes, avatar });
  };

  const handleDelete = () => {
    setPendingDelete(true);
  };

  /** 从资源库选择头像（单选 URL 图片） */
  const handlePickAvatar = (images: PickedLibraryImage[]) => {
    const picked = images[0];
    if (!picked) return;
    setAvatar(picked.url);
    updateCharacter(character.id, { avatar: picked.url });
    useToastStore.getState().showToast('头像已更新', 'success');
  };

  /** 从资源库多选 URL 图片，批量导入为差分（名称取图片名） */
  const handlePickVariants = (images: PickedLibraryImage[]) => {
    if (images.length === 0) return;
    const base = (character.variants || []).length;
    images.forEach((img, idx) => {
      addVariant(character.id, {
        name: img.name || `差分 ${base + idx + 1}`,
        url: img.url,
      });
    });
    useToastStore.getState().showToast(`已从资源库导入 ${images.length} 个差分`, 'success');
  };

  const handleAddVariant = () => {
    const url = newVariantUrl.trim();
    if (!url) return;
    const vname = newVariantName.trim() || `差分 ${(character.variants || []).length + 1}`;
    addVariant(character.id, { name: vname, url });
    setNewVariantName('');
    setNewVariantUrl('');
  };

  /** 批量添加属性：解析「属性名:属性值」多行，已存在的键覆盖 */
  const applyBatchAttrs = () => {
    const entries = parseBatchEntries(batchAttrText);
    if (entries.length === 0) {
      useToastStore.getState().showToast('未识别到内容，请按「属性名:属性值」每行一条填写', 'error');
      return;
    }
    const next: Record<string, string | number> = { ...attributes };
    for (const { key, value } of entries) next[key] = value;
    updateAttributes(next);
    setBatchAttrOpen(false);
    setBatchAttrText('');
    useToastStore.getState().showToast(`已写入 ${entries.length} 条属性`, 'success');
  };

  /** 批量添加差分：每行「分类|名称|URL」「名称|URL」「名称：URL」或直接一个 URL */
  const applyBatchVariants = () => {
    const lines = batchVariantText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      useToastStore.getState().showToast('请先粘贴图片 URL（每行一条）', 'error');
      return;
    }
    let added = 0;
    let base = (character.variants || []).length;
    for (const line of lines) {
      let category: string | undefined;
      let name = '';
      let url = line;
      if (line.includes('|')) {
        const parts = line.split('|').map((p) => p.trim());
        if (parts.length >= 3) {
          category = parts[0] || undefined;
          name = parts[1] || '';
          url = parts.slice(2).join('|').trim();
        } else if (parts.length === 2) {
          name = parts[0] || '';
          url = parts[1] || '';
        }
      } else {
        // 兼容「名称：https://...」写法（只在冒号后紧跟 http 时才当作分隔符）
        const m = line.match(/^([^:：\s]+)[：:]\s*(https?:\/\/.+)$/i);
        if (m) {
          name = m[1].trim();
          url = m[2].trim();
        }
      }
      if (!url) continue;
      base += 1;
      addVariant(character.id, { name: name || `差分 ${base}`, url, category });
      added++;
    }
    if (added === 0) {
      useToastStore.getState().showToast('没有解析到有效的图片 URL', 'error');
      return;
    }
    setBatchVariantOpen(false);
    setBatchVariantText('');
    useToastStore.getState().showToast(`已添加 ${added} 个差分`, 'success');
  };

  const moveVariant = (id: string, dir: -1 | 1) => {
    const list = [...(character.variants || [])];
    const i = list.findIndex((v) => v.id === id);
    if (i < 0) return;
    // 分组展示后只在同一分类组内交换
    const j = findSiblingVariantIndex(list, i, dir);
    if (j < 0) return;
    [list[i], list[j]] = [list[j], list[i]];
    reorderVariants(character.id, list.map((v) => v.id));
  };

  const variantList = character.variants || [];
  const variantGroups = useMemo(
    () => groupVariantsByCategory(character.variants || []),
    [character.variants],
  );
  const variantCategories = useMemo(
    () => collectVariantCategories(character.variants || []),
    [character.variants],
  );
  const allVariantGroupsCollapsed =
    variantGroups.length > 0 && variantGroups.every((g) => !!collapsedVariantGroups[g.key]);
  const toggleAllVariantGroups = () => {
    if (allVariantGroupsCollapsed) setCollapsedVariantGroups({});
    else setCollapsedVariantGroups(Object.fromEntries(variantGroups.map((g) => [g.key, true])));
  };

  const INPUT_CLASS = 'an-input';

  return (
    <div className="p-2.5 space-y-2.5 bg-[var(--bg-card)]">
      {/* 基本信息：头像 + 姓名 + 合并后的「性格特征 / 备注」 */}
      <div className="an-panel-card space-y-2">
        <div className="flex items-center gap-2.5">
          <div
            className="shrink-0 w-12 h-12 rounded-[10px] flex items-center justify-center overflow-hidden cursor-pointer"
            style={{
              background: 'var(--an-card)',
              border: '1.5px solid var(--an-ink-faint)',
            }}
            onClick={() => {
              if (!avatar || avatar.startsWith('data:image/svg')) {
                setAvatarPickerOpen(true);
                return;
              }
              // 有头像时延迟 260ms：双击会取消这次换图，改为放大查看
              if (avatarClickTimer.current) {
                window.clearTimeout(avatarClickTimer.current);
                avatarClickTimer.current = null;
                return;
              }
              avatarClickTimer.current = window.setTimeout(() => {
                avatarClickTimer.current = null;
                setAvatarPickerOpen(true);
              }, 260);
            }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              if (avatarClickTimer.current) {
                window.clearTimeout(avatarClickTimer.current);
                avatarClickTimer.current = null;
              }
              if (avatar && !avatar.startsWith('data:image/svg')) {
                openImageLightbox(avatar, name);
              }
            }}
            title={
              avatar
                ? '单击从资源库更换头像，双击放大查看'
                : '点击从资源库选择头像'
            }
          >
            {avatar ? (
              <img
                src={avatar}
                alt={name}
                loading="lazy"
                className="w-full h-full object-cover"
                onError={(e) => {
                  (e.currentTarget as HTMLImageElement).style.display = 'none';
                }}
              />
            ) : (
              <span className="inline-flex items-center justify-center text-[var(--an-ink-faint)]">
                <Icon name="user" size={16} />
              </span>
            )}
          </div>
          <div className="flex-1 min-w-0">
            <label className="an-field-label">姓名</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={handleSave}
              className={INPUT_CLASS}
              placeholder="角色姓名"
            />
          </div>
        </div>

        {/* 性格特征与备注合并为一个描述框 */}
        <div>
          <label className="an-field-label">性格特征 / 备注</label>
          <textarea
            value={mergedProfile}
            onChange={(e) => applyMergedProfile(e.target.value)}
            onBlur={handleSave}
            rows={4}
            className="an-textarea"
            placeholder="首行写性格特征（如：开朗、冷静、勇敢），换行后写背景 / 外貌 / 技能等详细描述"
          />
        </div>
      </div>

      {/* 属性展示（可编辑） */}
      <div className="an-panel-card">
        <div className="flex items-center gap-1.5 mb-1.5">
          <label className="an-field-label !mb-0">角色属性</label>
          <span className="text-[10.5px] text-[var(--text-muted)]">
            {Object.keys(attributes || {}).length} 项
          </span>
          <div className="ml-auto flex items-center gap-1">
            <button
              onClick={() => setCopyAttrOpen(true)}
              className="an-chip"
              title="从其他角色复刻属性，或把当前角色属性复刻给其他角色"
            >
              <Icon name="copy" size={11} /> 复刻
            </button>
            <button
              onClick={() => setPendingNewAttr(true)}
              className="an-chip"
              title="添加一条属性"
            >
              + 添加
            </button>
            <button
              onClick={() => {
                setBatchAttrText('');
                setBatchAttrOpen(true);
              }}
              className="an-chip"
              title="批量添加属性：每行一条「属性名:属性值」"
            >
              批量添加
            </button>
          </div>
        </div>
        {Object.keys(attributes || {}).length === 0 ? (
          <div className="an-empty-box">暂无属性，点「+ 添加」或「批量添加」</div>
        ) : (
          <div className="space-y-1">
            {Object.entries(attributes || {}).map(([key, value]) => (
              <AttributeRow
                key={key}
                attrKey={key}
                editingVal={editingAttrs[key] ?? String(value)}
                onEditingChange={handleAttrEditingChange}
                onCommit={handleAttrCommit}
                onDelete={handleAttrDelete}
              />
            ))}
          </div>
        )}
      </div>

      {/* 差分管理 */}
      <div className="an-panel-card">
        <div className="flex items-center gap-1.5 mb-1.5">
          <label className="an-field-label !mb-0">人物差分</label>
          <span className="text-[10.5px] text-[var(--text-muted)]">
            {variantList.length} 个
          </span>
          <div className="ml-auto flex items-center gap-1">
            <button
              onClick={() => setCategoryDialogOpen(true)}
              className="an-chip"
              title="输入分类名，然后勾选差分放入该分类"
            >
              分类
            </button>
            {variantList.length > 0 && (
              <button
                onClick={toggleAllVariantGroups}
                className="an-chip"
                title="折叠全部差分分类 / 展开全部差分分类"
              >
                {allVariantGroupsCollapsed ? '展开' : '折叠'}
              </button>
            )}
            <button
              onClick={() => {
                setBatchVariantText('');
                setBatchVariantOpen(true);
              }}
              className="an-chip"
              title="批量添加差分：每行「分类|名称|图片URL」「名称|图片URL」或直接一行一个 URL"
            >
              批量添加
            </button>
            <button
              aria-label="从资源库多选图片作为差分"
              onClick={() => setVariantPickerOpen(true)}
              className="an-chip"
              title="从资源库多选 URL 图片，差分名自动取图片名"
            >
              <Icon name="folder" size={12} />
              资源库
            </button>
          </div>
        </div>

        {pendingVariantCategory !== null && (
          <div
            className="flex flex-wrap items-center gap-2 px-2 py-1.5 mb-1.5 text-[11.5px]"
            style={{
              background: 'var(--an-lemon-soft)',
              border: '2px solid var(--an-ink)',
              borderRadius: 'var(--an-radius-sm)',
              color: 'var(--an-ink)',
            }}
          >
            <span className="flex-1 min-w-[140px]">
              请勾选要放入「{pendingVariantCategory || '未分类'}」的差分（已选{' '}
              {selectedVariantIds.length} 个）
            </span>
            <button
              onClick={() => applyVariantCategory(selectedVariantIds, pendingVariantCategory)}
              disabled={selectedVariantIds.length === 0}
              className="an-btn an-btn--sm an-btn--pink disabled:opacity-40"
            >
              放入分类
            </button>
            <button
              onClick={() => {
                setPendingVariantCategory(null);
                setSelectedVariantIds([]);
              }}
              className="an-btn an-btn--sm an-btn--ghost"
            >
              取消
            </button>
          </div>
        )}

        {variantList.length === 0 && (
          <div className="an-empty-box mb-1.5">暂无差分（表情 / 姿势 / 服饰等图片变体）</div>
        )}

        <div className="space-y-1.5 mb-1.5">
          {variantGroups.map((group) => {
            const collapsed =
              pendingVariantCategory === null && !!collapsedVariantGroups[group.key];
            return (
              <div key={group.key} className="space-y-1">
                <VariantGroupHeader
                  label={group.label}
                  count={group.items.length}
                  collapsed={collapsed}
                  onToggle={() =>
                    setCollapsedVariantGroups((prev) => ({
                      ...prev,
                      [group.key]: !prev[group.key],
                    }))
                  }
                />
                {!collapsed &&
                  group.items.map(({ variant: v, index: idx }) => {
                    const hasPrev = findSiblingVariantIndex(variantList, idx, -1) >= 0;
                    const hasNext = findSiblingVariantIndex(variantList, idx, 1) >= 0;
                    return (
                      <div
                        key={v.id}
                        className="flex items-center gap-1 px-1.5 py-1"
                        style={{
                          background: 'var(--an-card)',
                          border: '1px solid var(--an-ink-faint)',
                          borderRadius: 10,
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={selectedVariantIds.includes(v.id)}
                          onChange={() => toggleVariantSelect(v.id)}
                          onClick={(e) => e.stopPropagation()}
                          aria-label={`选择差分 ${v.name}`}
                          title="勾选后可通过顶部「分类」按钮归类"
                          style={{ accentColor: 'var(--an-pink)' }}
                          className="shrink-0"
                        />
                        <div
                          className="w-7 h-7 rounded shrink-0 relative overflow-hidden"
                          style={{ background: 'var(--an-paper-2)', border: '1px solid var(--an-ink-faint)' }}
                        >
                          <img
                            src={v.url}
                            alt={v.name}
                            loading="lazy"
                            className="absolute inset-0 w-full h-full object-cover cursor-zoom-in"
                            title="双击放大查看"
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              openImageLightbox(v.url, v.name);
                            }}
                            onError={(e) => {
                              const img = e.currentTarget as HTMLImageElement;
                              img.style.display = 'none';
                              const fallback = img.parentElement?.querySelector('.img-fallback') as HTMLElement | null;
                              if (fallback) fallback.style.display = 'flex';
                              console.warn('[VariantImage] 加载失败:', v.url);
                            }}
                          />
                          <div
                            className="img-fallback absolute inset-0 hidden items-center justify-center text-[11px] font-semibold text-[var(--text-muted)]"
                          >
                            {(v.name || '?').charAt(0)}
                          </div>
                        </div>
                        <input
                          value={v.name}
                          onChange={(e) => updateVariant(v.id, { name: e.target.value })}
                          placeholder="差分名称"
                          className="an-input flex-1 min-w-0 !py-1 !text-[11.5px]"
                        />
                        <input
                          value={v.url}
                          onChange={(e) => updateVariant(v.id, { url: e.target.value })}
                          placeholder="图片 URL"
                          className="an-input flex-1 min-w-0 !py-1 !text-[11.5px]"
                        />
                        <button
                          onClick={() => moveVariant(v.id, -1)}
                          disabled={!hasPrev}
                          className="text-[11px] min-w-[28px] min-h-[28px] inline-flex items-center justify-center px-1.5 rounded disabled:opacity-30 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] active:scale-90"
                          title="在同分类内上移"
                        >
                          ↑
                        </button>
                        <button
                          onClick={() => moveVariant(v.id, 1)}
                          disabled={!hasNext}
                          className="text-[11px] min-w-[28px] min-h-[28px] inline-flex items-center justify-center px-1.5 rounded disabled:opacity-30 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] active:scale-90"
                          title="在同分类内下移"
                        >
                          ↓
                        </button>
                        <button
                          onClick={() => {
                            if (richTextEditorCommandsRef?.current) {
                              richTextEditorCommandsRef.current.insertImage(v.url, NGA_DEFAULT_IMAGE_SIZE);
                              onShowToast?.(`已插入差分：${v.name}`);
                            }
                          }}
                          disabled={!richTextEditorCommandsRef?.current}
                          className="text-[11px] px-1.5 py-0.5 rounded disabled:opacity-30 shrink-0"
                          style={{
                            background: 'var(--an-pink-soft)',
                            border: '1px solid var(--an-ink-faint)',
                            color: 'var(--an-ink)',
                          }}
                          title="插入到编辑器"
                        >
                          插入
                        </button>
                        <button aria-label="删除"
                          onClick={() => {
                            setPendingDeleteVariant({ id: v.id, name: v.name });
                          }}
                          className="text-[11px] min-w-[28px] min-h-[28px] inline-flex items-center justify-center px-1.5 rounded text-[var(--danger)] hover:bg-[var(--bg-hover)] active:scale-90"
                          title="删除"
                        >
                          <Icon name="x" size={13} />
                        </button>
                      </div>
                    );
                  })}
              </div>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          <input
            value={newVariantName}
            onChange={(e) => setNewVariantName(e.target.value)}
            placeholder="差分名称（可空）"
            className="an-input w-24 !py-1 !text-[11.5px]"
          />
          <input
            value={newVariantUrl}
            onChange={(e) => setNewVariantUrl(e.target.value)}
            placeholder="图片 URL，或点上方「资源库」批量导入"
            className="an-input flex-1 min-w-0 !py-1 !text-[11.5px]"
          />
          <button
            onClick={handleAddVariant}
            disabled={!newVariantUrl.trim()}
            className="an-chip is-active shrink-0 disabled:opacity-40"
            title="把上面的 URL 添加为差分"
          >
            + 添加
          </button>
        </div>
      </div>

      {/* 操作 */}
      <div className="flex items-center justify-between pt-1">
        <button
          onClick={handleDelete}
          className="px-2 py-1 text-[12px] rounded-md transition-colors bg-[var(--danger-soft)] text-[var(--danger)] hover:bg-[var(--danger)] hover:text-[var(--text-on-danger)]"
        >
          <span className="inline-flex items-center gap-1">
            <Icon name="trash" size={14} />
            删除角色
          </span>
        </button>
        <button
          onClick={handleSave}
          className="px-2 py-1 text-[12px] rounded-md transition-colors bg-[var(--accent-bg)] text-[var(--accent)] border border-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--text-on-accent)]"
        >
          <span className="inline-flex items-center gap-1">
            <Icon name="check" size={14} />
            保存
          </span>
        </button>
      </div>

      {pendingDelete && (
        <ConfirmDialog
          open={true}
          title="删除确认"
          message={`确定删除角色"${name || '未命名'}"？此操作不可撤销。`}
          danger
          onConfirm={() => {
            deleteCharacter(character.id);
            setEditingCharacter(null);
            useToastStore.getState().showToast('已删除', 'success');
            setPendingDelete(false);
          }}
          onCancel={() => setPendingDelete(false)}
        />
      )}

      {pendingDeleteVariant && (
        <ConfirmDialog
          open={true}
          title="删除确认"
          message={`确定删除差分"${pendingDeleteVariant.name}"？`}
          danger
          onConfirm={() => {
            deleteVariant(pendingDeleteVariant.id);
            setPendingDeleteVariant(null);
          }}
          onCancel={() => setPendingDeleteVariant(null)}
        />
      )}

      {pendingNewAttr && (
        <InputDialog
          open={true}
          title="添加属性"
          placeholder="属性名（如：HP、力量、职业…）"
          defaultValue={newAttrName}
          confirmText="添加"
          onConfirm={(value: string) => {
            const k = value.trim();
            if (!k) {
              setPendingNewAttr(false);
              return;
            }
            if (attributes[k] !== undefined) {
              onShowToast?.(`属性"${k}"已存在`);
              return;
            }
            updateAttributes({ ...attributes, [k]: '' });
            setNewAttrName('');
            setPendingNewAttr(false);
          }}
          onCancel={() => {
            setNewAttrName('');
            setPendingNewAttr(false);
          }}
        />
      )}

      {/* 批量添加属性 */}
      {batchAttrOpen && (
        <TemplateModal title="批量添加属性" onClose={() => setBatchAttrOpen(false)}>
          <p className="text-[11.5px] text-[var(--text-secondary)] mb-2">
            每行一条「属性名:属性值」（也支持用逗号分隔）；同名属性会被覆盖。
          </p>
          <textarea
            value={batchAttrText}
            onChange={(e) => setBatchAttrText(e.target.value)}
            rows={8}
            className="an-textarea"
            placeholder={'力量:80\n敏捷:65\n职业:剑士'}
          />
          <div className="flex justify-end gap-2 mt-3">
            <button className="an-chip" onClick={() => setBatchAttrOpen(false)}>
              取消
            </button>
            <button className="an-chip is-active" onClick={applyBatchAttrs}>
              写入属性
            </button>
          </div>
        </TemplateModal>
      )}

      {/* 批量添加差分 */}
      {batchVariantOpen && (
        <TemplateModal title="批量添加差分" onClose={() => setBatchVariantOpen(false)}>
          <p className="text-[11.5px] text-[var(--text-secondary)] mb-2">
            每行一条：<span className="text-[var(--an-ink)]">分类|名称|图片URL</span> 或 <span className="text-[var(--an-ink)]">名称|图片URL</span>，也可以只填 URL（自动命名）。
          </p>
          <textarea
            value={batchVariantText}
            onChange={(e) => setBatchVariantText(e.target.value)}
            rows={8}
            className="an-textarea"
            placeholder={'表情|微笑|https://example.com/a.png\n生气|https://example.com/b.png\nhttps://example.com/c.png'}
          />
          <div className="flex justify-end gap-2 mt-3">
            <button className="an-chip" onClick={() => setBatchVariantOpen(false)}>
              取消
            </button>
            <button className="an-chip is-active" onClick={applyBatchVariants}>
              添加差分
            </button>
          </div>
        </TemplateModal>
      )}

      <VariantCategoryDialog
        open={categoryDialogOpen}
        categories={variantCategories}
        selectedCount={selectedVariantIds.length}
        onConfirm={handleCategoryDialogConfirm}
        onClose={() => setCategoryDialogOpen(false)}
      />

      <AttributeCopyDialog
        open={copyAttrOpen}
        sourceId={character.id}
        onClose={() => setCopyAttrOpen(false)}
      />

      {/* 资源库选图：头像单选 / 差分多选 */}
      <ImageLibraryPicker
        open={avatarPickerOpen}
        title="选择角色头像（资源库 URL 图片）"
        onPick={handlePickAvatar}
        onClose={() => setAvatarPickerOpen(false)}
      />
      <ImageLibraryPicker
        open={variantPickerOpen}
        multiple
        title="选择差分图片（资源库 URL 图片，可多选）"
        excludeUrls={(character.variants || []).map((v) => v.url).filter(Boolean)}
        onPick={handlePickVariants}
        onClose={() => setVariantPickerOpen(false)}
      />
    </div>
  );
}
