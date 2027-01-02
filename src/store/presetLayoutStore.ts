import { create } from 'zustand';
import { STORAGE_KEYS, readJSON, writeJSON } from '../utils/storageKeys';

export interface PresetLayoutItem {
  id: string;
  /** 用户填写的排版内容（BBCode，例如 [b]名称[/b]：[i]台词[/i]） */
  content: string;
}

interface PresetLayoutState {
  items: PresetLayoutItem[];
  add: (content: string) => PresetLayoutItem | null;
  update: (id: string, content: string) => void;
  remove: (id: string) => void;
}

function genId(): string {
  return `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function loadItems(): PresetLayoutItem[] {
  const raw = readJSON<unknown>(STORAGE_KEYS.presetLayouts, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
    .map((x) => ({
      id: typeof x.id === 'string' && x.id ? x.id : genId(),
      content: typeof x.content === 'string' ? x.content : '',
    }))
    .filter((x) => x.content.trim().length > 0);
}

function saveItems(items: PresetLayoutItem[]): void {
  writeJSON(STORAGE_KEYS.presetLayouts, items);
}

export const usePresetLayoutStore = create<PresetLayoutState>()((set, get) => ({
  items: typeof window !== 'undefined' ? loadItems() : [],
  add: (content) => {
    const trimmed = String(content ?? '').trim();
    if (!trimmed) return null;
    const item: PresetLayoutItem = { id: genId(), content: trimmed };
    const items = [...get().items, item];
    saveItems(items);
    set({ items });
    return item;
  },
  update: (id, content) => {
    const trimmed = String(content ?? '').trim();
    if (!trimmed) return;
    const items = get().items.map((x) => (x.id === id ? { ...x, content: trimmed } : x));
    saveItems(items);
    set({ items });
  },
  remove: (id) => {
    const items = get().items.filter((x) => x.id !== id);
    saveItems(items);
    set({ items });
  },
}));
