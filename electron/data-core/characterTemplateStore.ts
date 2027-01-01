// 人物模板存储（跨作品共享，带 .bak 备份）
import type { CharacterTemplate, CharacterVariant } from '../../src/types';
import {
  uuid4,
  nowISO,
  parseJSON,
  serializeJSON,
  readTemplateFile,
  writeTemplateFile,
} from './fileStore';

export function listCharacterTemplates(): CharacterTemplate[] {
  const all = readTemplateFile<Record<string, any>>('character_templates', {});
  return Object.values(all)
    .sort(
      (a, b) =>
        (a.order_index ?? 0) - (b.order_index ?? 0) ||
        new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime(),
    )
    .map((r) => ({
      id: r.id,
      name: r.name,
      avatar: r.avatar || '',
      personality: r.personality || '',
      attributes: parseJSON<Record<string, string | number>>(r.attributes, {}),
      notes: r.notes || '',
      variants: parseJSON<CharacterVariant[]>(r.variants, []),
      order_index: r.order_index ?? 0,
      created_at: r.created_at,
      updated_at: r.updated_at,
    } as CharacterTemplate));
}

export function createCharacterTemplate(data: {
  name: string;
  avatar?: string;
  personality?: string;
  attributes?: Record<string, string | number>;
  notes?: string;
  variants?: CharacterVariant[];
}): CharacterTemplate {
  const all = readTemplateFile<Record<string, any>>('character_templates', {});
  const order = Object.values(all).length;
  const now = nowISO();
  const row: any = {
    id: uuid4(),
    name: data.name,
    avatar: data.avatar || '',
    personality: data.personality || '',
    attributes: serializeJSON(data.attributes || {}),
    notes: data.notes || '',
    variants: serializeJSON(data.variants || []),
    order_index: order,
    created_at: now,
    updated_at: now,
  };
  all[row.id] = row;
  writeTemplateFile('character_templates', all);
  return {
    id: row.id,
    name: row.name,
    avatar: row.avatar,
    personality: row.personality,
    attributes: parseJSON(row.attributes, {}),
    notes: row.notes,
    variants: parseJSON<CharacterVariant[]>(row.variants, []),
    order_index: row.order_index ?? 0,
    created_at: row.created_at,
    updated_at: row.updated_at,
  } as CharacterTemplate;
}

export function updateCharacterTemplate(
  id: string,
  patch: Partial<{
    name: string;
    avatar: string;
    personality: string;
    attributes: Record<string, string | number>;
    notes: string;
    variants: CharacterVariant[];
    order_index: number;
  }>,
): CharacterTemplate | undefined {
  const all = readTemplateFile<Record<string, any>>('character_templates', {});
  if (!all[id]) return undefined;
  const dbPatch: any = {};
  if ('name' in patch) dbPatch.name = patch.name;
  if ('avatar' in patch) dbPatch.avatar = patch.avatar;
  if ('personality' in patch) dbPatch.personality = patch.personality;
  if ('notes' in patch) dbPatch.notes = patch.notes;
  if ('attributes' in patch) dbPatch.attributes = serializeJSON(patch.attributes);
  if ('variants' in patch) dbPatch.variants = serializeJSON(patch.variants);
  if ('order_index' in patch) dbPatch.order_index = patch.order_index;
  all[id] = { ...all[id], ...dbPatch, updated_at: nowISO() };
  writeTemplateFile('character_templates', all);
  const row = all[id];
  return {
    id: row.id,
    name: row.name,
    avatar: row.avatar,
    personality: row.personality,
    attributes: parseJSON(row.attributes, {}),
    notes: row.notes,
    variants: parseJSON<CharacterVariant[]>(row.variants, []),
    order_index: row.order_index ?? 0,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function deleteCharacterTemplate(id: string): void {
  const all = readTemplateFile<Record<string, any>>('character_templates', {});
  if (!all[id]) return;
  delete all[id];
  writeTemplateFile('character_templates', all);
}

export function reorderCharacterTemplates(orderedIds: string[]): void {
  const all = readTemplateFile<Record<string, any>>('character_templates', {});
  orderedIds.forEach((id, i) => {
    if (all[id]) all[id] = { ...all[id], order_index: i, updated_at: nowISO() };
  });
  writeTemplateFile('character_templates', all);
}
