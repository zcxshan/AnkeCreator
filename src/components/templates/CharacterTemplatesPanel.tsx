import { useState, useEffect, useMemo, useRef } from 'react';
import { useMetaStore } from '../../store/metaStore';
import { fuzzyScoreName } from '../../utils/nameSearch';
import { useToastStore } from '../../store/toastStore';
import type { CharacterTemplate } from '../../types';
import { AttributeTable } from '../character/AttributeTable';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { InputDialog } from '../common/InputDialog';
import { Icon } from '../common/Icon';
import { ImageLibraryPicker, type PickedLibraryImage } from '../common/ImageLibraryPicker';
import { openImageLightbox } from '../../store/lightboxStore';
import { EmptyHint, parseBatchEntries } from './shared';
import { VariantGroupHeader } from '../character/VariantCategoryInput';
import { VariantCategoryDialog } from '../character/VariantCategoryDialog';
import { useMarqueeSelection, MarqueeOverlay } from '../common/useMarqueeSelection';
import {
  collectVariantCategories,
  findSiblingVariantIndex,
  groupVariantsByCategory,
  splitVariantBatchText,
} from '../../utils/variantGroups';

// ============================================================
// 人物模板
// ============================================================

export function CharacterTemplatesPanel({ onSelectionChange }: { onSelectionChange?: (ids: string[]) => void } = {}) {
  const templates = useMetaStore((s) => s.characterTemplates);
  const create = useMetaStore((s) => s.createCharacterTemplate);
  const update = useMetaStore((s) => s.updateCharacterTemplate);
  const remove = useMetaStore((s) => s.deleteCharacterTemplate);
  const batchRemove = useMetaStore((s) => s.batchDeleteCharacterTemplates);
  const reorder = useMetaStore((s) => s.reorderCharacterTemplates);

  const [editing, setEditing] = useState<CharacterTemplate | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string } | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [pendingBatchDelete, setPendingBatchDelete] = useState<{ ids: string[]; names: string[] } | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');


  const filteredTemplates = useMemo(() => {
    const kw = searchQuery.trim();
    if (!kw) return templates;
    return templates
      .map((t) => ({ t, score: fuzzyScoreName(t.name || '', kw) }))
      .filter((x) => x.score >= 0)
      .sort((a, b) => b.score - a.score || a.t.name.localeCompare(b.t.name))
      .map((x) => x.t);
  }, [templates, searchQuery]);
  const searching = searchQuery.trim().length > 0;

  const { rect: marqueeRect, containerRef: templatesGridRef } = useMarqueeSelection<HTMLDivElement>({
    enabled: filteredTemplates.length > 0,
    allowFromItem: true,
    onMarquee: (ids, additive) => {
      setSelectedIds((prev) => (additive ? [...new Set([...prev, ...ids])] : ids));
    },
  });

  // 选中状态变化时通知父组件（用于导出模板功能）
  useEffect(() => {
    onSelectionChange?.(selectedIds);
  }, [selectedIds, onSelectionChange]);

  const allSelectableSelected =
    filteredTemplates.length > 0 && filteredTemplates.every((t) => selectedIds.includes(t.id));

  const toggleSelectAll = () => {
    if (allSelectableSelected) {
      const visibleIds = new Set(filteredTemplates.map((t) => t.id));
      setSelectedIds((prev) => prev.filter((id) => !visibleIds.has(id)));
    } else {
      setSelectedIds((prev) => [...new Set([...prev, ...filteredTemplates.map((t) => t.id)])]);
    }
  };

  const toggleSelect = (id: string, sel: boolean) => {
    setSelectedIds((prev) => (sel ? [...new Set([...prev, id])] : prev.filter((x) => x !== id)));
  };

  const handleBatchDelete = async () => {
    if (!pendingBatchDelete) return;
    const target = pendingBatchDelete;
    setPendingBatchDelete(null);
    try {
      const res = await batchRemove(target.ids);
      useToastStore.getState().showToast(`已删除 ${res.deleted} 个模板`, 'success');
      setSelectedIds((prev) => prev.filter((id) => !target.ids.includes(id)));
    } catch (err) {
      useToastStore.getState().showToast((err as Error).message, 'error');
    }
  };

  const handleCreate = async () => {
    const id = await create({ name: '新人物模板' });
    const t = useMetaStore.getState().characterTemplates.find((x) => x.id === id);
    if (t) setEditing(t);
  };

  const handleDrop = (dropTargetId: string) => {
    if (!dragId || dragId === dropTargetId) {
      setDragId(null);
      setDragOverId(null);
      return;
    }
    const ids = templates.map((t) => t.id);
    const fromIdx = ids.indexOf(dragId);
    const toIdx = ids.indexOf(dropTargetId);
    if (fromIdx < 0 || toIdx < 0) {
      setDragId(null);
      setDragOverId(null);
      return;
    }
    const next = ids.slice();
    next.splice(fromIdx, 1);
    next.splice(toIdx, 0, dragId);
    reorder(next);
    setDragId(null);
    setDragOverId(null);
  };

  return (
    <div>
      <div className="flex justify-between items-center mb-4">
        <div className="text-[var(--text-secondary)] text-sm flex items-center gap-3">
          <span>
            共 {templates.length} 个人物模板
            {searching ? `（匹配 ${filteredTemplates.length} 个）` : ''}
          </span>
          {selectedIds.length > 0 && (
            <span className="text-[var(--accent)]">已选 {selectedIds.length} 项</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {templates.length > 0 && (
            <button
              onClick={toggleSelectAll}
              className="bg-transparent text-[var(--text-secondary)] border border-[color:var(--border-color)] px-3 py-1.5 text-sm rounded-md transition-colors"
            >
              {allSelectableSelected ? '取消全选' : '全选'}
            </button>
          )}
          {selectedIds.length > 0 && (
            <button
              onClick={() => {
                const names = templates.filter((t) => selectedIds.includes(t.id)).map((t) => t.name);
                setPendingBatchDelete({ ids: [...selectedIds], names });
              }}
              className="bg-[var(--danger)] text-[var(--text-on-danger)] border border-[color:var(--danger)] px-3 py-1.5 text-sm rounded-md transition-colors"
            >
              批量删除 ({selectedIds.length})
            </button>
          )}
          <button
            onClick={handleCreate}
            className="bg-[var(--accent-bg)] text-[var(--accent)] border border-[color:var(--accent)] px-4 py-1.5 text-sm rounded-md transition-colors"
          >
            + 新建模板
          </button>
        </div>
      </div>

      {templates.length > 0 && (
        <div
          className="mb-3 flex items-center gap-2 px-3 py-1.5"
          style={{
            background: 'var(--an-card)',
            border: '2px solid var(--an-ink)',
            borderRadius: 'var(--an-radius-sm)',
          }}
        >
          <Icon name="search" size={14} />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="按名称搜索人物模板"
            className="flex-1 min-w-0 bg-transparent text-[13px] outline-none text-[var(--text-primary)]"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="text-[var(--text-secondary)] text-[12px] shrink-0"
              aria-label="清空搜索"
            >
              ✕
            </button>
          )}
        </div>
      )}

      {templates.length === 0 ? (
        <EmptyHint
          title="还没有人物模板"
          desc="点击「新建模板」创建，模板可被任意作品导入为新角色。"
        />
      ) : filteredTemplates.length === 0 ? (
        <EmptyHint
          title="没有匹配的人物模板"
          desc="换个名称关键词试试，或清空搜索查看全部模板。"
        />
      ) : (
        <div ref={templatesGridRef} className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {filteredTemplates.map((t) => (
            <CharacterTemplateCard
              key={t.id}
              template={t}
              selected={selectedIds.includes(t.id)}
              isDragOver={dragOverId === t.id && dragId !== t.id}
              onSelectChange={(sel) => toggleSelect(t.id, sel)}
              onEdit={() => setEditing(t)}
              onDelete={() => {
                setPendingDelete({ id: t.id, name: t.name });
              }}
              onDragStart={() => setDragId(t.id)}
              onDragOver={(e) => {
                e.preventDefault();
                if (dragId && dragId !== t.id) setDragOverId(t.id);
              }}
              onDragEnd={() => {
                setDragId(null);
                setDragOverId(null);
              }}
              onDrop={() => handleDrop(t.id)}
            />
          ))}
        </div>
      )}

      {editing && (
        <CharacterTemplateEditor
          template={editing}
          onClose={() => setEditing(null)}
          onSave={(patch) => {
            update(editing.id, patch);
            setEditing(null);
          }}
        />
      )}

      <MarqueeOverlay rect={marqueeRect} />

      {pendingDelete && (
        <ConfirmDialog
          open={true}
          title="删除确认"
          message={`确定删除模板「${pendingDelete.name}」？此操作不可撤销。`}
          danger
          onConfirm={() => {
            remove(pendingDelete.id);
            useToastStore.getState().showToast('模板已删除', 'success');
            setPendingDelete(null);
          }}
          onCancel={() => setPendingDelete(null)}
        />
      )}

      {pendingBatchDelete && (
        <ConfirmDialog
          open={true}
          title="批量删除确认"
          message={`确定删除以下 ${pendingBatchDelete.ids.length} 个模板？${pendingBatchDelete.ids.length <= 5 ? `\n• ${pendingBatchDelete.names.join('\n• ')}` : ''}\n此操作不可撤销。`}
          danger
          onConfirm={handleBatchDelete}
          onCancel={() => setPendingBatchDelete(null)}
        />
      )}
    </div>
  );
}

