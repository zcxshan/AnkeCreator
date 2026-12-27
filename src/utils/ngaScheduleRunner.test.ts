import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NgaScheduleTask } from '../store/ngaSchedulerStore';

const mocks = vi.hoisted(() => ({
  cookie: 'nga-cookie=1',
  activeStoryId: null as string | null,
  sectionId: null as string | null,
  sectionBbcode: null as string | null,
  sectionContent: null as string | null,
  getSectionBBCode: vi.fn(),
  getSectionContent: vi.fn(),
  flushDebouncedSave: vi.fn(async () => true),
  ngaGetStoryLink: vi.fn(),
  ngaReply: vi.fn(),
  ngaSaveStoryLink: vi.fn(),
}));

vi.mock('../db/index', () => ({
  getSectionBBCode: mocks.getSectionBBCode,
  getSectionContent: mocks.getSectionContent,
}));
vi.mock('../store/settingStore', () => ({
  useSettingStore: { getState: () => ({ ngaCookies: mocks.cookie }) },
}));
vi.mock('../store/editorStore', () => ({
  useEditorStore: {
    getState: () => ({
      sectionId: mocks.sectionId,
      sectionBbcode: mocks.sectionBbcode,
      sectionContent: mocks.sectionContent,
    }),
  },
  flushDebouncedSave: mocks.flushDebouncedSave,
}));
vi.mock('../store/storyStore', () => ({
  useStoryStore: { getState: () => ({ activeStoryId: mocks.activeStoryId }) },
}));
vi.mock('./platform', () => ({ isElectron: true }));

import { executeNgaScheduleTask } from './ngaScheduleRunner';

const task: NgaScheduleTask = {
  id: 'task-1',
  storyId: 'story-1',
  storyTitle: '测试作品',
  sectionId: 'sec-1',
  sectionTitle: '第一节',
  publishAt: 1000,
  createdAt: 500,
};

const threadLink = {
  thread: {
    url: 'https://bbs.nga.cn/read.php?tid=123',
    tid: '123',
    baseUrl: 'https://bbs.nga.cn',
    fid: '784',
    linkedAt: '2026-12-26T00:00:00.000Z',
  },
  posts: {},
};

describe('按时发布执行器', () => {
  beforeEach(() => {
    mocks.cookie = 'nga-cookie=1';
    mocks.activeStoryId = null;
    mocks.sectionId = null;
    mocks.getSectionBBCode.mockReset().mockResolvedValue('[b]你好[/b]');
    mocks.getSectionContent.mockReset().mockResolvedValue('<p>你好</p>');
    mocks.ngaGetStoryLink.mockReset().mockResolvedValue({ ok: true, link: threadLink });
    mocks.ngaReply.mockReset().mockResolvedValue({ ok: true, pid: '999' });
    mocks.ngaSaveStoryLink.mockReset().mockResolvedValue({ ok: true });
    (window as unknown as { electronAPI: unknown }).electronAPI = {
      ngaGetStoryLink: mocks.ngaGetStoryLink,
      ngaReply: mocks.ngaReply,
      ngaSaveStoryLink: mocks.ngaSaveStoryLink,
    };
  });

  it('到点自动发送 BBCode 并回写楼层记录', async () => {
    const result = await executeNgaScheduleTask(task);
    expect(result).toEqual({ ok: true, pid: '999' });
    expect(mocks.ngaReply).toHaveBeenCalledWith({
      baseUrl: 'https://bbs.nga.cn',
      tid: '123',
      fid: '784',
      content: '[b]你好[/b]',
      cookie: 'nga-cookie=1',
    });
    expect(mocks.ngaSaveStoryLink).toHaveBeenCalledTimes(1);
    const [storyId, savedLink] = mocks.ngaSaveStoryLink.mock.calls[0];
    expect(storyId).toBe('story-1');
    expect(savedLink.posts['sec-1']).toMatchObject({
      pid: '999',
      url: 'https://bbs.nga.cn/read.php?pid=999',
    });
  });

  it('未登录、未关联帖子、BBCode 非法时不发送', async () => {
    mocks.cookie = '';
    expect((await executeNgaScheduleTask(task)).ok).toBe(false);
    expect(mocks.ngaReply).not.toHaveBeenCalled();

    mocks.cookie = 'nga-cookie=1';
    mocks.ngaGetStoryLink.mockResolvedValue({ ok: true, link: { thread: null, posts: {} } });
    expect((await executeNgaScheduleTask(task)).ok).toBe(false);
    expect(mocks.ngaReply).not.toHaveBeenCalled();

    mocks.ngaGetStoryLink.mockResolvedValue({ ok: true, link: threadLink });
    mocks.getSectionBBCode.mockResolvedValue('[b]未闭合');
    const invalid = await executeNgaScheduleTask(task);
    expect(invalid.ok).toBe(false);
    expect(invalid.error).toContain('BBCode');
    expect(mocks.ngaReply).not.toHaveBeenCalled();
  });

  it('没有 BBCode 缓存时从 HTML 正文派生', async () => {
    mocks.getSectionBBCode.mockResolvedValue(null);
    mocks.getSectionContent.mockResolvedValue('<p><b>加粗</b></p>');
    const result = await executeNgaScheduleTask(task);
    expect(result.ok).toBe(true);
    expect(mocks.ngaReply.mock.calls[0][0].content).toBe('[b]加粗[/b]');
  });
});
