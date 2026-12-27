// ============================================================
// 元数据状态管理 - metaStore
//
// 负责：人物角色、剧情大纲
//
// 设计：
//  - 角色：数组 + 当前编辑角色 id（弹窗/面板切换）
//  - 大纲：数组（每一条存储为纯文本，支持多级缩进）
//  - 全部数据变更同步到 database，读/写方式与 storyStore 一致
// ============================================================

import { create } from 'zustand';
import type {
  Character,
  CharacterVariant,
  CharacterRelation,
  CharacterTemplate,
  Outline,
} from '../types';
import * as db from '../db/index';

/** 左侧栏"元数据"分类下的视图切换 */
export type MetaView = 'character' | 'outline' | null;

interface MetaState {
  // 当前视图（左侧栏点击触发）
  activeView: MetaView;

  // 角色
  characters: Character[];
  editingCharacterId: string | null;
  showCharacterEditor: boolean;

  // 人物关系
  relations: CharacterRelation[];

  // 大纲
  outlines: Outline[];

  // —— 模板（独立表，不依赖 story）——
  characterTemplates: CharacterTemplate[];


  // —— 视图 ——
  setActiveView: (view: MetaView) => void;

  // —— 加载（在故事切换时调用）——
  loadMetaForStory: (storyId: string) => Promise<void>;
  clearMeta: () => void;

  // —— 角色 ——
  createCharacter: (storyId: string, name?: string, skipEditor?: boolean) => Promise<string>;
  updateCharacter: (
    id: string,
    patch: Partial<Pick<Character, 'name' | 'avatar' | 'personality' | 'attributes' | 'notes'>>,
  ) => Promise<void>;
  deleteCharacter: (id: string) => Promise<void>;
  setEditingCharacter: (id: string | null) => void;
  toggleCharacterEditor: (show: boolean) => void;
  reorderCharacters: (storyId: string, orderedIds: string[]) => Promise<void>;

  // —— 角色差分 ——
  addCharacterVariant: (
    characterId: string,
    data: { name: string; url: string; category?: string },
  ) => Promise<string>;
  updateCharacterVariant: (
    id: string,
    patch: Partial<Pick<CharacterVariant, 'name' | 'url' | 'category'>>,
  ) => Promise<void>;
  deleteCharacterVariant: (id: string) => Promise<void>;
  reorderCharacterVariants: (characterId: string, orderedIds: string[]) => Promise<void>;

  // —— 人物关系 ——
  loadRelations: (storyId: string) => Promise<void>;
  createRelation: (data: {
    story_id: string;
    source_id: string;
    target_id: string;
    relation: string;
    note?: string;
  }) => Promise<string>;
  updateRelation: (
    id: string,
    patch: Partial<Pick<CharacterRelation, 'source_id' | 'target_id' | 'relation' | 'note' | 'order_index'>>,
  ) => Promise<void>;
  deleteRelation: (id: string) => Promise<void>;

  // —— 大纲 ——
  createOutline: (storyId: string, content?: string) => Promise<string>;
  updateOutline: (id: string, patch: Partial<Pick<Outline, 'content'>>) => Promise<void>;
  deleteOutline: (id: string) => Promise<void>;
  reorderOutlines: (orderedIds: string[]) => Promise<void>;

  // —— 模板 ——
  loadTemplates: () => Promise<void>;
  clearTemplates: () => void;
  // 人物模板
  createCharacterTemplate: (data: {
    name: string;
    avatar?: string;
    personality?: string;
    attributes?: Record<string, string | number>;
    notes?: string;
    variants?: CharacterVariant[];
  }) => Promise<string>;
  updateCharacterTemplate: (
    id: string,
    patch: Partial<
      Pick<
        CharacterTemplate,
        'name' | 'avatar' | 'personality' | 'attributes' | 'notes' | 'variants'
      >
    >,
  ) => Promise<void>;
  deleteCharacterTemplate: (id: string) => Promise<void>;
  batchDeleteCharacterTemplates: (ids: string[]) => Promise<{ deleted: number }>;
  reorderCharacterTemplates: (orderedIds: string[]) => Promise<void>;

  // —— 模板导入导出 ——
  /** 导入模板数据（从 JSON 文件批量创建） */
  importTemplates: (data: {
    version?: number;
    characterTemplates?: Array<Partial<CharacterTemplate> & { name: string }>;
  }) => Promise<{ charCount: number; failed: number }>;
}

function nowOrder() {
  return Math.floor(Date.now() / 1000);
}

function defaultCharacterName(existing: Character[]): string {
  const n = existing.length + 1;
  return `角色 ${n}`;
}