function CharacterTemplateCard({
  template,
  selected,
  isDragOver,
  onSelectChange,
  onEdit,
  onDelete,
  onDragStart,
  onDragOver,
  onDragEnd,
  onDrop,
}: {
  template: CharacterTemplate;
  selected: boolean;
  isDragOver?: boolean;
  onSelectChange: (sel: boolean) => void;
  onEdit: () => void;
  onDelete: () => void;
  onDragStart?: () => void;
  onDragOver?: (e: React.DragEvent) => void;
  onDragEnd?: () => void;
  onDrop?: () => void;
}) {
  const isDraggable = !!onDragStart;
  return (
    <div
      data-marquee-item="1"
      data-marquee-id={template.id}
      onDragOver={isDraggable ? onDragOver : undefined}
      onDrop={isDraggable ? onDrop : undefined}
      className="rounded-[16px] p-4 relative transition-transform hover:-translate-y-0.5 hover:-rotate-[0.6deg] select-none"
      style={{
        background: selected ? 'var(--an-pink-soft)' : 'var(--an-card)',
        border: `2px solid ${isDragOver ? 'var(--an-mint)' : selected ? 'var(--an-pink)' : 'var(--an-ink)'}`,
        boxShadow: '0 4px 0 var(--an-ink)',
      }}
    >
      {/* 多选复选框（左上角） */}
      <label
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        className="absolute top-[8px] left-[8px] cursor-pointer leading-[0]"
        title="勾选以加入批量删除"
      >
        <input
          type="checkbox"
          checked={selected}
          onChange={(e) => onSelectChange(e.target.checked)}
          onDragStart={(e) => e.preventDefault()}
          className="w-[16px] h-[16px] cursor-pointer"
        />
      </label>
      {/* 拖动 handle */}
      {isDraggable && (
        <span
          data-marquee-ignore="1"
          draggable
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onDragStart={(e) => {
            e.stopPropagation();
            onDragStart?.();
          }}
          onDragEnd={(e) => {
            e.stopPropagation();
            onDragEnd?.();
          }}
          className="absolute top-[8px] left-[28px] cursor-grab text-[var(--text-secondary)] text-[12px] select-none"
          title="按住拖动以重排序"
        >
          ⋮⋮
        </span>
      )}

      <div className="flex items-center gap-3" style={{ paddingLeft: isDraggable ? 48 : 24 }}>
        <div
          className="w-12 h-12 rounded-full overflow-hidden flex-shrink-0"
          style={{ background: 'var(--an-lilac-soft)', border: '2px solid var(--an-ink)' }}
        >
          {template.avatar ? (
            <img
              src={template.avatar}
              className="w-full h-full object-cover cursor-zoom-in"
              draggable={false}
              alt=""
              title="双击放大查看"
              onDoubleClick={(e) => {
                e.stopPropagation();
                openImageLightbox(template.avatar || '', template.name);
              }}
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).style.display = 'none';
              }}
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-sm font-bold" style={{ color: 'var(--an-ink)' }}>
              {(template.name || '?').slice(0, 1)}
            </div>
          )}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <div className="font-bold truncate" style={{ color: 'var(--an-ink)', fontFamily: 'var(--an-font-display)' }}>
              {template.name}
            </div>
          </div>
          <div className="text-xs truncate" style={{ color: 'var(--an-ink-soft)' }}>
            {/* 预览用合并后的「性格特征 / 备注」 */}
            {[template.personality, template.notes].filter((s) => s && String(s).trim()).join(' · ') ||
              '（无性格描述）'}
          </div>
        </div>
      </div>
      <div className="mt-3 text-[11px]" style={{ color: 'var(--an-ink-faint)' }}>
        更新于 {new Date(template.updated_at).toLocaleString()}
      </div>
      <div className="mt-3 flex justify-end gap-2">
        <button
          onClick={onEdit}
          className="text-xs px-3 py-1 font-semibold transition-transform hover:-translate-y-[1px]"
          style={{ background: 'var(--an-mint-soft)', color: 'var(--an-ink)', border: '2px solid var(--an-ink)', borderRadius: 999, boxShadow: '0 2px 0 var(--an-ink)' }}
        >
          编辑
        </button>
        <button
          onClick={onDelete}
          className="text-xs px-3 py-1 font-semibold transition-transform hover:-translate-y-[1px]"
          style={{ background: 'var(--an-pink-soft)', color: '#8a1f43', border: '2px solid var(--an-ink)', borderRadius: 999, boxShadow: '0 2px 0 var(--an-ink)' }}
        >
          删除
        </button>
      </div>
    </div>
  );
}

