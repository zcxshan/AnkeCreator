// ============================================================
// 按时发布更新：待发布任务 + 历史记录（localStorage 持久化）
//
// - tasks：等待到点发送的任务，按发布时间升序
// - history：已完成（成功/失败）的任务记录，最新在前
// - 任务完成后由 recordResult 从 tasks 移除并写入 history
// ============================================================

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { STORAGE_KEYS } from '../utils/storageKeys';

export interface NgaScheduleTask {
  id: string;
  storyId: string;
  storyTitle: string;
  sectionId: string;
  sectionTitle: string;
  /** 发布时间（毫秒时间戳） */
  publishAt: number;
  createdAt: number;
}

export interface NgaScheduleHistoryItem {
  id: string;
  taskId: string;
  storyId: string;
  storyTitle: string;
  sectionId: string;
  sectionTitle: string;
  publishAt: number;
  executedAt: number;
  status: 'success' | 'failed';
  pid?: string;
  message?: string;
}

export interface NgaScheduleResult {
  ok: boolean;
  pid?: string;
  error?: string;
}

interface NgaSchedulerState {
  tasks: NgaScheduleTask[];
  history: NgaScheduleHistoryItem[];
  addTask: (input: Omit<NgaScheduleTask, 'id' | 'createdAt'>) => NgaScheduleTask;
  updateTask: (
    id: string,
    patch: Partial<Pick<NgaScheduleTask, 'storyTitle' | 'sectionId' | 'sectionTitle' | 'publishAt'>>,
  ) => void;
  removeTask: (id: string) => void;
  recordResult: (task: NgaScheduleTask, result: NgaScheduleResult) => void;
}

const MAX_HISTORY = 200;

function createId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function sortTasks(tasks: NgaScheduleTask[]): NgaScheduleTask[] {
  return [...tasks].sort((a, b) => a.publishAt - b.publishAt || a.createdAt - b.createdAt);
}

function isValidTask(value: unknown): value is NgaScheduleTask {
  if (!value || typeof value !== 'object') return false;
  const t = value as Partial<NgaScheduleTask>;
  return (
    typeof t.id === 'string' &&
    typeof t.storyId === 'string' &&
    typeof t.sectionId === 'string' &&
    typeof t.publishAt === 'number' &&
    Number.isFinite(t.publishAt)
  );
}

function isValidHistory(value: unknown): value is NgaScheduleHistoryItem {
  if (!value || typeof value !== 'object') return false;
  const h = value as Partial<NgaScheduleHistoryItem>;
  return (
    typeof h.id === 'string' &&
    typeof h.storyId === 'string' &&
    typeof h.sectionId === 'string' &&
    typeof h.executedAt === 'number' &&
    (h.status === 'success' || h.status === 'failed')
  );
}

export const useNgaScheduleStore = create<NgaSchedulerState>()(
  persist(
    (set) => ({
      tasks: [],
      history: [],
      addTask: (input) => {
        const task: NgaScheduleTask = {
          ...input,
          id: createId('nga-schedule'),
          createdAt: Date.now(),
        };
        set((state) => ({ tasks: sortTasks([...state.tasks, task]) }));
        return task;
      },
      updateTask: (id, patch) => {
        set((state) => ({
          tasks: sortTasks(state.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t))),
        }));
      },
      removeTask: (id) => {
        set((state) => ({ tasks: state.tasks.filter((t) => t.id !== id) }));
      },
      recordResult: (task, result) => {
        const item: NgaScheduleHistoryItem = {
          id: createId('nga-history'),
          taskId: task.id,
          storyId: task.storyId,
          storyTitle: task.storyTitle,
          sectionId: task.sectionId,
          sectionTitle: task.sectionTitle,
          publishAt: task.publishAt,
          executedAt: Date.now(),
          status: result.ok ? 'success' : 'failed',
          pid: result.pid,
          message: result.ok ? undefined : result.error || '发送失败',
        };
        set((state) => ({
          tasks: state.tasks.filter((t) => t.id !== task.id),
          history: [item, ...state.history].slice(0, MAX_HISTORY),
        }));
      },
    }),
    {
      name: STORAGE_KEYS.ngaScheduler,
      version: 1,
      merge: (persisted, current) => {
        const p = persisted as Partial<NgaSchedulerState> | undefined;
        return {
          ...current,
          tasks: Array.isArray(p?.tasks) ? sortTasks(p!.tasks.filter(isValidTask)) : [],
          history: Array.isArray(p?.history) ? p!.history.filter(isValidHistory).slice(0, MAX_HISTORY) : [],
        };
      },
    },
  ),
);
