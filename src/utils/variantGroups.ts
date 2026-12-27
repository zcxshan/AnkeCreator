// ============================================================
// 人物差分分类：分组、折叠、组内排序与批量解析工具
// ============================================================

export const UNCATEGORIZED_VARIANT_LABEL = '未分类';
export const UNCATEGORIZED_VARIANT_KEY = '__uncategorized__';

export function normalizeVariantCategory(category?: string | null): string {
  return (category || '').trim();
}

export function getVariantCategoryKey(category?: string | null): string {
  const c = normalizeVariantCategory(category);
  return c ? `cat:${c}` : UNCATEGORIZED_VARIANT_KEY;
}

export function getVariantCategoryLabel(category?: string | null): string {
  return normalizeVariantCategory(category) || UNCATEGORIZED_VARIANT_LABEL;
}

export interface VariantGroupEntry<T> {
  variant: T;
  /** 在原始 variants 数组中的下标，用于移动/编辑 */
  index: number;
}

export interface VariantGroup<T> {
  key: string;
  label: string;
  items: VariantGroupEntry<T>[];
}

/** 按分类分组；组顺序按该分类在差分列表中首次出现的顺序，未分类排在最后 */
export function groupVariantsByCategory<T extends { category?: string }>(
  variants: T[],
): VariantGroup<T>[] {
  const map = new Map<string, VariantGroup<T>>();
  variants.forEach((variant, index) => {
    const key = getVariantCategoryKey(variant.category);
    let group = map.get(key);
    if (!group) {
      group = { key, label: getVariantCategoryLabel(variant.category), items: [] };
      map.set(key, group);
    }
    group.items.push({ variant, index });
  });
  const groups = Array.from(map.values());
  const uncategorized = groups.find((g) => g.key === UNCATEGORIZED_VARIANT_KEY);
  if (uncategorized) {
    return [...groups.filter((g) => g.key !== UNCATEGORIZED_VARIANT_KEY), uncategorized];
  }
  return groups;
}

/** 收集已有分类名称（去重、保持首次出现顺序），用于输入框联想 */
export function collectVariantCategories(variants: Array<{ category?: string }>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const v of variants) {
    const c = normalizeVariantCategory(v.category);
    if (c && !seen.has(c)) {
      seen.add(c);
      result.push(c);
    }
  }
  return result;
}

/**
 * 查找同一分类组内相邻的差分下标（用于上移/下移）。
 * 找不到返回 -1。
 */
export function findSiblingVariantIndex<T extends { category?: string }>(
  variants: T[],
  index: number,
  dir: -1 | 1,
): number {
  if (index < 0 || index >= variants.length) return -1;
  const key = getVariantCategoryKey(variants[index].category);
  for (let i = index + dir; i >= 0 && i < variants.length; i += dir) {
    if (getVariantCategoryKey(variants[i].category) === key) return i;
  }
  return -1;
}

export interface ParsedVariantBatchEntry {
  category?: string;
  name: string;
  url: string;
}

/** 解析「分类|名称|URL」或「名称|URL」单行 */
export function parseVariantPipeLine(line: string): ParsedVariantBatchEntry | null {
  if (!line.includes('|')) return null;
  const parts = line.split('|').map((p) => p.trim());
  if (parts.length >= 3) {
    return {
      category: parts[0] || undefined,
      name: parts[1] || '',
      url: parts.slice(2).join('|').trim(),
    };
  }
  if (parts.length === 2) {
    return { name: parts[0] || '', url: parts[1] || '' };
  }
  return null;
}

/**
 * 拆分批量输入文本：
 * - 含 `|` 的行按「分类|名称|URL」/「名称|URL」解析；
 * - 其余行原样返回，交给旧的 `名称:URL` 解析逻辑（保留多行/逗号分隔兼容）。
 */
export function splitVariantBatchText(text: string): {
  pipeEntries: ParsedVariantBatchEntry[];
  legacyText: string;
} {
  const pipeEntries: ParsedVariantBatchEntry[] = [];
  const legacyLines: string[] = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.includes('|')) {
      const parsed = parseVariantPipeLine(trimmed);
      if (parsed) {
        pipeEntries.push(parsed);
        continue;
      }
    }
    legacyLines.push(trimmed);
  }
  return { pipeEntries, legacyText: legacyLines.join('\n') };
}
