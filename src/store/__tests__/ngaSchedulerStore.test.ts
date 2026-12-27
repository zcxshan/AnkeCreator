import { beforeEach, describe, expect, it } from 'vitest';
import { useNgaScheduleStore } from '../ngaSchedulerStore';
import {
  toDatetimeLocalValue,
  fromDatetimeLocalValue,
  defaultPublishAt,
  formatDateTime,
} from '../../utils/ngaScheduleTime';

describe('按时发布任务存储', () => {
  beforeEach(() => {
    useNgaScheduleStore.setState({ tasks: [], history: [] });
  });

  it('支持添加、修改、删除任务并按发布时间排序', () => {
    const store = useNgaScheduleStore.getState();
    const t1 = store.addTask({
      storyId: 'story-1',
      storyTitle: '测试作品',
      sectionId: 'sec-1',
      sectionTitle: '第一节',
      publishAt: 2000,
    });
    const t2 = store.addTask({
      storyId: 'story-1',
      storyTitle: '测试作品',
      sectionId: 'sec-2',
      sectionTitle: '第二节',
      publishAt: 1000,
    });
    expect(useNgaScheduleStore.getState().tasks.map((t) => t.id)).toEqual([t2.id, t1.id]);

    useNgaScheduleStore.getState().updateTask(t1.id, { publishAt: 500, sectionTitle: '第一节（改）' });
    const updated = useNgaScheduleStore.getState().tasks;
    expect(updated[0].id).toBe(t1.id);
    expect(updated[0].publishAt).toBe(500);
    expect(updated[0].sectionTitle).toBe('第一节（改）');

    useNgaScheduleStore.getState().removeTask(t2.id);
    expect(useNgaScheduleStore.getState().tasks.map((t) => t.id)).toEqual([t1.id]);
  });

  it('任务完成后从待发布移除并写入历史记录（成功/失败）', () => {
    const store = useNgaScheduleStore.getState();
    const t1 = store.addTask({
      storyId: 'story-1',
      storyTitle: '测试作品',
      sectionId: 'sec-1',
      sectionTitle: '第一节',
      publishAt: 1000,
    });
    const t2 = store.addTask({
      storyId: 'story-2',
      storyTitle: '另一作品',
      sectionId: 'sec-2',
      sectionTitle: '第二节',
      publishAt: 2000,
    });
    useNgaScheduleStore.getState().recordResult(t1, { ok: true, pid: '12345' });
    useNgaScheduleStore.getState().recordResult(t2, { ok: false, error: '未登录 NGA' });

    const state = useNgaScheduleStore.getState();
    expect(state.tasks).toHaveLength(0);
    expect(state.history).toHaveLength(2);
    const failed = state.history.find((h) => h.sectionId === 'sec-2');
    const success = state.history.find((h) => h.sectionId === 'sec-1');
    expect(failed?.status).toBe('failed');
    expect(failed?.message).toBe('未登录 NGA');
    expect(success?.status).toBe('success');
    expect(success?.pid).toBe('12345');
  });
});

describe('按时发布时间工具', () => {
  it('datetime-local 值可往返转换（精确到分钟）', () => {
    const ts = new Date(2026, 11, 26, 20, 35, 0, 0).getTime();
    const value = toDatetimeLocalValue(ts);
    expect(value).toBe('2026-12-26T20:35');
    expect(fromDatetimeLocalValue(value)).toBe(ts);
    expect(Number.isNaN(fromDatetimeLocalValue(''))).toBe(true);
  });

  it('默认发布时间晚于当前时间并取整到 5 分钟', () => {
    const now = new Date(2026, 11, 26, 20, 31, 12, 0).getTime();
    const ts = defaultPublishAt(now);
    expect(ts).toBeGreaterThan(now);
    const d = new Date(ts);
    expect(d.getMinutes() % 5).toBe(0);
    expect(d.getSeconds()).toBe(0);
    expect(formatDateTime(ts)).toBe('2026-12-26 20:40');
  });
});
