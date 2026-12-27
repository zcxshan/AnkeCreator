import { useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from '../common/Modal';
import { Icon } from '../common/Icon';
import { askConfirm } from '../common/confirmPrompt';
import type { Chapter, SectionMeta, Volume } from '../../types';
import type { StoryNgaLink } from '../../types/nga';
import {
  useNgaScheduleStore,
  type NgaScheduleHistoryItem,
  type NgaScheduleTask,
} from '../../store/ngaSchedulerStore';
import { useToastStore } from '../../store/toastStore';
import { buildSectionGroups } from '../../utils/ngaSectionGroups';
import {
  toDatetimeLocalValue,
  fromDatetimeLocalValue,
  defaultPublishAt,
  formatDateTime,
} from '../../utils/ngaScheduleTime';

export interface NgaScheduleDialogProps {
  open: boolean;
  onClose: () => void;
  storyId: string | null;
  storyTitle: string;
  volumes: Volume[];
  chapters: Chapter[];
  sections: SectionMeta[];
  ngaLink: StoryNgaLink | null;
  defaultSectionId: string | null;
  hasCookie: boolean;
  isElectron: boolean;
  onOpenLink: () => void;
}

export function NgaScheduleDialog({
  open,
  onClose,
  storyId,
  storyTitle,
  volumes,
  chapters,
  sections,
  ngaLink,
  defaultSectionId,
  hasCookie,
  isElectron,
  onOpenLink,
}: NgaScheduleDialogProps) {
  const tasks = useNgaScheduleStore((s) => s.tasks);
  const history = useNgaScheduleStore((s) => s.history);
  const addTask = useNgaScheduleStore((s) => s.addTask);
  const updateTask = useNgaScheduleStore((s) => s.updateTask);
  const removeTask = useNgaScheduleStore((s) => s.removeTask);
  const showToast = useToastStore((s) => s.showToast);

  const [keyword, setKeyword] = useState('');
  const [selectedSectionId, setSelectedSectionId] = useState<string | null>(null);
  const [publishAtInput, setPublishAtInput] = useState('');
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'pending' | 'history'>('pending');
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setKeyword('');
    setEditingTaskId(null);
    setActiveTab('pending');
    setPublishAtInput(toDatetimeLocalValue(defaultPublishAt()));
    const initial =
      defaultSectionId && sections.some((s) => s.id === defaultSectionId)
        ? defaultSectionId
        : sections[0]?.id ?? null;
    setSelectedSectionId(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, defaultSectionId]);

  useEffect(() => {
    if (open && !selectedSectionId && sections.length > 0) {
      setSelectedSectionId(sections[0].id);
    }
  }, [open, selectedSectionId, sections]);

  // 正在修改的任务若已被后台执行/删除，自动退出修改态，避免对已消失任务做无效保存
  useEffect(() => {
    if (editingTaskId && !tasks.some((t) => t.id === editingTaskId)) {
      setEditingTaskId(null);
      setPublishAtInput(toDatetimeLocalValue(defaultPublishAt()));
    }
  }, [tasks, editingTaskId]);

  const groups = useMemo(
    () => buildSectionGroups(volumes, chapters, sections, keyword),
    [volumes, chapters, sections, keyword],
  );
  const selectedSection = sections.find((s) => s.id === selectedSectionId) ?? null;

  const storyTasks = useMemo(
    () => tasks.filter((t) => t.storyId === storyId).sort((a, b) => a.publishAt - b.publishAt),
    [tasks, storyId],
  );
  const storyHistory = useMemo(
    () => history.filter((h) => h.storyId === storyId),
    [history, storyId],
  );

  const resetForm = () => {
    setEditingTaskId(null);
    setPublishAtInput(toDatetimeLocalValue(defaultPublishAt()));
  };

  const handleSubmit = () => {
    if (!storyId) return;
    const section = selectedSection;
    if (!section) {
      showToast('请选择要发布的节', 'warning');
      return;
    }
    const ts = fromDatetimeLocalValue(publishAtInput);
    if (!Number.isFinite(ts)) {
      showToast('请选择发布时间', 'warning');
      return;
    }
    if (ts <= Date.now()) {
      showToast('发布时间需晚于当前时间', 'warning');
      return;
    }
    const duplicate = storyTasks.find(
      (t) => t.sectionId === section.id && t.id !== editingTaskId,
    );
    if (duplicate) {
      showToast(
        `该节已有待发布任务（${formatDateTime(duplicate.publishAt)}），请先修改或删除已有任务`,
        'warning',
      );
      return;
    }
    const titleSnapshot = storyTitle || '未命名作品';
    if (editingTaskId) {
      updateTask(editingTaskId, {
        storyTitle: titleSnapshot,
        sectionId: section.id,
        sectionTitle: section.title,
        publishAt: ts,
      });
      showToast('已修改定时发布任务', 'success');
      resetForm();
    } else {
      addTask({
        storyId,
        storyTitle: titleSnapshot,
        sectionId: section.id,
        sectionTitle: section.title,
        publishAt: ts,
      });
      showToast(`已添加定时发布任务：${section.title}（${formatDateTime(ts)}）`, 'success');
      setPublishAtInput(toDatetimeLocalValue(defaultPublishAt()));
      setActiveTab('pending');
    }
  };

  const handleEdit = (task: NgaScheduleTask) => {
    setEditingTaskId(task.id);
    setSelectedSectionId(task.sectionId);
    setPublishAtInput(toDatetimeLocalValue(task.publishAt));
    setActiveTab('pending');
    bodyRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleDelete = async (task: NgaScheduleTask) => {
    const ok = await askConfirm({
      title: '删除定时任务',
      message: `确定删除「${task.sectionTitle}」的定时发布任务？\n计划发布时间：${formatDateTime(task.publishAt)}`,
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    removeTask(task.id);
    if (editingTaskId === task.id) resetForm();
    showToast('已删除定时任务', 'success');
  };

  const renderHistoryItem = (item: NgaScheduleHistoryItem) => {
    const success = item.status === 'success';
    return (
      <div
        key={item.id}
        className="flex flex-wrap items-center gap-2 px-3 py-2 text-[12px]"
        style={{
          background: 'var(--an-card)',
          border: '2px solid var(--an-ink)',
          borderRadius: 'var(--an-radius-sm)',
        }}
      >
        <span
          className="text-[11px] px-2 py-0.5 rounded-full font-bold shrink-0"
          style={{
            background: success ? 'var(--an-mint-soft)' : 'var(--an-pink-soft)',
            color: success ? 'var(--an-ink)' : 'var(--an-pink)',
            border: '1.5px solid var(--an-ink)',
          }}
        >
          {success ? '已发布' : '失败'}
        </span>
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-[var(--an-ink)] truncate" title={item.sectionTitle}>
            {item.sectionTitle}
          </div>
          <div className="text-[11px] text-[var(--an-ink-soft)] flex flex-wrap gap-x-3 gap-y-0.5">
            <span>计划：{formatDateTime(item.publishAt)}</span>
            <span>执行：{formatDateTime(item.executedAt)}</span>
            {success && item.pid && <span>pid {item.pid}</span>}
            {!success && item.message && (
              <span className="text-[var(--an-pink)]">原因：{item.message}</span>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      contentClassName="flex flex-col overflow-hidden w-[min(920px,94vw)] h-[min(88vh,780px)] max-md:w-screen max-md:h-screen max-md:rounded-none"
    >
      <header
        className="shrink-0 flex items-center justify-between px-4 py-2.5"
        style={{ background: 'var(--an-paper-2)', borderBottom: '2px solid var(--an-ink)' }}
      >
        <div className="min-w-0">
          <div
            className="text-[var(--an-ink)] font-bold flex items-center gap-1.5"
            style={{ fontFamily: 'var(--an-font-display)', fontSize: 16 }}
          >
            <Icon name="clock" size={15} /> 按时发布更新
          </div>
          <div className="text-[var(--an-ink-soft)] text-[12px] truncate mt-0.5">
            {storyTitle || '未命名作品'} · 到点自动发送对应节到 NGA
          </div>
        </div>
        <button
          aria-label="关闭"
          onClick={onClose}
          className="w-8 h-8 flex items-center justify-center rounded-[10px] text-[var(--an-ink-soft)] hover:bg-[var(--an-pink-soft)] hover:text-[var(--an-ink)]"
        >
          ✕
        </button>
      </header>

      <div ref={bodyRef} className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
        {!isElectron && (
          <div
            className="px-3 py-2 text-[12px] text-[var(--an-pink)]"
            style={{ background: 'var(--an-pink-soft)', border: '2px solid var(--an-ink)', borderRadius: 'var(--an-radius-sm)' }}
          >
            按时发布更新仅在桌面版可用。
          </div>
        )}

        {isElectron && !ngaLink?.thread && (
          <div
            className="flex flex-wrap items-center gap-2 px-3 py-2 text-[12px] text-[var(--an-ink)]"
            style={{ background: 'var(--an-lemon-soft)', border: '2px solid var(--an-ink)', borderRadius: 'var(--an-radius-sm)' }}
          >
            <span className="flex-1 min-w-[180px]">尚未关联 NGA 帖子，到点将无法发送，请先关联主题帖。</span>
            <button onClick={onOpenLink} className="an-btn an-btn--sm an-btn--pink shrink-0">
              去关联
            </button>
          </div>
        )}

        {isElectron && !hasCookie && (
          <div
            className="px-3 py-2 text-[12px] text-[var(--an-ink)]"
            style={{ background: 'var(--an-lemon-soft)', border: '2px solid var(--an-ink)', borderRadius: 'var(--an-radius-sm)' }}
          >
            当前尚未登录 NGA，请先在设置中登录，否则任务到点会发送失败（失败记录会保留在历史记录中）。
          </div>
        )}

        {!storyId ? (
          <div className="text-center text-[var(--an-ink-soft)] text-sm py-10">请先打开一个作品</div>
        ) : (
          <>
            <div className="grid gap-3 md:grid-cols-[300px_minmax(0,1fr)]">
              {/* 左：选择要发布的节 */}
              <section
                className="flex flex-col min-h-0 p-2 space-y-2"
                style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)', borderRadius: 'var(--an-radius-sm)' }}
              >
                <div className="text-[13px] font-bold text-[var(--an-ink)]" style={{ fontFamily: 'var(--an-font-display)' }}>
                  选择要发布的节
                </div>
                <div
                  className="flex items-center gap-1.5 px-2 py-1"
                  style={{ background: 'var(--an-paper)', border: '1.5px solid var(--an-ink)', borderRadius: 999 }}
                >
                  <Icon name="search" size={13} />
                  <input
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                    placeholder="搜索节标题…"
                    className="flex-1 min-w-0 bg-transparent text-[12px] outline-none text-[var(--an-ink)]"
                  />
                  {keyword && (
                    <button
                      onClick={() => setKeyword('')}
                      className="text-[var(--an-ink-soft)] text-[12px] shrink-0"
                      aria-label="清空搜索"
                    >
                      ✕
                    </button>
                  )}
                </div>
                <div className="max-h-[220px] overflow-y-auto pr-1 space-y-1.5">
                  {groups.length === 0 ? (
                    <div className="text-[var(--an-ink-soft)] text-xs text-center py-6">
                      {sections.length === 0 ? '作品还没有节' : '没有匹配的节'}
                    </div>
                  ) : (
                    groups.map((group) => (
                      <div key={group.key}>
                        <div className="text-[var(--an-ink-faint)] text-[11.5px] px-1.5 py-1 truncate font-semibold">
                          {group.label}
                        </div>
                        {group.items.map((s) => {
                          const active = s.id === selectedSectionId;
                          return (
                            <button
                              key={s.id}
                              type="button"
                              onClick={() => setSelectedSectionId(s.id)}
                              className="w-full text-left px-2 py-1.5 rounded-[8px] text-xs truncate transition-colors"
                              style={{
                                color: 'var(--an-ink)',
                                background: active ? 'var(--an-pink-soft)' : 'transparent',
                                fontWeight: active ? 700 : 500,
                              }}
                              title={s.title}
                            >
                              {s.title}
                            </button>
                          );
                        })}
                      </div>
                    ))
                  )}
                </div>
              </section>

              {/* 右：发布时间与提交 */}
              <section
                className="flex flex-col p-3 space-y-2.5"
                style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)', borderRadius: 'var(--an-radius-sm)' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[13px] font-bold text-[var(--an-ink)]" style={{ fontFamily: 'var(--an-font-display)' }}>
                    {editingTaskId ? '修改定时任务' : '设置发布时间'}
                  </div>
                  {editingTaskId && (
                    <span className="text-[11px] px-2 py-0.5 rounded-full" style={{ background: 'var(--an-lemon-soft)', border: '1.5px solid var(--an-ink)', color: 'var(--an-ink)' }}>
                      正在修改
                    </span>
                  )}
                </div>

                <div>
                  <div className="text-[11.5px] text-[var(--an-ink-soft)] mb-1">要发布的节</div>
                  <div
                    className="px-2.5 py-2 text-[12px] truncate font-semibold"
                    style={{ background: 'var(--an-paper-2)', border: '1.5px solid var(--an-ink)', borderRadius: 'var(--an-radius-sm)', color: 'var(--an-ink)' }}
                    title={selectedSection?.title}
                  >
                    {selectedSection?.title || '请从左侧选择一节'}
                  </div>
                </div>

                <div>
                  <label className="block text-[11.5px] text-[var(--an-ink-soft)] mb-1" htmlFor="nga-schedule-time">
                    发布时间
                  </label>
                  <input
                    id="nga-schedule-time"
                    type="datetime-local"
                    value={publishAtInput}
                    onChange={(e) => setPublishAtInput(e.target.value)}
                    className="w-full px-2.5 py-2 text-[13px] outline-none"
                    style={{
                      background: 'var(--an-card)',
                      color: 'var(--an-ink)',
                      border: '2px solid var(--an-ink)',
                      borderRadius: 'var(--an-radius-sm)',
                    }}
                  />
                  <div className="text-[11px] text-[var(--an-ink-faint)] mt-1">
                    到点后软件自动调用「发送至 NGA」；请保持软件运行并已登录 NGA。
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                  {editingTaskId && (
                    <button type="button" onClick={resetForm} className="an-btn an-btn--sm an-btn--ghost">
                      取消修改
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleSubmit}
                    disabled={!selectedSection || !publishAtInput}
                    className="an-btn an-btn--sm an-btn--pink disabled:opacity-40"
                  >
                    {editingTaskId ? '保存修改' : '添加任务'}
                  </button>
                </div>
              </section>
            </div>

            {/* 待发布任务 / 历史记录 */}
            <section
              className="p-3 space-y-2"
              style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)', borderRadius: 'var(--an-radius-sm)' }}
            >
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setActiveTab('pending')}
                  className="text-[12px] px-2.5 py-1 rounded-full font-semibold"
                  style={{
                    background: activeTab === 'pending' ? 'var(--an-pink-soft)' : 'transparent',
                    color: 'var(--an-ink)',
                    border: `2px solid ${activeTab === 'pending' ? 'var(--an-ink)' : 'transparent'}`,
                  }}
                >
                  待发布任务（{storyTasks.length}）
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('history')}
                  className="text-[12px] px-2.5 py-1 rounded-full font-semibold"
                  style={{
                    background: activeTab === 'history' ? 'var(--an-pink-soft)' : 'transparent',
                    color: 'var(--an-ink)',
                    border: `2px solid ${activeTab === 'history' ? 'var(--an-ink)' : 'transparent'}`,
                  }}
                >
                  历史记录（{storyHistory.length}）
                </button>
                <span className="flex-1" />
                <span className="text-[11px] text-[var(--an-ink-faint)]">仅显示当前作品的记录</span>
              </div>

              {activeTab === 'pending' ? (
                storyTasks.length === 0 ? (
                  <div className="text-center text-xs text-[var(--an-ink-faint)] py-6">
                    还没有定时发布任务，选择节和发布时间后点击「添加任务」。
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {storyTasks.map((task) => (
                      <div
                        key={task.id}
                        className="flex flex-wrap items-center gap-2 px-3 py-2"
                        style={{
                          background: editingTaskId === task.id ? 'var(--an-pink-soft)' : 'var(--an-paper-2)',
                          border: '2px solid var(--an-ink)',
                          borderRadius: 'var(--an-radius-sm)',
                        }}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-[12.5px] font-semibold text-[var(--an-ink)] truncate" title={task.sectionTitle}>
                            {task.sectionTitle}
                          </div>
                          <div className="text-[11px] text-[var(--an-ink-soft)]">
                            计划发布：{formatDateTime(task.publishAt)}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleEdit(task)}
                            className="an-btn an-btn--sm an-btn--ghost"
                          >
                            修改
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDelete(task)}
                            className="an-btn an-btn--sm an-btn--pink"
                          >
                            删除
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )
              ) : storyHistory.length === 0 ? (
                <div className="text-center text-xs text-[var(--an-ink-faint)] py-6">
                  暂无历史记录，任务完成（成功或失败）后会自动移入这里。
                </div>
              ) : (
                <div className="space-y-1.5 max-h-[260px] overflow-y-auto pr-1">
                  {storyHistory.map(renderHistoryItem)}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </Modal>
  );
}
