import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mem, getMock, setMock } = vi.hoisted(() => {
  const mem = new Map<string, any[]>();
  const getMock = vi.fn(async (storyId: string) => [...(mem.get(storyId) ?? [])]);
  const setMock = vi.fn(async (storyId: string, records: any[]) => {
    mem.set(storyId, [...records]);
    return true;
  });
  return { mem, getMock, setMock };
});

vi.mock('../db/diceHistory', () => ({
  getStoryDiceHistory: (id: string) => getMock(id),
  setStoryDiceHistory: (id: string, records: any[]) => setMock(id, records),
}));

import { useDiceHistoryStore, buildDiceHistoryRecord } from './diceHistoryStore';

const rec = (id: string, storyId: string, extra: Record<string, unknown> = {}) => ({
  id,
  timestamp: Date.now(),
  storyId,
  diceName: '骰子',
  diceType: '1d100',
  result: '50',
  resultDetail: '',
  sectionId: 'sec-1',
  sectionTitle: '第一节',
  payloadSnapshot: '{}',
  ...extra,
});

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('作品级骰子历史隔离', () => {
  beforeEach(async () => {
    mem.clear();
    getMock.mockClear();
    setMock.mockClear();
    localStorage.clear();
    await useDiceHistoryStore.getState().loadForStory(null);
  });

  it('不同作品各自加载自己的记录，互不串数据', async () => {
    mem.set('story-1', [rec('a1', 'story-1')]);
    mem.set('story-2', [rec('b1', 'story-2')]);

    await useDiceHistoryStore.getState().loadForStory('story-1');
    expect(useDiceHistoryStore.getState().records.map((r) => r.id)).toEqual(['a1']);

    await useDiceHistoryStore.getState().loadForStory('story-2');
    expect(useDiceHistoryStore.getState().records.map((r) => r.id)).toEqual(['b1']);
  });

  it('快速切换作品时丢弃迟到的旧作品加载结果', async () => {
    let resolveFirst: (v: any[]) => void = () => {};
    getMock.mockImplementationOnce(
      () => new Promise((resolve) => { resolveFirst = resolve; }),
    );
    getMock.mockImplementationOnce(async () => [rec('b1', 'story-2')]);

    const p1 = useDiceHistoryStore.getState().loadForStory('story-1');
    const p2 = useDiceHistoryStore.getState().loadForStory('story-2');
    await p2;
    resolveFirst([rec('a1', 'story-1')]);
    await p1;
    expect(useDiceHistoryStore.getState().storyId).toBe('story-2');
    expect(useDiceHistoryStore.getState().records.map((r) => r.id)).toEqual(['b1']);
  });

  it('新增记录写入当前作品，不影响其他作品', async () => {
    await useDiceHistoryStore.getState().loadForStory('story-1');
    useDiceHistoryStore.getState().addRecord(rec('a1', 'story-1'));
    useDiceHistoryStore.getState().addRecord(rec('a2', 'story-1'));
    await flush();
    expect(setMock).toHaveBeenCalledWith('story-1', expect.any(Array));
    expect(mem.get('story-1')?.map((r) => r.id)).toEqual(['a2', 'a1']);
    expect(mem.get('story-2')).toBeUndefined();
  });

  it('删除单条与清空只影响当前作品', async () => {
    mem.set('story-1', [rec('a1', 'story-1'), rec('a2', 'story-1')]);
    mem.set('story-2', [rec('b1', 'story-2')]);
    await useDiceHistoryStore.getState().loadForStory('story-1');
    useDiceHistoryStore.getState().removeRecord('a1');
    await flush();
    expect(useDiceHistoryStore.getState().records.map((r) => r.id)).toEqual(['a2']);
    expect(mem.get('story-1')?.map((r) => r.id)).toEqual(['a2']);
    expect(mem.get('story-2')?.map((r) => r.id)).toEqual(['b1']);

    useDiceHistoryStore.getState().clearAll();
    await flush();
    expect(mem.get('story-1')).toEqual([]);
    expect(mem.get('story-2')?.map((r) => r.id)).toEqual(['b1']);
  });

  it('首次打开旧作品时把旧全局历史迁移到该作品', async () => {
    localStorage.setItem(
      'anke-creator-dice-history',
      JSON.stringify({ state: { records: [rec('old1', 'story-1'), rec('other', 'story-2')] }, version: 1 }),
    );
    await useDiceHistoryStore.getState().loadForStory('story-1');
    expect(useDiceHistoryStore.getState().records.map((r) => r.id)).toEqual(['old1']);
    await flush();
    expect(mem.get('story-1')?.map((r) => r.id)).toEqual(['old1']);
    // 其他作品的旧记录仍留在旧存储中等待各自作品打开时迁移
    expect(localStorage.getItem('anke-creator-dice-history')).toContain('other');
  });

  it('buildDiceHistoryRecord 去掉表达式结果中重复的等号', () => {
    const r = buildDiceHistoryRecord({
      payload: {
        config: { kind: 'numeric', expression: '1d50+60', name: '测试' },
        lastResult: { total: 83, displayText: '[1d50+60=23+60=83=83]', timestamp: 1 },
      },
      storyId: 'story-1',
      sectionId: 'sec-1',
      sectionTitle: '第一节',
    });
    expect(r?.result).toBe('[1d50+60=23+60=83]');
    expect(r?.resultDetail).toBe('[1d50+60=23+60=83]');
  });
});
