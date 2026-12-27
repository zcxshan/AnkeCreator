import { create } from 'zustand';

// ============================================================
// 全局图片放大查看（Lightbox）
// - 资源库 / 人物模板 / 编辑界面中的图片双击即可放大
// - 组件挂载在 App 根部（见 ImageLightbox），层级高于弹窗、低于全局 toast
// ============================================================

interface LightboxState {
  src: string | null;
  alt: string;
  open: (src: string, alt?: string) => void;
  close: () => void;
}

export const useLightboxStore = create<LightboxState>((set) => ({
  src: null,
  alt: '',
  open: (src, alt = '') => {
    if (!src) return;
    set({ src, alt });
  },
  close: () => set({ src: null, alt: '' }),
}));

/** 便于在任意组件内绑定双击事件 */
export function openImageLightbox(src: string, alt?: string): void {
  useLightboxStore.getState().open(src, alt);
}
