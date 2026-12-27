import { describe, expect, it } from 'vitest';
import {
  UNCATEGORIZED_VARIANT_KEY,
  collectVariantCategories,
  findSiblingVariantIndex,
  groupVariantsByCategory,
  parseVariantPipeLine,
  splitVariantBatchText,
} from './variantGroups';

describe('人物差分分类工具', () => {
  it('按分类分组，未分类排最后，组内保持原有顺序', () => {
    const variants = [
      { id: 'a', name: 'A', category: '表情' },
      { id: 'b', name: 'B', category: '' },
      { id: 'c', name: 'C', category: '服装' },
      { id: 'd', name: 'D', category: ' 表情 ' },
    ];
    const groups = groupVariantsByCategory(variants);
    expect(groups.map((g) => g.label)).toEqual(['表情', '服装', '未分类']);
    expect(groups[0].items.map((it) => it.variant.id)).toEqual(['a', 'd']);
    expect(groups[0].items.map((it) => it.index)).toEqual([0, 3]);
    expect(groups[2].key).toBe(UNCATEGORIZED_VARIANT_KEY);
    expect(groups[2].items.map((it) => it.variant.id)).toEqual(['b']);
  });

  it('收集已有分类并去重', () => {
    expect(
      collectVariantCategories([
        { category: '表情' },
        { category: '' },
        { category: '服装' },
        { category: ' 表情 ' },
      ]),
    ).toEqual(['表情', '服装']);
  });

  it('上移/下移只在同一分类内找相邻项', () => {
    const variants = [
      { id: 'a', category: '表情' },
      { id: 'b', category: '服装' },
      { id: 'c', category: '表情' },
      { id: 'd', category: '服装' },
    ];
    expect(findSiblingVariantIndex(variants, 0, 1)).toBe(2);
    expect(findSiblingVariantIndex(variants, 2, -1)).toBe(0);
    expect(findSiblingVariantIndex(variants, 1, 1)).toBe(3);
    expect(findSiblingVariantIndex(variants, 0, -1)).toBe(-1);
    expect(findSiblingVariantIndex(variants, 3, 1)).toBe(-1);
  });

  it('批量解析支持 分类|名称|URL、名称|URL 与旧格式混合', () => {
    expect(parseVariantPipeLine('表情|微笑|https://example.com/a.png')).toEqual({
      category: '表情',
      name: '微笑',
      url: 'https://example.com/a.png',
    });
    expect(parseVariantPipeLine('生气|https://example.com/b.png')).toEqual({
      name: '生气',
      url: 'https://example.com/b.png',
    });
    expect(parseVariantPipeLine('没有竖线')).toBeNull();

    const split = splitVariantBatchText(
      '表情|微笑|https://example.com/a.png\n旧差分:https://example.com/b.png\nhttps://example.com/c.png',
    );
    expect(split.pipeEntries).toHaveLength(1);
    expect(split.pipeEntries[0].category).toBe('表情');
    expect(split.legacyText).toBe(
      '旧差分:https://example.com/b.png\nhttps://example.com/c.png',
    );
  });
});