function CharacterTemplateEditor({
  template,
  onClose,
  onSave,
}: {
  template: CharacterTemplate;
  onClose: () => void;
  onSave: (patch: Partial<Pick<CharacterTemplate, 'name' | 'avatar' | 'personality' | 'attributes' | 'notes' | 'variants'>>) => void;
}) {
  const [name, setName] = useState(template.name);
  const [avatar, setAvatar] = useState(template.avatar || '');
  const [personality, setPersonality] = useState(template.personality || '');
  const [notes, setNotes] = useState(template.notes || '');
  /**
   * 实时维护模板的属性（用户在 AttributeTable 里编辑时同步更新，save 时使用）。
   * 不再与外部 attrTypes state 同步，根除属性失焦 bug（参考 2026-06-17 失焦修复）。
   */
  const [liveAttributes, setLiveAttributes] = useState<Record<string, string>>(
    () => {
      // 兼容历史 number 值：统一转为 string
      const raw = template.attributes || {};
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw)) out[k] = String(v);
      return out;
    },
  );

  const [variants, setVariants] = useState<{ id: string; name: string; url: string; category?: string }[]>(
    (template.variants || []).map((v) => ({
      id: v.id || crypto.randomUUID(),
      name: v.name,
      url: v.url,
      category: v.category,
    }))
  );
  const [newVariantName, setNewVariantName] = useState('');
  const [newVariantUrl, setNewVariantUrl] = useState('');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [selectedVariantIds, setSelectedVariantIds] = useState<string[]>([]);
  const [categoryDialogOpen, setCategoryDialogOpen] = useState(false);
  const [pendingVariantCategory, setPendingVariantCategory] = useState<string | null>(null);
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);
  const [variantPickerOpen, setVariantPickerOpen] = useState(false);
  const [pendingDeleteVariant, setPendingDeleteVariant] = useState<number | null>(null);
  const [pendingDeleteTemplate, setPendingDeleteTemplate] = useState(false);
  const [batchAttrOpen, setBatchAttrOpen] = useState(false);
  const [batchVariantOpen, setBatchVariantOpen] = useState(false);

  const variantGroups = useMemo(() => groupVariantsByCategory(variants), [variants]);
  const variantCategories = useMemo(() => collectVariantCategories(variants), [variants]);
  const allGroupsCollapsed =
    variantGroups.length > 0 && variantGroups.every((g) => !!collapsedGroups[g.key]);
  const toggleAllGroups = () => {
    if (allGroupsCollapsed) setCollapsedGroups({});
    else setCollapsedGroups(Object.fromEntries(variantGroups.map((g) => [g.key, true])));
  };

  const toggleVariantSelect = (id: string) => {
    setSelectedVariantIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const applyVariantCategory = (ids: string[], category: string) => {
    if (ids.length === 0) return;
    const next = category.trim() || undefined;
    const idSet = new Set(ids);
    setVariants((prev) =>
      prev.map((v) => (idSet.has(v.id) ? { ...v, category: next } : v)),
    );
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

  useEffect(() => {
    setName(template.name);
    setAvatar(template.avatar || '');
    setPersonality(template.personality || '');
    setNotes(template.notes || '');
    // attributes 允许 number，UI 统一按 string 编辑
    setLiveAttributes(
      Object.fromEntries(
        Object.entries(template.attributes || {}).map(([k, v]) => [k, String(v)]),
      ),
    );
    setVariants(
      (template.variants || []).map((v) => ({
        id: v.id || crypto.randomUUID(),
        name: v.name,
        url: v.url,
        category: v.category,
      })),
    );
    setCollapsedGroups({});
    setSelectedVariantIds([]);
    setPendingVariantCategory(null);
  }, [template.id]);

  const handleAddVariant = () => {
    const url = newVariantUrl.trim();
    if (!url) return;
    const vname = newVariantName.trim() || `差分 ${variants.length + 1}`;
    setVariants([...variants, { id: crypto.randomUUID(), name: vname, url }]);
    setNewVariantName('');
    setNewVariantUrl('');
  };

  /** 从资源库选择头像（单选 URL 图片） */
  const handlePickAvatar = (images: PickedLibraryImage[]) => {
    const picked = images[0];
    if (!picked) return;
    setAvatar(picked.url);
    useToastStore.getState().showToast('已选择头像', 'success');
  };

  /** 从资源库多选 URL 图片，批量导入为差分（名称取图片名） */
  const handlePickVariants = (images: PickedLibraryImage[]) => {
    if (images.length === 0) return;
    setVariants([
      ...variants,
      ...images.map((img) => ({ id: crypto.randomUUID(), name: img.name, url: img.url })),
    ]);
    useToastStore.getState().showToast(`已从资源库导入 ${images.length} 个差分`, 'success');
  };

  const updateVariant = (
    index: number,
    updates: { name?: string; url?: string; category?: string },
  ) => {
    const next = [...variants];
    next[index] = { ...next[index], ...updates };
    setVariants(next);
  };

  const deleteVariant = (index: number) => {
    setPendingDeleteVariant(index);
  };

  const moveVariant = (index: number, dir: -1 | 1) => {
    const list = [...variants];
    const j = findSiblingVariantIndex(list, index, dir);
    if (j < 0) return;
    [list[index], list[j]] = [list[j], list[index]];
    setVariants(list);
  };

  const handleAttrChange = (next: Record<string, string>) => {
    setLiveAttributes(next);
  };

  /** 批量添加属性：解析"key:value"多行/逗号分隔输入，合并到 liveAttributes（统一存为 string） */
  const handleBatchAddAttributes = (text: string) => {
    const entries = parseBatchEntries(text);
    if (entries.length === 0) {
      useToastStore.getState().showToast('没有解析到有效属性', 'warning');
      setBatchAttrOpen(false);
      return;
    }
    const merged: Record<string, string> = { ...liveAttributes };
    for (const { key, value } of entries) {
      merged[key] = value;  // 统一存为 string（不再做 number 转换）
    }
    setLiveAttributes(merged);
    useToastStore.getState().showToast(`已批量添加 ${entries.length} 条属性`, 'success');
    setBatchAttrOpen(false);
  };

  /** 批量添加差分：支持「分类|名称|URL」「名称|URL」以及旧的「名称:URL」多行输入 */
  const handleBatchAddVariants = (text: string) => {
    const { pipeEntries, legacyText } = splitVariantBatchText(text);
    const legacyEntries = parseBatchEntries(legacyText);
    if (pipeEntries.length === 0 && legacyEntries.length === 0) {
      useToastStore.getState().showToast('没有解析到有效差分', 'warning');
      setBatchVariantOpen(false);
      return;
    }
    const urlRe = /^https?:\/\//i;
    const accepted: { id: string; name: string; url: string; category?: string }[] = [];
    const skipped: string[] = [];
    for (const entry of pipeEntries) {
      if (!urlRe.test(entry.url)) {
        skipped.push(entry.name || entry.url || '(空)');
        continue;
      }
      accepted.push({
        id: crypto.randomUUID(),
        name: entry.name,
        url: entry.url,
        category: entry.category,
      });
    }
    for (const { key, value } of legacyEntries) {
      if (!urlRe.test(value)) {
        skipped.push(key);
        continue;
      }
      accepted.push({ id: crypto.randomUUID(), name: key, url: value });
    }
    if (accepted.length > 0) {
      setVariants([...variants, ...accepted]);
      useToastStore.getState().showToast(`已批量添加 ${accepted.length} 条差分`, 'success');
    }
    if (skipped.length > 0) {
      const preview = skipped.slice(0, 3).join('、');
      const more = skipped.length > 3 ? ` 等 ${skipped.length} 条` : '';
      useToastStore
        .getState()
        .showToast(`已跳过 ${preview}${more}（URL 必须以 http:// 或 https:// 开头）`, 'warning');
    }
    setBatchVariantOpen(false);
  };

  const save = () => {
    const trimmed = name.trim();
    if (!trimmed) {
      useToastStore.getState().showToast('姓名不能为空', 'error');
      return;
    }
    onSave({
      name: trimmed,
      avatar: avatar.trim(),
      personality,
      notes,
      attributes: liveAttributes,
      variants: variants.map((v, idx) => ({
        id: v.id,
        name: v.name,
        url: v.url,
        category: v.category?.trim() || undefined,
        character_id: template.id,
        order_index: idx,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })),
    });
  };

  // 性格描述与备注合并为一个描述框：首行 = 性格特征，其余 = 备注（与编辑界面人物角色模块一致）
  const mergedProfile = [personality, notes].filter((s) => s && s.trim()).join('\n');
  const applyMergedProfile = (text: string) => {
    const lines = text.split('\n');
    setPersonality((lines[0] ?? '').trim());
    setNotes(lines.slice(1).join('\n').replace(/^\n+/, ''));
  };

  return (
    <div className="fixed inset-0 z-[9000] flex items-center justify-center" style={{ background: 'rgba(64,50,92,0.42)', backdropFilter: 'blur(3px)' }}>
      <div
        className="w-[90%] max-w-[720px] max-h-[90vh] overflow-hidden flex flex-col"
        style={{
          background: 'var(--an-card)',
          color: 'var(--an-ink)',
          border: 'var(--an-line)',
          borderRadius: 'var(--an-radius-lg)',
          boxShadow: 'var(--an-shadow-pop-lg), var(--an-shadow-soft)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center justify-between px-4 py-3 shrink-0 sticky top-0 z-10"
          style={{ background: 'var(--an-pink-soft)', borderBottom: 'var(--an-line)' }}
        >
          <div className="flex items-center gap-3">
            <div className="text-sm font-bold inline-flex items-center gap-1.5" style={{ fontFamily: 'var(--an-font-display)', color: 'var(--an-ink)' }}><Icon name="pen" size={14} /> 编辑人物模板</div>
          </div>
          <button aria-label="关闭"
            onClick={onClose}
            className="an-btn an-btn--sm w-8 h-8 !p-0 flex items-center justify-center"
            title="关闭"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="p-3.5 space-y-3 flex-1 min-h-0 overflow-y-auto">
          <div className="an-panel-card space-y-2.5">
          <div className="flex gap-3 items-start">
            <div className="flex flex-col items-center gap-1.5">
              <div
                className="overflow-hidden flex items-center justify-center text-3xl"
                style={{
                  width: 76,
                  height: 76,
                  borderRadius: 18,
                  background: 'var(--an-card)',
                  border: '1.5px solid var(--an-ink-faint)',
                }}
              >
                {avatar ? (
                  <img
                    src={avatar}
                    alt="avatar"
                    className="w-full h-full object-cover cursor-zoom-in"
                    title="双击放大查看"
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      openImageLightbox(avatar, name);
                    }}
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).style.display = 'none';
                    }}
                  />
                ) : (
                  <span className="text-[var(--text-secondary)] flex items-center justify-center">{name?.slice(0, 1) || <Icon name="user" size={36} />}</span>
                )}
              </div>

              <button
                className="an-chip"
                onClick={() => setAvatarPickerOpen(true)}
                title="从资源库的 URL 图片中选择头像"
              >
                从资源库选择
              </button>
              {avatar && (
                <button
                  onClick={() => setAvatar('')}
                  className="text-[11px] transition-colors text-[var(--an-ink-soft)] hover:text-[var(--danger)]"
                >
                  清除头像
                </button>
              )}
            </div>

            <div className="flex-1 min-w-0 space-y-2">
              <div>
                <label className="an-field-label">姓名 *</label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="角色姓名"
                  className="an-input !text-[13px]"
                />
              </div>
              <div>
                <label className="an-field-label">头像 URL（可选）</label>
                <input
                  value={avatar}
                  onChange={(e) => setAvatar(e.target.value)}
                  placeholder="图片 URL / 本地路径"
                  className="an-input"
                />
              </div>
            </div>
          </div>

          {/* 性格特征与备注合并为一个描述框（与编辑界面人物角色模块一致） */}
          <div>
            <label className="an-field-label">性格特征 / 备注</label>
            <textarea
              value={mergedProfile}
              onChange={(e) => applyMergedProfile(e.target.value)}
              placeholder="首行写性格特征（如：开朗活泼、内心坚强），换行后写背景 / 外貌 / 技能等其他备注"
              rows={4}
              className="an-textarea"
            />
          </div>
          </div>

          <div className="an-panel-card">
            <div className="flex items-center gap-1.5 mb-1.5">
              <label className="an-field-label !mb-0">属性表</label>
              <span className="text-[10.5px] text-[var(--text-muted)]">
                {Object.keys(liveAttributes || {}).length} 项
              </span>
              <button
                onClick={() => setBatchAttrOpen(true)}
                className="an-chip ml-auto"
                title="批量添加属性，每行格式：属性名:属性值"
              >
                批量添加
              </button>
            </div>
            <AttributeTable
              attributes={liveAttributes}
              onChange={handleAttrChange}
            />
          </div>

          {/* 差分管理 */}
          <div className="an-panel-card">
            <div className="flex items-center gap-1.5 mb-1.5">
              <label className="an-field-label !mb-0">人物差分</label>
              <span className="text-[10.5px] text-[var(--text-muted)]">
                共 {variants.length} 个
              </span>
              <div className="ml-auto flex items-center gap-1">
                <button
                  onClick={() => setCategoryDialogOpen(true)}
                  className="an-chip"
                  title="输入分类名，然后勾选差分放入该分类"
                >
                  分类
                </button>
                {variants.length > 0 && (
                  <button
                    onClick={toggleAllGroups}
                    className="an-chip"
                    title="折叠全部差分分类 / 展开全部差分分类"
                  >
                    {allGroupsCollapsed ? '展开' : '折叠'}
                  </button>
                )}
                <button
                  onClick={() => setBatchVariantOpen(true)}
                  className="an-chip"
                  title="批量添加差分，每行格式：分类|名称|图片URL 或 名称:图片URL"
                >
                  批量添加
                </button>
                <button
                  onClick={() => setVariantPickerOpen(true)}
                  className="an-chip"
                  title="从资源库多选 URL 图片，差分名自动取图片名"
                >
                  <Icon name="folder" size={12} />
                  资源库多选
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

            {variants.length === 0 && (
              <div className="an-empty-box mb-1.5">
                暂无差分（表情 / 姿势 / 服饰等图片变体）
              </div>
            )}

            {/* 现有差分列表：按分类分组，可折叠收拢 */}
            <div className="space-y-1.5 mb-2">
              {variantGroups.map((group) => {
                const collapsed =
                  pendingVariantCategory === null && !!collapsedGroups[group.key];
                return (
                  <div key={group.key} className="space-y-1">
                    <VariantGroupHeader
                      label={group.label}
                      count={group.items.length}
                      collapsed={collapsed}
                      onToggle={() =>
                        setCollapsedGroups((prev) => ({
                          ...prev,
                          [group.key]: !prev[group.key],
                        }))
                      }
                    />
                    {!collapsed &&
                      group.items.map(({ variant: v, index: idx }) => {
                        const hasPrev = findSiblingVariantIndex(variants, idx, -1) >= 0;
                        const hasNext = findSiblingVariantIndex(variants, idx, 1) >= 0;
                        return (
                          <div
                            key={v.id}
                            className="flex items-center gap-1.5 px-1.5 py-1"
                            style={{ background: 'var(--an-card)', border: '1px solid var(--an-ink-faint)', borderRadius: 10 }}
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
                                draggable={false}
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
                                className="text-[var(--text-muted)] img-fallback absolute inset-0 hidden items-center justify-center text-[11px] font-semibold"
                              >
                                {(v.name || '?').charAt(0)}
                              </div>
                            </div>
                            <input
                              value={v.name}
                              onChange={(e) => updateVariant(idx, { name: e.target.value })}
                              placeholder="差分名称"
                              className="an-input flex-1 min-w-0 !py-1 !text-[11.5px]"
                            />
                            <input
                              value={v.url}
                              onChange={(e) => updateVariant(idx, { url: e.target.value })}
                              placeholder="图片 URL"
                              className="an-input flex-1 min-w-0 !py-1 !text-[11.5px]"
                            />
                            <button
                              onClick={() => moveVariant(idx, -1)}
                              disabled={!hasPrev}
                              className="text-[11px] min-w-[28px] min-h-[28px] inline-flex items-center justify-center px-1.5 rounded disabled:opacity-30 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] active:scale-90"
                              title="在同分类内上移"
                            >
                              ↑
                            </button>
                            <button
                              onClick={() => moveVariant(idx, 1)}
                              disabled={!hasNext}
                              className="text-[11px] min-w-[28px] min-h-[28px] inline-flex items-center justify-center px-1.5 rounded disabled:opacity-30 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] active:scale-90"
                              title="在同分类内下移"
                            >
                              ↓
                            </button>
                            <button aria-label="删除"
                              onClick={() => deleteVariant(idx)}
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

            {/* 添加新差分：输入与操作分两行，避免窄窗口下按钮被裁切 */}
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5">
                <input
                  value={newVariantName}
                  onChange={(e) => setNewVariantName(e.target.value)}
                  placeholder="差分名称（可空）"
                  className="an-input !py-1 !text-[11.5px]"
                  style={{ width: 96, flex: '0 0 auto' }}
                />
                <input
                  value={newVariantUrl}
                  onChange={(e) => setNewVariantUrl(e.target.value)}
                  placeholder="图片 URL，或点上方「资源库多选」批量导入"
                  className="an-input min-w-0 !py-1 !text-[11.5px]"
                  style={{ flex: '1 1 0%', width: 'auto' }}
                />
              </div>
              <div className="flex items-center justify-end gap-1.5">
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
          </div>
        </div>

        <div
          className="flex items-center justify-between px-4 py-2.5 shrink-0"
          style={{ borderTop: '1px solid var(--an-ink-faint)', background: 'var(--an-paper)' }}
        >
          <button
            onClick={() => setPendingDeleteTemplate(true)}
            className="text-[11.5px] px-2.5 py-1 rounded-full transition-colors"
            style={{
              background: 'var(--danger-soft)',
              color: 'var(--danger)',
              border: '1px solid var(--danger)',
            }}
          >
            删除此模板
          </button>
          <div className="flex gap-2">
            <button onClick={onClose} className="an-chip">
              取消
            </button>
            <button onClick={save} className="an-chip is-active">
              保存
            </button>
          </div>
        </div>
      </div>

      {pendingDeleteVariant !== null && (
        <ConfirmDialog
          open={true}
          title="删除确认"
          message={`确定删除差分"${variants[pendingDeleteVariant].name}"？`}
          danger
          onConfirm={() => {
            setVariants(variants.filter((_, i) => i !== pendingDeleteVariant));
            setPendingDeleteVariant(null);
          }}
          onCancel={() => setPendingDeleteVariant(null)}
        />
      )}

      {pendingDeleteTemplate && (
        <ConfirmDialog
          open={true}
          title="删除确认"
          message={`确定删除模板"${template.name}"？此操作不可撤销。`}
          danger
          onConfirm={() => {
            useMetaStore.getState().deleteCharacterTemplate(template.id);
            useToastStore.getState().showToast('模板已删除', 'success');
            setPendingDeleteTemplate(false);
            onClose();
          }}
          onCancel={() => setPendingDeleteTemplate(false)}
        />
      )}

      <InputDialog
        open={batchAttrOpen}
        title="批量添加属性"
        placeholder={'每行一条，格式：属性名:属性值\n示例：\nHP:100\nMP:50\n好感度:80'}
        multiline
        rows={6}
        onConfirm={handleBatchAddAttributes}
        onCancel={() => setBatchAttrOpen(false)}
      />

      <VariantCategoryDialog
        open={categoryDialogOpen}
        categories={variantCategories}
        selectedCount={selectedVariantIds.length}
        onConfirm={handleCategoryDialogConfirm}
        onClose={() => setCategoryDialogOpen(false)}
      />

      <InputDialog
        open={batchVariantOpen}
        title="批量添加差分"
        placeholder="每行一条，格式：分类|名称|图片URL 或 名称:图片URL&#10;示例：&#10;表情|微笑|https://example.com/smile.png&#10;哭泣:https://example.com/cry.png"
        multiline
        rows={10}
        maxLength={10000}
        onConfirm={handleBatchAddVariants}
        onCancel={() => setBatchVariantOpen(false)}
      />

      {/* 资源库选图：头像单选 / 差分多选 */}
      <ImageLibraryPicker
        open={avatarPickerOpen}
        title="选择模板头像（资源库 URL 图片）"
        onPick={handlePickAvatar}
        onClose={() => setAvatarPickerOpen(false)}
      />
      <ImageLibraryPicker
        open={variantPickerOpen}
        multiple
        title="选择差分图片（资源库 URL 图片，可多选）"
        excludeUrls={variants.map((v) => v.url).filter(Boolean)}
        onPick={handlePickVariants}
        onClose={() => setVariantPickerOpen(false)}
      />
    </div>
  );
}