function rowToRelation(row: db.CharacterRelationRow): CharacterRelation {
  return {
    id: row.id,
    story_id: row.story_id,
    source_id: row.source_id,
    target_id: row.target_id,
    relation: row.relation,
    note: row.note ?? undefined,
    order_index: row.order_index,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/** 当前已加载的作品 id（用于切换作品时立即清空旧数据） */
let metaStoryId: string | null = null;
/** 元数据加载令牌：只允许最后一次请求的结果落地 */
let metaLoadToken = 0;

export const useMetaStore = create<MetaState>((set, get) => ({
  activeView: null,

  characters: [],
  editingCharacterId: null,
  showCharacterEditor: false,

  relations: [],

  outlines: [],

  characterTemplates: [],

  // —— 视图 ——
  setActiveView: (view) => set({ activeView: view }),

  // —— 加载 ——
  loadMetaForStory: async (storyId) => {
    const token = ++metaLoadToken;
    if (!storyId) {
      metaStoryId = null;
      get().clearMeta();
      return;
    }
    // 切换作品：先立即清空上一作品的人物/大纲/关系，
    // 否则异步加载完成前右栏仍会显示上一个作品的内容
    if (metaStoryId !== storyId) {
      metaStoryId = storyId;
      get().clearMeta();
    }
    const [characters, outlines, relations] = await Promise.all([
      db.listCharacters(storyId),
      db.listOutlines(storyId),
      db.listCharacterRelations(storyId),
    ]);
    if (token !== metaLoadToken) return;
    set({
      characters,
      outlines,
      relations: relations.map(rowToRelation),
      editingCharacterId: null,
      showCharacterEditor: false,
    });
  },

  clearMeta: () =>
    set({
      characters: [],
      outlines: [],
      relations: [],
      editingCharacterId: null,
      showCharacterEditor: false,
    }),

  // —— 角色 ——
  createCharacter: async (storyId, name, skipEditor) => {
    const n = name?.trim() || defaultCharacterName(get().characters);
    // 检查名称唯一性
    const existing = get().characters.find(
      (c) => c.name.toLowerCase() === n.toLowerCase(),
    );
    if (existing) {
      // 已有同名角色，返回已有角色 id 并切换到编辑
      set({ editingCharacterId: skipEditor ? null : existing.id, showCharacterEditor: !skipEditor });
      return existing.id;
    }
    const row = await db.createCharacter({
      story_id: storyId,
      name: n,
      avatar: '',
      personality: '',
      attributes: {},
      notes: '',
    });
    set((state) => ({
      characters: [...state.characters, row].sort((a, b) => a.order_index - b.order_index),
      editingCharacterId: skipEditor ? null : row.id,
      showCharacterEditor: !skipEditor,
    }));
    return row.id;
  },

  updateCharacter: async (id, patch) => {
    await db.updateCharacter(id, patch);
    set((state) => ({
      characters: state.characters.map((c) =>
        c.id === id ? { ...c, ...patch } : c,
      ),
    }));
  },

  deleteCharacter: async (id) => {
    await db.deleteCharacter(id);
    set((state) => ({
      characters: state.characters.filter((c) => c.id !== id),
      editingCharacterId: state.editingCharacterId === id ? null : state.editingCharacterId,
    }));
  },

  setEditingCharacter: (id) => set({ editingCharacterId: id, showCharacterEditor: id !== null }),

  toggleCharacterEditor: (show) => set({ showCharacterEditor: show }),

  reorderCharacters: async (storyId, orderedIds) => {
    await db.reorderCharacters(storyId, orderedIds);
    const orderMap: Record<string, number> = {};
    orderedIds.forEach((id, i) => (orderMap[id] = i));
    set((state) => ({
      characters: state.characters
        .map((c) =>
          c.story_id === storyId
            ? { ...c, order_index: orderMap[c.id] ?? c.order_index ?? 0 }
            : c,
        )
        .sort((a, b) => (a.order_index || 0) - (b.order_index || 0)),
    }));
  },

  // —— 角色差分 ——
  addCharacterVariant: async (characterId, data) => {
    const name = (data.name || '').trim() || '差分';
    const url = data.url || '';
    const category = (data.category || '').trim() || undefined;
    const row = await db.createCharacterVariant({ character_id: characterId, name, url, category });
    set((state) => ({
      characters: state.characters.map((c) =>
        c.id === characterId
          ? { ...c, variants: [...(c.variants || []), row] }
          : c,
      ),
    }));
    return row.id;
  },

  updateCharacterVariant: async (id, patch) => {
    await db.updateCharacterVariant(id, patch);
    set((state) => ({
      characters: state.characters.map((c) => {
        if (!c.variants) return c;
        return {
          ...c,
          variants: c.variants.map((v) =>
            v.id === id ? { ...v, ...patch, updated_at: new Date().toISOString() } : v,
          ),
        };
      }),
    }));
  },

  deleteCharacterVariant: async (id) => {
    await db.deleteCharacterVariant(id);
    set((state) => ({
      characters: state.characters.map((c) => {
        if (!c.variants) return c;
        return { ...c, variants: c.variants.filter((v) => v.id !== id) };
      }),
    }));
  },

  reorderCharacterVariants: async (characterId, orderedIds) => {
    await db.reorderCharacterVariants(characterId, orderedIds);
    set((state) => ({
      characters: state.characters.map((c) => {
        if (c.id !== characterId || !c.variants) return c;
        const orderMap: Record<string, number> = {};
        orderedIds.forEach((id, i) => (orderMap[id] = i));
        return {
          ...c,
          variants: c.variants
            .slice()
            .sort(
              (a, b) =>
                (orderMap[a.id] ?? nowOrder()) - (orderMap[b.id] ?? nowOrder()),
            ),
        };
      }),
    }));
  },

  // —— 大纲 ——
  createOutline: async (storyId, content) => {
    const row = await db.createOutline({
      story_id: storyId,
      content: content || '',
    });
    set((state) => ({
      outlines: [...state.outlines, row].sort((a, b) => a.order_index - b.order_index),
    }));
    return row.id;
  },

  // —— 人物关系 ——
  loadRelations: async (storyId) => {
    set({ relations: (await db.listCharacterRelations(storyId)).map(rowToRelation) });
  },
  createRelation: async (data) => {
    const row = await db.createCharacterRelation({
      story_id: data.story_id,
      source_id: data.source_id,
      target_id: data.target_id,
      relation: data.relation?.trim() || '未知',
      note: data.note,
    });
    set((state) => ({ relations: [...state.relations, rowToRelation(row)] }));
    return row.id;
  },
  updateRelation: async (id, patch) => {
    await db.updateCharacterRelation(id, patch);
    set((state) => ({
      relations: state.relations.map((r) =>
        r.id === id ? { ...r, ...patch, updated_at: new Date().toISOString() } : r,
      ),
    }));
  },
  deleteRelation: async (id) => {
    await db.deleteCharacterRelation(id);
    set((state) => ({ relations: state.relations.filter((r) => r.id !== id) }));
  },

  updateOutline: async (id, patch) => {
    await db.updateOutline(id, patch);
    set((state) => ({
      outlines: state.outlines.map((o) =>
        o.id === id ? { ...o, ...patch } : o,
      ),
    }));
  },

  deleteOutline: async (id) => {
    await db.deleteOutline(id);
    set((state) => ({
      outlines: state.outlines.filter((o) => o.id !== id),
    }));
  },

  reorderOutlines: async (orderedIds) => {
    for (let i = 0; i < orderedIds.length; i++) {
      await db.updateOutline(orderedIds[i], { order_index: i });
    }
    set((state) => {
      const orderMap: Record<string, number> = {};
      orderedIds.forEach((id, i) => (orderMap[id] = i));
      return {
        outlines: state.outlines
          .slice()
          .sort((a, b) => (orderMap[a.id] ?? nowOrder()) - (orderMap[b.id] ?? nowOrder())),
      };
    });
  },

  // —— 模板 ——
  loadTemplates: async () => {
    const characterTemplates = await db.listCharacterTemplates();
    set({ characterTemplates });
  },
  clearTemplates: () => set({ characterTemplates: [] }),

  // 人物模板
  createCharacterTemplate: async (data) => {
    const row = await db.createCharacterTemplate({
      name: data.name?.trim() || '未命名人物模板',
      avatar: data.avatar || '',
      personality: data.personality || '',
      attributes: data.attributes,
      notes: data.notes || '',
      variants: data.variants,
    });
    set((state) => ({
      characterTemplates: [row, ...state.characterTemplates],
    }));
    return row.id;
  },
  updateCharacterTemplate: async (id, patch) => {
    await db.updateCharacterTemplate(id, patch);
    set((state) => ({
      characterTemplates: state.characterTemplates.map((t) =>
        t.id === id ? { ...t, ...patch, updated_at: new Date().toISOString() } : t,
      ),
    }));
  },
  deleteCharacterTemplate: async (id) => {
    await db.deleteCharacterTemplate(id);
    set((state) => ({
      characterTemplates: state.characterTemplates.filter((t) => t.id !== id),
    }));
  },
  batchDeleteCharacterTemplates: async (ids) => {
    for (const id of ids) {
      await db.deleteCharacterTemplate(id);
    }
    const deletedSet = new Set(ids);
    set((state) => ({
      characterTemplates: state.characterTemplates.filter((t) => !deletedSet.has(t.id)),
    }));
    return { deleted: ids.length };
  },
  reorderCharacterTemplates: async (orderedIds) => {
    await db.reorderCharacterTemplates(orderedIds);
    const orderMap: Record<string, number> = {};
    orderedIds.forEach((id, i) => (orderMap[id] = i));
    set((state) => ({
      characterTemplates: state.characterTemplates
        .slice()
        .sort(
          (a, b) =>
            (orderMap[a.id] ?? a.order_index ?? nowOrder()) -
            (orderMap[b.id] ?? b.order_index ?? nowOrder()),
        ),
    }));
  },

  // —— 模板导入 ——
  importTemplates: async (data) => {
    let charCount = 0;
    let failed = 0;

    // 导入人物模板
    if (Array.isArray(data.characterTemplates)) {
      for (const c of data.characterTemplates) {
        try {
          await db.createCharacterTemplate({
            name: (c.name || '').trim() || '导入的人物模板',
            avatar: c.avatar || '',
            personality: c.personality || '',
            attributes: c.attributes,
            notes: c.notes || '',
            variants: c.variants,
          });
          charCount++;
        } catch {
          failed++;
        }
      }
    }

    // 刷新模板列表
    await get().loadTemplates();

    return { charCount, failed };
  },
}));
