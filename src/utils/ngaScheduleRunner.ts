// ============================================================
// 按时发布更新：执行单个任务
//
// 到点后自动完成与「发送至 NGA」相同的流程：
//   读取 Cookie → 读取作品帖子关联 → 解析节 BBCode → 校验 →
//   调用主进程回帖 → 回写节楼层记录（nga.json）
// ============================================================

import * as db from '../db/index';
import { useEditorStore, flushDebouncedSave } from '../store/editorStore';
import { useSettingStore } from '../store/settingStore';
import { useStoryStore } from '../store/storyStore';
import type { StoryNgaLink } from '../types/nga';
import type { NgaScheduleResult, NgaScheduleTask } from '../store/ngaSchedulerStore';
import { validateBBCode } from './bbcodeValidator';
import { htmlToNGABBCode } from './ngaHtmlToBBCode';
import { isElectron } from './platform';

export const NGA_LINK_UPDATED_EVENT = 'anke:nga-link-updated';

async function resolveTaskBbcode(task: NgaScheduleTask): Promise<string> {
  const storyState = useStoryStore.getState();
  const editorState = useEditorStore.getState();
  if (storyState.activeStoryId === task.storyId && editorState.sectionId === task.sectionId) {
    await flushDebouncedSave();
    const cur = useEditorStore.getState();
    return (cur.sectionBbcode ?? htmlToNGABBCode(cur.sectionContent ?? '')).trim();
  }
  const cached = await db.getSectionBBCode(task.sectionId);
  if (cached && cached.trim()) return cached.trim();
  const html = await db.getSectionContent(task.sectionId);
  return htmlToNGABBCode(html ?? '').trim();
}

export async function executeNgaScheduleTask(task: NgaScheduleTask): Promise<NgaScheduleResult> {
  if (!isElectron) return { ok: false, error: '按时发布仅在桌面版可用' };
  try {
    const cookie = useSettingStore.getState().ngaCookies?.trim();
    if (!cookie) return { ok: false, error: '未登录 NGA，请先在设置中登录' };

    const linkRes: { ok: boolean; link?: unknown; error?: string } =
      await window.electronAPI.ngaGetStoryLink(task.storyId);
    const link = (linkRes?.ok ? (linkRes.link as StoryNgaLink | null) : null) ?? null;
    if (!link?.thread) return { ok: false, error: '作品尚未关联 NGA 帖子' };

    const bbcode = await resolveTaskBbcode(task);
    if (!bbcode) return { ok: false, error: '该节没有可发布的正文内容' };

    const validation = validateBBCode(bbcode);
    if (!validation.valid) {
      const first = validation.errors[0];
      return {
        ok: false,
        error: first
          ? `BBCode 校验未通过（第 ${first.line} 行：${first.message}）`
          : 'BBCode 校验未通过',
      };
    }

    const thread = link.thread;
    const res: { ok: boolean; pid?: string; error?: string } = await window.electronAPI.ngaReply({
      baseUrl: thread.baseUrl,
      tid: thread.tid,
      fid: thread.fid,
      content: bbcode,
      cookie,
    });
    if (!res?.ok) return { ok: false, error: res?.error || 'NGA 发送失败' };

    const next: StoryNgaLink = {
      ...link,
      posts: {
        ...link.posts,
        [task.sectionId]: {
          pid: res.pid,
          url: res.pid ? `${thread.baseUrl}/read.php?pid=${res.pid}` : undefined,
          postedAt: new Date().toISOString(),
        },
      },
    };
    try {
      await window.electronAPI.ngaSaveStoryLink(task.storyId, next);
    } catch {
      // 楼层已发布成功，仅记录关联失败；不把已发布任务当作失败重发
    }
    try {
      window.dispatchEvent(
        new CustomEvent(NGA_LINK_UPDATED_EVENT, {
          detail: { storyId: task.storyId, link: next },
        }),
      );
    } catch {
      // 忽略事件派发失败
    }
    return { ok: true, pid: res.pid };
  } catch (e) {
    return { ok: false, error: (e as Error)?.message || '发送失败' };
  }
}
