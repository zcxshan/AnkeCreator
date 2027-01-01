import { useEffect, useMemo, useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { Character } from '../../types';
import { useMetaStore } from '../../store/metaStore';
import { useStoryStore } from '../../store/storyStore';
import { CharacterCard } from './CharacterCard';
import { AttributeTable } from './AttributeTable';
import type { RichTextEditorCommands } from '../../editor/tiptap/TiptapEditorPane';
import { NGA_DEFAULT_IMAGE_SIZE } from '../../types';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { Icon } from '../common/Icon';
import { InputDialog } from '../common/InputDialog';
import { ImageLibraryPicker, type PickedLibraryImage } from '../common/ImageLibraryPicker';
import { useToastStore } from '../../store/toastStore';
import { VariantGroupHeader } from './VariantCategoryInput';
import { VariantCategoryDialog } from './VariantCategoryDialog';
import { AttributeCopyDialog } from './AttributeCopyDialog';
import { useMarqueeSelection, MarqueeOverlay } from '../common/useMarqueeSelection';
import {
  collectVariantCategories,
  findSiblingVariantIndex,
  groupVariantsByCategory,
  splitVariantBatchText,
} from '../../utils/variantGroups';

export function CharacterPanel({
  richTextEditorCommandsRef,
}: {
  richTextEditorCommandsRef?: React.MutableRefObject<RichTextEditorCommands | null>;
}) {
  const activeStoryId = useStoryStore((s) => s.activeStoryId);
  const characters = useMetaStore((s) => s.characters);
  const createCharacter = useMetaStore((s) => s.createCharacter);
  const deleteCharacter = useMetaStore((s) => s.deleteCharacter);
  const setEditingCharacter = useMetaStore((s) => s.setEditingCharacter);
  const editingCharacterId = useMetaStore((s) => s.editingCharacterId);
  const showEditor = useMetaStore((s) => s.showCharacterEditor);
  const toggleCharacterEditor = useMetaStore((s) => s.toggleCharacterEditor);
  const reorderCharacters = useMetaStore((s) => s.reorderCharacters);

  const editing = characters.find((c) => c.id === editingCharacterId) ?? null;
  const [pendingDeleteCharacter, setPendingDeleteCharacter] = useState<{ id: string; name: string } | null>(null);

  // 多选 + 拖动状态
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [pendingBatchDelete, setPendingBatchDelete] = useState<{
    ids: string[];
    names: string[];
  } | null>(null);

  // 按 story 过滤 + order_index 排序（编辑中的项保留在列表，用 isActive 高亮）
  const filtered = activeStoryId
    ? characters
        .filter((c) => c.story_id === activeStoryId)
        .slice()
        .sort((a, b) => (a.order_index || 0) - (b.order_index || 0))
    : [];

  const { rect: marqueeRect, containerRef: charGridRef } = useMarqueeSelection<HTMLDivElement>({
    enabled: filtered.length > 0,
    allowFromItem: true,
    onMarquee: (ids, additive) => {
      setSelectedIds((prev) => {
        const next = additive ? new Set(prev) : new Set<string>();
        ids.forEach((id) => next.add(id));
        return next;
      });
    },
  });

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAll = () => {
    setSelectedIds(new Set(filtered.map((c) => c.id)));
  };

  const clearSelection = () => setSelectedIds(new Set());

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
    setSelectedIds(new Set());
  };

  const handleDrop = (dropTargetId: string) => {
    if (!dragId || !activeStoryId || dragId === dropTargetId) {
      setDragId(null);
      setDragOverId(null);
      return;
    }
    const ids = filtered.map((c) => c.id);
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
    reorderCharacters(activeStoryId, next);
    setDragId(null);
    setDragOverId(null);
  };

  return (
    <div className="bg-[var(--bg-base)] text-[var(--text-primary)] flex-1 flex flex-col overflow-hidden">
      <div
        className="bg-[var(--bg-sidebar)] border-b border-b-[color:var(--border-color)] flex items-center justify-between px-4 py-2"
      >
        <div className="text-[var(--text-primary)] flex items-center gap-1.5 text-sm font-semibold"><Icon name="user" size={14} /> 人物角色</div>
        <div className="flex items-center gap-1">
          {selectedIds.size > 0 ? (
            <>
              <span className="text-[var(--text-secondary)] text-[12px]">
                已选 {selectedIds.size}
              </span>
              <button
                onClick={() => {
                  const names = filtered
                    .filter((c) => selectedIds.has(c.id))
                    .map((c) => c.name);
                  setPendingBatchDelete({ ids: Array.from(selectedIds), names });
                }}
                className="bg-[var(--danger)] text-[var(--text-on-danger)] text-xs px-2 py-1 rounded"
                title="删除所选"
              >
                <span className="inline-flex items-center gap-1"><Icon name="trash" size={12} /> 批量删除</span>
              </button>
              <button
                onClick={clearSelection}
                className="bg-[var(--bg-card)] text-[var(--text-primary)] border border-[color:var(--border-color)] text-xs px-2 py-1 rounded"
              >
                取消
              </button>
            </>
          ) : (
            <>
              {filtered.length > 0 && (
                <button
                  onClick={selectAll}
                  className="bg-[var(--bg-card)] text-[var(--text-primary)] border border-[color:var(--border-color)] text-xs px-2 py-1 rounded"
                  title="全选"
                >
                  全选
                </button>
              )}
              <ImportCharacterTemplateButton />
              <button
                onClick={() => activeStoryId && createCharacter(activeStoryId)}
                disabled={!activeStoryId}
                className="bg-[var(--success)] text-[var(--text-on-accent)] text-xs px-2 py-1 rounded transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                + 新建角色
              </button>
            </>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        {!activeStoryId && (
          <div className="text-[var(--text-secondary)] text-xs italic py-4 text-center">
            请先选择或创建一个故事
          </div>
        )}
        {activeStoryId && filtered.length === 0 && (
          <div className="text-[var(--text-secondary)] text-xs italic py-4 text-center">
            暂无角色，点击右上角"新建角色"
          </div>
        )}

        <div ref={charGridRef} className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(180px,1fr))] pb-10">
          {filtered.map((ch) => (
            <CharacterCard
              key={ch.id}
              character={ch}
              isActive={ch.id === editingCharacterId}
              selected={selectedIds.has(ch.id)}
              isDragOver={dragOverId === ch.id && dragId !== ch.id}
              onClick={() => setEditingCharacter(ch.id)}
              onEdit={() => setEditingCharacter(ch.id)}
              onDelete={() => {
                setPendingDeleteCharacter({ id: ch.id, name: ch.name });
              }}
              onToggleSelect={() => toggleSelect(ch.id)}
              onDragStart={() => setDragId(ch.id)}
              onDragOver={(e) => {
                e.preventDefault();
                if (dragId && dragId !== ch.id) setDragOverId(ch.id);
              }}
              onDragEnd={() => {
                setDragId(null);
                setDragOverId(null);
              }}
              onDrop={() => handleDrop(ch.id)}
            />
          ))}
        </div>
      </div>

      {showEditor && editing && (
        <CharacterEditorModal
          character={editing}
          onClose={() => toggleCharacterEditor(false)}
          richTextEditorCommandsRef={richTextEditorCommandsRef}
        />
      )}

      {pendingDeleteCharacter && (
        <ConfirmDialog
          open={true}
          title="删除确认"
          message={`确定删除角色"${pendingDeleteCharacter.name}"？此操作不可撤销。`}
          danger
          onConfirm={() => {
            deleteCharacter(pendingDeleteCharacter.id);
            useToastStore.getState().showToast('已删除', 'success');
            setPendingDeleteCharacter(null);
          }}
          onCancel={() => setPendingDeleteCharacter(null)}
        />
      )}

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

/** "从模板导入" 人物（同时供编辑页右侧紧凑人物面板复用） */
export function ImportCharacterTemplateButton() {
  const activeStoryId = useStoryStore((s) => s.activeStoryId);
  const templates = useMetaStore((s) => s.characterTemplates);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const btnRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const [dropdownPos, setDropdownPos] = useState({ top: 0, left: 0 });

  const updatePos = () => {
    if (btnRef.current) {
      const rect = btnRef.current.getBoundingClientRect();
      const dropdownWidth = 320;
      const dropdownMaxHeight = 480;
      let top = rect.bottom + 4;
      let left = rect.left;
      // 视口检测：右侧溢出则左对齐到按钮右边缘
      if (left + dropdownWidth > window.innerWidth - 8) {
        left = Math.max(8, rect.right - dropdownWidth);
      }
      // 下方溢出则向上弹出
      if (top + dropdownMaxHeight > window.innerHeight - 8) {
        top = Math.max(8, rect.top - dropdownMaxHeight - 4);
      }
      setDropdownPos({ top, left });
    }
  };

  useEffect(() => {
    if (!open) return;
    updatePos();
    const handler = (e: MouseEvent) => {
      if (btnRef.current && btnRef.current.contains(e.target as Node)) return;
      if (dropdownRef.current && dropdownRef.current.contains(e.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  const importOne = async (t: { name: string; avatar?: string; personality?: string; attributes?: Record<string, string | number>; notes?: string; variants?: { id: string; name: string; url: string; category?: string }[] }) => {
    if (!activeStoryId) return;
    const state = useMetaStore.getState();
    const baseName = (t.name || '角色').trim();
    let finalName = baseName;
    const existsName = (n: string): boolean => {
      return !!state.characters.find((c) => c.name.toLowerCase() === n.toLowerCase());
    };
    if (existsName(finalName)) {
      let idx = 2;
      while (existsName(`${baseName}(${idx})`)) idx++;
      finalName = `${baseName}(${idx})`;
    }
    const id = await state.createCharacter(activeStoryId, finalName, true);
    state.updateCharacter(id, {
      avatar: t.avatar || '',
      personality: t.personality || '',
      notes: t.notes || '',
      attributes: t.attributes,
    });
    if (t.variants && t.variants.length > 0) {
      for (const v of t.variants) {
        state.addCharacterVariant(id, { name: v.name, url: v.url, category: v.category });
      }
    }
    setOpen(false);
    setSearch('');
  };

  const filtered = search.trim()
    ? templates.filter((t) => t.name.toLowerCase().includes(search.toLowerCase()))
    : templates;

  const renderTemplateItem = (t: { id: string; name: string; avatar?: string; personality?: string }) => (
    <button
      key={t.id}
      onClick={() => importOne(t as any)}
      className="text-[var(--an-ink)] w-full text-left px-3 py-2 rounded-[10px] transition-colors"
      onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--an-pink-soft)' }}
      onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}
    >
      <div className="flex items-center gap-2">
        {t.avatar ? (
          <img src={t.avatar} alt="" className="w-6 h-6 rounded-md object-cover shrink-0"
            onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }} />
        ) : (
          <div className="w-6 h-6 rounded-full shrink-0 flex items-center justify-center text-[12px]"
            style={{ background: 'var(--an-lilac-soft)', color: 'var(--an-ink)', border: '2px solid var(--an-ink)' }}>
            {(t.name || '?').slice(0, 1)}
          </div>
        )}
        <span className="text-[12px] inline-flex items-center gap-1 truncate font-bold">
          <Icon name="folder" size={12} /> {t.name}
        </span>
      </div>
      {t.personality && (
        <div className="mt-0.5 ml-8" style={{
          fontSize: 12,
          color: 'var(--text-secondary)',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          display: '-webkit-box',
          WebkitLineClamp: 2,
          WebkitBoxOrient: 'vertical',
        }}>
          {t.personality.slice(0, 60)}
        </div>
      )}
    </button>
  );

  const dropdownContent = (
    <div
      ref={dropdownRef}
      style={{
        position: 'fixed',
        top: dropdownPos.top,
        left: dropdownPos.left,
        minWidth: 320,
        maxHeight: 'min(480px, calc(100vh - 80px))',
        zIndex: 9999,
        background: 'var(--an-card)',
        border: '2px solid var(--an-ink)',
        borderRadius: 'var(--an-radius-sm)',
        boxShadow: 'var(--an-shadow-pop), var(--an-shadow-soft)',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <div className="px-2 pt-2 pb-1 shrink-0">
        <input
          autoFocus
          placeholder="搜索模板..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full px-2.5 py-1.5 text-xs rounded-full outline-none"
          style={{ background: 'var(--an-paper)', border: '2px solid var(--an-ink)', color: 'var(--an-ink)' }}
        />
      </div>
      {templates.length === 0 ? (
        <div className="text-[var(--text-secondary)] px-3 py-6 text-center">
          <div className="text-2xl mb-2 opacity-40 flex justify-center"><Icon name="folder" size={28} /></div>
          <div className="text-xs">暂无模板，先到首页的「模板库」创建</div>
        </div>
      ) : filtered.length === 0 ? (
        <div className="text-[var(--text-secondary)] px-3 py-6 text-center">
          <div className="text-2xl mb-2 opacity-40 flex justify-center"><Icon name="search" size={28} /></div>
          <div className="text-xs">没有找到匹配的模板</div>
        </div>
      ) : (
        <div className="max-h-[380px] overflow-y-auto pb-1 px-1">
          {filtered.map(renderTemplateItem)}
        </div>
      )}
    </div>
  );

  return (
    <>
      <button
        ref={btnRef}
        onClick={() => { setOpen((v) => !v); setSearch(''); }}
        disabled={!activeStoryId}
        className="text-[12px] px-2 h-8 rounded-full font-semibold transition-transform hover:-translate-y-[1px] disabled:opacity-40 disabled:cursor-not-allowed"
        style={{ background: 'var(--an-mint)', color: '#123a2e', border: '2px solid var(--an-ink)', boxShadow: '0 2px 0 var(--an-ink)' }}
      >
        导入模板
      </button>
      {open && createPortal(dropdownContent, document.body)}
    </>
  );
}

function CharacterEditorModal({
  character,
  onClose,
  richTextEditorCommandsRef,
}: {
  character: Character;
  onClose: () => void;
  richTextEditorCommandsRef?: React.MutableRefObject<RichTextEditorCommands | null>;
}) {
  const activeStoryId = useStoryStore((s) => s.activeStoryId);
  const updateCharacter = useMetaStore((s) => s.updateCharacter);
  const deleteCharacter = useMetaStore((s) => s.deleteCharacter);

  const [name, setName] = useState(character.name);
  const [avatar, setAvatar] = useState(character.avatar || '');
  const [personality, setPersonality] = useState(character.personality || '');
  const [notes, setNotes] = useState(character.notes || '');
  const [pendingDelete, setPendingDelete] = useState(false);
  const [pendingDeleteVariant, setPendingDeleteVariant] = useState<{ id: string; name: string } | null>(null);
  const [batchVariantOpen, setBatchVariantOpen] = useState(false);
  const [batchAttrOpen, setBatchAttrOpen] = useState(false);
  const [copyAttrOpen, setCopyAttrOpen] = useState(false);

  /**
   * 解析批量输入文本。每行以 "key:value" 形式，相邻多对用逗号或换行分隔。
   * 返回 [{key, value}]，自动忽略空行/无效行。
   */
  const parseBatchEntries = (text: string): { key: string; value: string }[] => {
    return text
      .split(/[\n;,，；;]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((line) => {
        const idx = line.indexOf(':');
        if (idx < 0) return null;
        const key = line.slice(0, idx).trim();
        const value = line.slice(idx + 1).trim();
        if (!key) return null;
        return { key, value };
      })
      .filter((x): x is { key: string; value: string } => !!x);
  };

  useEffect(() => {
    setName(character.name);
    setAvatar(character.avatar || '');
    setPersonality(character.personality || '');
    setNotes(character.notes || '');
    setCollapsedGroups({});
    setSelectedVariantIds([]);
    setPendingVariantCategory(null);
  }, [character.id]);

  const addVariant = useMetaStore((s) => s.addCharacterVariant);
  const updateVariant = useMetaStore((s) => s.updateCharacterVariant);
  const deleteVariant = useMetaStore((s) => s.deleteCharacterVariant);
  const reorderVariants = useMetaStore((s) => s.reorderCharacterVariants);

  const [newVariantName, setNewVariantName] = useState('');
  const [newVariantUrl, setNewVariantUrl] = useState('');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [selectedVariantIds, setSelectedVariantIds] = useState<string[]>([]);
  const [categoryDialogOpen, setCategoryDialogOpen] = useState(false);
  const [pendingVariantCategory, setPendingVariantCategory] = useState<string | null>(null);
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);
  const [variantPickerOpen, setVariantPickerOpen] = useState(false);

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

  const variantList = character.variants || [];
  const variantGroups = useMemo(
    () => groupVariantsByCategory(character.variants || []),
    [character.variants],
  );
  const variantCategories = useMemo(
    () => collectVariantCategories(character.variants || []),
    [character.variants],
  );
  const allGroupsCollapsed =
    variantGroups.length > 0 && variantGroups.every((g) => !!collapsedGroups[g.key]);

  const toggleAllGroups = () => {
    if (allGroupsCollapsed) setCollapsedGroups({});
    else setCollapsedGroups(Object.fromEntries(variantGroups.map((g) => [g.key, true])));
  };

  const handleAddVariant = () => {
    const url = newVariantUrl.trim();
    if (!url) return;
    const vname = newVariantName.trim() || `差分 ${(character.variants || []).length + 1}`;
    addVariant(character.id, { name: vname, url });
    setNewVariantName('');
    setNewVariantUrl('');
  };

  /** 从资源库选择头像（单选，只列 URL 图片） */
  const handlePickAvatar = (images: PickedLibraryImage[]) => {
    const picked = images[0];
    if (!picked) return;
    setAvatar(picked.url);
    updateCharacter(character.id, { avatar: picked.url });
    useToastStore.getState().showToast('头像已更新', 'success');
  };

  /** 从资源库多选 URL 图片，批量导入为差分（名称取文件名去扩展名） */
  const handlePickVariants = (images: PickedLibraryImage[]) => {
    if (images.length === 0) return;
    const state = useMetaStore.getState();
    const base = (character.variants || []).length;
    images.forEach((img, idx) => {
      state.addCharacterVariant(character.id, {
        name: img.name || `差分 ${base + idx + 1}`,
        url: img.url,
      });
    });
    if (activeStoryId) state.loadMetaForStory(activeStoryId);
    useToastStore.getState().showToast(`已从资源库导入 ${images.length} 个差分`, 'success');
  };

  const moveVariant = (id: string, dir: -1 | 1) => {
    const list = [...(character.variants || [])];
    const i = list.findIndex((v) => v.id === id);
    if (i < 0) return;
    // 分组展示后，上移/下移只在同一分类组内交换，避免跨组交换后看起来没有移动
    const j = findSiblingVariantIndex(list, i, dir);
    if (j < 0) return;
    [list[i], list[j]] = [list[j], list[i]];
    reorderVariants(character.id, list.map((v) => v.id));
  };

  const save = () => {
    const trimmed = name.trim();
    if (!trimmed) {
      useToastStore.getState().showToast('姓名不能为空', 'error');
      return;
    }
    // 检查名称唯一性（排除自身）
    const state = useMetaStore.getState();
    const duplicate = state.characters.find(
      (c) => c.id !== character.id && c.name.toLowerCase() === trimmed.toLowerCase(),
    );
    if (duplicate) {
      useToastStore.getState().showToast(`已存在同名角色"${duplicate.name}"，请使用不同的名称`, 'error');
      return;
    }
    updateCharacter(character.id, {
      name: trimmed,
      avatar: avatar.trim(),
      personality,
      notes,
      attributes: character.attributes || {},
    });
    onClose();
  };

  const handleDelete = () => {
    setPendingDelete(true);
  };

  const handleAttrChange = (next: Record<string, string>) => {
    updateCharacter(character.id, { attributes: next });
  };

  /**
   * 批量添加属性：解析"key:value"多行输入，合并到现有 attributes 中。
   * 已存在的 key 会被覆盖。值统一存为 string（不再做 number 转换）。
   */
  const handleBatchAddAttributes = (text: string) => {
    const entries = parseBatchEntries(text);
    if (entries.length === 0) {
      useToastStore.getState().showToast('没有解析到有效属性', 'warning');
      setBatchAttrOpen(false);
      return;
    }
    const merged: Record<string, string> = { ...(character.attributes as Record<string, string> || {}) };
    let added = 0;
    for (const { key, value } of entries) {
      merged[key] = value;
      added++;
    }
    updateCharacter(character.id, { attributes: merged });
    useToastStore.getState().showToast(`已批量添加 ${added} 条属性`, 'success');
    setBatchAttrOpen(false);
  };

  /**
   * 批量添加差分：
   * - 支持「分类|名称|URL」或「名称|URL」；
   * - 兼容旧的「名称:URL」多行/逗号分隔格式；
   * 校验 URL 后逐条新增 variant。
   */
  const handleBatchAddVariants = (text: string) => {
    const { pipeEntries, legacyText } = splitVariantBatchText(text);
    const legacyEntries = parseBatchEntries(legacyText);
    if (pipeEntries.length === 0 && legacyEntries.length === 0) {
      useToastStore.getState().showToast('没有解析到有效差分', 'warning');
      setBatchVariantOpen(false);
      return;
    }
    const urlRe = /^https?:\/\//i;
    const accepted: { category?: string; name: string; url: string }[] = [];
    const skipped: string[] = [];
    for (const entry of pipeEntries) {
      if (!urlRe.test(entry.url)) {
        skipped.push(entry.name || entry.url || '(空)');
        continue;
      }
      accepted.push({ category: entry.category, name: entry.name, url: entry.url });
    }
    for (const { key, value } of legacyEntries) {
      if (!urlRe.test(value)) {
        skipped.push(key || '(空)');
        continue;
      }
      accepted.push({ name: key, url: value });
    }
    const state = useMetaStore.getState();
    for (const entry of accepted) {
      state.addCharacterVariant(character.id, {
        name: entry.name,
        url: entry.url,
        category: entry.category,
      });
    }
    if (accepted.length > 0) {
      if (activeStoryId) {
        state.loadMetaForStory(activeStoryId);
      }
      useToastStore.getState().showToast(`已批量添加 ${accepted.length} 个差分`, 'success');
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

  const inputStyle = { background: 'var(--bg-input)', borderColor: 'var(--border-color)', color: 'var(--text-primary)' } as React.CSSProperties;
  const labelColor = 'var(--text-secondary)';

  return (
    <div className="bg-[var(--bg-overlay)] fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div
        className="bg-[var(--bg-base)] text-[var(--text-primary)] border border-[color:var(--border-color)] w-full sm:w-[92vw] max-w-[760px] h-[92dvh] sm:h-auto sm:max-h-[90dvh] rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden flex flex-col"
      >
        <div
          className="shrink-0 border-b border-b-[color:var(--border-color)] bg-[var(--bg-toolbar)] flex items-center justify-between gap-3 px-4 sm:px-5 py-3"
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-[var(--bg-sidebar)] text-[var(--accent)]"><Icon name="users" size={15} /></span>
            <div className="text-[var(--text-primary)] flex items-center gap-1.5 text-sm font-semibold truncate">编辑角色</div>
          </div>
          <button aria-label="关闭"
            onClick={onClose}
            className="shrink-0 w-8 h-8 flex items-center justify-center rounded-full transition-colors hover:bg-[var(--bg-hover)]"
            style={{ color: labelColor }}
            onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--text-primary)')}
            onMouseLeave={(e) => (e.currentTarget.style.color = labelColor)}
            title="关闭"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto an-scroll-y p-4 sm:p-5 space-y-5">
          <div className="flex flex-col sm:flex-row gap-4 sm:gap-5 items-center sm:items-start">
            <div className="flex flex-col items-center gap-2 shrink-0">
              <div
                className="bg-[var(--bg-sidebar)] border border-[color:var(--border-color)] w-24 h-24 rounded-full overflow-hidden flex items-center justify-center text-4xl shadow-sm"
              >
                {avatar ? (
                  <img
                    src={avatar}
                    alt="avatar"
                    className="w-full h-full object-cover"
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).style.display = 'none';
                    }}
                  />
                ) : (
                  <span className="text-[var(--text-secondary)]">{name?.slice(0, 1) || <Icon name="user" size={40} />}</span>
                )}
              </div>

              <button
                className="text-xs px-3 py-1.5 rounded-full transition-colors"
                style={{
                  background: 'var(--bg-card)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-color)',
                  cursor: 'pointer',
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = 'var(--bg-hover)';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = 'var(--bg-card)';
                }}
                onClick={() => setAvatarPickerOpen(true)}
                title="从资源库的 URL 图片中选择头像"
              >
                从资源库选择
              </button>
              <input
                value={avatar}
                onChange={(e) => setAvatar(e.target.value)}
                onBlur={() => {
                  // 即时保存头像 URL，让图片立即生效
                  if (avatar.trim()) {
                    updateCharacter(character.id, { avatar: avatar.trim() });
                  }
                }}
                placeholder="或填写图片URL/路径"
                className="w-full max-w-[220px] text-[12px] border rounded-lg px-2.5 py-1.5 outline-none"
                style={inputStyle}
              />
              {avatar && (
                <button
                  onClick={() => setAvatar('')}
                  className="text-[12px] transition-colors"
                  style={{ color: labelColor }}
                  onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--danger)')}
                  onMouseLeave={(e) => (e.currentTarget.style.color = labelColor)}
                >
                  清除头像
                </button>
              )}
            </div>

            <div className="flex-1 min-w-0 w-full space-y-3">
              <div>
                <label className="text-xs font-medium block mb-1" style={{ color: labelColor }}>姓名 *</label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="角色姓名"
                  className="w-full border rounded-lg px-3 py-2 outline-none text-sm"
                  style={{ ...inputStyle, outline: 'none' }}
                />
              </div>
              <div>
                <label className="text-xs font-medium block mb-1" style={{ color: labelColor }}>性格描述</label>
                <textarea
                  value={personality}
                  onChange={(e) => setPersonality(e.target.value)}
                  placeholder="例如：开朗活泼、内心坚强、说话直率..."
                  rows={4}
                  className="w-full border rounded-lg px-3 py-2 outline-none text-sm resize-y"
                  style={inputStyle}
                />
              </div>
              <div>
                <label className="text-xs font-medium block mb-1" style={{ color: labelColor }}>备注（可选）</label>
                <textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="其他备注信息..."
                  rows={2}
                  className="w-full border rounded-lg px-3 py-2 outline-none text-sm resize-y"
                  style={inputStyle}
                />
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-[color:var(--border-color)] bg-[var(--bg-card)] p-3">
            <div className="flex items-center justify-between gap-2 mb-2">
              <label className="text-xs font-semibold" style={{ color: labelColor }}>属性表</label>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setCopyAttrOpen(true)}
                  className="bg-[var(--bg-card)] text-[var(--text-secondary)] border border-[color:var(--border-color)] text-[12px] px-2.5 py-1 rounded-full whitespace-nowrap hover:bg-[var(--bg-hover)]"
                  title="从其他角色复刻属性，或把当前角色属性复刻给其他角色"
                >
                  <span className="inline-flex items-center gap-1">
                    <Icon name="copy" size={12} /> 复刻属性
                  </span>
                </button>
                <button
                  onClick={() => setBatchAttrOpen(true)}
                  className="bg-[var(--bg-card)] text-[var(--text-secondary)] border border-[color:var(--border-color)] text-[12px] px-2.5 py-1 rounded-full whitespace-nowrap hover:bg-[var(--bg-hover)]"
                  title="批量添加属性"
                >
                  批量添加
                </button>
              </div>
            </div>
            <AttributeTable
              attributes={character.attributes || {}}
              onChange={handleAttrChange}
            />
          </div>

          {/* 差分管理 */}
          <div className="rounded-xl border border-[color:var(--border-color)] bg-[var(--bg-card)] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <label className="text-xs font-semibold" style={{ color: labelColor }}>
                人物差分（表情/姿势/服饰等图片变体）
              </label>
              <div className="flex items-center gap-2">
                <span className="text-[12px]" style={{ color: labelColor }}>
                  共 {variantList.length} 个
                </span>
                <button
                  onClick={() => setCategoryDialogOpen(true)}
                  className="bg-[var(--bg-card)] text-[var(--text-secondary)] border border-[color:var(--border-color)] text-[12px] px-2.5 py-1 rounded-full whitespace-nowrap hover:bg-[var(--bg-hover)]"
                  title="输入分类名，然后勾选差分放入该分类"
                >
                  分类
                </button>
                {variantList.length > 0 && (
                  <button
                    onClick={toggleAllGroups}
                    className="bg-[var(--bg-card)] text-[var(--text-secondary)] border border-[color:var(--border-color)] text-[12px] px-2.5 py-1 rounded-full whitespace-nowrap hover:bg-[var(--bg-hover)]"
                    title="折叠全部差分分类 / 展开全部差分分类"
                  >
                    {allGroupsCollapsed ? '展开全部' : '折叠全部'}
                  </button>
                )}
                <button
                  onClick={() => setBatchVariantOpen(true)}
                  className="bg-[var(--bg-card)] text-[var(--text-secondary)] border border-[color:var(--border-color)] text-[12px] px-2.5 py-1 rounded-full whitespace-nowrap hover:bg-[var(--bg-hover)]"
                  title="批量添加差分（每行：分类|名称|URL 或 名称:URL）"
                >
                  批量添加
                </button>
              </div>
            </div>

            {pendingVariantCategory !== null && (
              <div
                className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 mb-2 text-[11.5px]"
                style={{
                  background: 'var(--an-lemon-soft)',
                  border: '2px solid var(--an-ink)',
                  borderRadius: 'var(--an-radius-sm)',
                  color: 'var(--an-ink)',
                }}
              >
                <span className="flex-1 min-w-[160px]">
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

            {/* 现有差分列表：按分类分组，可折叠收拢 */}
            <div className="space-y-2 mb-2">
              {variantGroups.map((group) => {
                const collapsed = pendingVariantCategory === null && !!collapsedGroups[group.key];
                return (
                  <div key={group.key} className="space-y-1">
                    <VariantGroupHeader
                      label={group.label}
                      count={group.items.length}
                      collapsed={collapsed}
                      onToggle={() =>
                        setCollapsedGroups((prev) => ({ ...prev, [group.key]: !prev[group.key] }))
                      }
                    />
                    {!collapsed &&
                      group.items.map(({ variant: v, index: idx }) => {
                        const hasPrev = findSiblingVariantIndex(variantList, idx, -1) >= 0;
                        const hasNext = findSiblingVariantIndex(variantList, idx, 1) >= 0;
                        return (
                          <div
                            key={v.id}
                            className="border-[color:var(--border-color)] bg-[var(--bg-toolbar)] flex flex-wrap sm:flex-nowrap items-center gap-2 px-2 py-2 rounded-lg border"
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
                              className="bg-[var(--bg-base)] border border-[color:var(--border-color)] w-10 h-10 rounded-md shrink-0 relative overflow-hidden"
                            >
                              <img
                                src={v.url}
                                alt={v.name}
                                className="absolute inset-0 w-full h-full object-cover"
                                onError={async (e) => {
                                  const img = e.currentTarget as HTMLImageElement;
                                  // v36: 与 ImageLibraryPage 一致,local:// 协议失败时通过 IPC 读 dataUrl 兜底
                                  if (v.url.startsWith('local://') && !img.dataset.fallbackTried) {
                                    img.dataset.fallbackTried = '1';
                                    try {
                                      const res = await window.electronAPI?.readAsDataUrl?.(v.url);
                                      if (res?.ok && res.dataUrl) {
                                        img.src = res.dataUrl;
                                        return;  // 兜底成功,不显示 fallback
                                      }
                                    } catch {}
                                  }
                                  img.style.display = 'none';
                                  const fallback = img.parentElement?.querySelector('.img-fallback') as HTMLElement | null;
                                  if (fallback) fallback.style.display = 'flex';
                                  console.warn('[VariantImage] 加载失败:', v.url);
                                }}
                              />
                              <div
                                className="text-[var(--text-muted)] img-fallback absolute inset-0 hidden items-center justify-center text-xs font-semibold"
                              >
                                {(v.name || '?').charAt(0)}
                              </div>
                            </div>
                            <div className="flex-1 min-w-[180px] grid grid-cols-1 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] gap-1.5">
                              <input
                                value={v.name}
                                onChange={(e) => updateVariant(v.id, { name: e.target.value })}
                                placeholder="差分名称"
                                className="w-full min-w-0 border rounded-md px-2 py-1.5 outline-none text-xs"
                                style={inputStyle}
                              />
                              <input
                                value={v.url}
                                onChange={(e) => updateVariant(v.id, { url: e.target.value })}
                                onBlur={() => {
                                  // 即时保存差分 URL
                                  if (v.url.trim()) updateVariant(v.id, { url: v.url.trim() });
                                }}
                                placeholder="图片 URL"
                                className="w-full min-w-0 border rounded-md px-2 py-1.5 outline-none text-xs"
                                style={inputStyle}
                              />
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                onClick={() => moveVariant(v.id, -1)}
                                disabled={!hasPrev}
                                className="bg-[var(--bg-base)] text-[var(--text-secondary)] border border-[color:var(--border-color)] text-xs w-7 h-7 rounded-md disabled:opacity-30"
                                title="在同分类内上移"
                              >
                                ↑
                              </button>
                              <button
                                onClick={() => moveVariant(v.id, 1)}
                                disabled={!hasNext}
                                className="bg-[var(--bg-base)] text-[var(--text-secondary)] border border-[color:var(--border-color)] text-xs w-7 h-7 rounded-md disabled:opacity-30"
                                title="在同分类内下移"
                              >
                                ↓
                              </button>
                              <button
                                onClick={() => {
                                  if (richTextEditorCommandsRef?.current) {
                                    richTextEditorCommandsRef.current.insertImage(v.url, NGA_DEFAULT_IMAGE_SIZE);
                                  }
                                }}
                                disabled={!richTextEditorCommandsRef?.current}
                                className="bg-[var(--accent-bg)] text-[var(--accent)] border border-[color:var(--accent)] text-xs px-2 py-1 rounded-md transition-colors disabled:opacity-30"
                                title="插入到编辑器"
                              >
                                插入
                              </button>
                              <button aria-label="删除"
                                onClick={() => {
                                  setPendingDeleteVariant({ id: v.id, name: v.name });
                                }}
                                className="bg-[var(--danger-soft)] text-[var(--danger)] text-xs w-7 h-7 rounded-md flex items-center justify-center"
                                title="删除"
                              >
                                <Icon name="x" size={12} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                  </div>
                );
              })}
              {variantList.length === 0 && (
                <div
                  className="text-[12px] italic text-center py-2"
                  style={{ color: labelColor }}
                >
                  暂无差分，下方添加
                </div>
              )}
            </div>

            {/* 添加新差分 */}
            <div className="flex flex-wrap items-center gap-2 mt-2">
              <input
                value={newVariantName}
                onChange={(e) => setNewVariantName(e.target.value)}
                placeholder="差分名称（可空）"
                className="w-full sm:w-32 border rounded-md px-2 py-1.5 outline-none text-xs"
                style={inputStyle}
              />
              <input
                value={newVariantUrl}
                onChange={(e) => setNewVariantUrl(e.target.value)}
                placeholder="图片 URL，或点击右侧从资源库选择"
                className="flex-1 min-w-[160px] border rounded-md px-2 py-1.5 outline-none text-xs"
                style={inputStyle}
              />
              <button
                onClick={() => setVariantPickerOpen(true)}
                className="text-xs px-2.5 py-1.5 rounded-full whitespace-nowrap"
                style={{
                  background: 'var(--bg-card)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-color)',
                  cursor: 'pointer',
                }}
                title="从资源库的 URL 图片中多选，差分名自动取图片名"
              >
                <span className="inline-flex items-center gap-1"><Icon name="folder" size={12} /> 资源库多选</span>
              </button>
              <button
                onClick={handleAddVariant}
                disabled={!newVariantUrl.trim()}
                className="bg-[var(--success)] text-[var(--text-on-accent)] text-xs px-3 py-1.5 rounded-full whitespace-nowrap disabled:opacity-40"
              >
                + 添加
              </button>
            </div>
          </div>
        </div>

        <div
          className="shrink-0 border-t border-t-[color:var(--border-color)] bg-[var(--bg-toolbar)] flex flex-wrap items-center justify-between gap-2 px-4 py-3"
        >
          <button
            onClick={handleDelete}
            className="bg-[var(--danger-soft)] text-[var(--danger)] text-xs px-3 py-1.5 rounded-full transition-colors"
            onMouseEnter={(e) => {
              e.currentTarget.style.background = 'var(--danger)';
              e.currentTarget.style.color = 'var(--text-on-accent)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = 'var(--danger-soft)';
              e.currentTarget.style.color = 'var(--danger)';
            }}
          >
            删除此角色
          </button>
          <div className="flex flex-wrap gap-2 justify-end">
            <button
              onClick={() => {
                const tplName = (name || '未命名角色').trim();
                save();
                useMetaStore.getState().createCharacterTemplate({
                  name: tplName,
                  avatar,
                  personality,
                  notes,
                  attributes: character.attributes || {},
                  variants: character.variants || [],
                });
              }}
              className="bg-[var(--bg-card)] text-[var(--text-primary)] border border-[color:var(--border-color)] text-xs px-3 py-1.5 rounded-full transition-colors"
              onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--bg-hover)')}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'var(--bg-card)')}
              title="把当前角色保存为模板（包括差分）"
            >
              存为模板
            </button>
            <button
              onClick={onClose}
              className="bg-[var(--bg-card)] text-[var(--text-primary)] border border-[color:var(--border-color)] text-xs px-3 py-1.5 rounded-full transition-colors"
              onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--bg-hover)')}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'var(--bg-sidebar)')}
            >
              取消
            </button>
            <button
              onClick={save}
              className="bg-[var(--success)] text-[var(--text-on-accent)] text-xs px-4 py-1.5 rounded-full font-medium transition-colors"
              onMouseEnter={(e) => (e.currentTarget.style.opacity = '0.85')}
              onMouseLeave={(e) => (e.currentTarget.style.opacity = '1')}
            >
              保存
            </button>
          </div>
        </div>
      </div>

      {pendingDelete && (
        <ConfirmDialog
          open={true}
          title="删除确认"
          message={`确定删除角色"${character.name}"？此操作不可撤销。`}
          danger
          onConfirm={() => {
            deleteCharacter(character.id);
            useToastStore.getState().showToast('已删除', 'success');
            setPendingDelete(false);
            onClose();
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

      <InputDialog
        open={batchAttrOpen}
        title="批量添加属性"
        placeholder={'姓名:李华,\n年龄:18,\nHP:100'}
        defaultValue=""
        multiline
        confirmText="添加"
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

      <AttributeCopyDialog
        open={copyAttrOpen}
        sourceId={character.id}
        onClose={() => setCopyAttrOpen(false)}
      />

      <InputDialog
              open={batchVariantOpen}
              title="批量添加差分"
              placeholder={'表情|微笑|https://example.com/1.png\n差分2:https://example.com/2.png'}
              defaultValue=""
              multiline
              rows={10}
              maxLength={10000}
              confirmText="添加"
              onConfirm={handleBatchAddVariants}
              onCancel={() => setBatchVariantOpen(false)}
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
