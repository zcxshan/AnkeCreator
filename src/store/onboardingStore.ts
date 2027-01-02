import { create } from 'zustand';
import { STORAGE_KEYS, readRaw, writeRaw } from '../utils/storageKeys';

interface OnboardingState {
  open: boolean;
  /** 打开新手教程动画 */
  start: () => void;
  /** 关闭新手教程并记录为已体验（首次不再自动弹出） */
  finish: () => void;
  /** 仅关闭浮层（不标记，仅内部使用） */
  close: () => void;
}

export function hasSeenOnboarding(): boolean {
  return readRaw(STORAGE_KEYS.onboardingSeen) === '1';
}

export function markOnboardingSeen(): void {
  writeRaw(STORAGE_KEYS.onboardingSeen, '1');
}

export const useOnboardingStore = create<OnboardingState>()((set) => ({
  open: false,
  start: () => set({ open: true }),
  finish: () => {
    markOnboardingSeen();
    set({ open: false });
  },
  close: () => set({ open: false }),
}));
