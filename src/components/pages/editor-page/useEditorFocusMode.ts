import { useEffect, useRef, useState } from 'react';
import { Keyboard } from '@capacitor/keyboard';
import { isCapacitor } from '../../../utils/platform';

/**
 * 编辑页移动端 / 专注模式状态：抽屉、键盘、全屏、返回键拦截与专注计时。
 * 仅承载纯 UI 状态，不触碰正文数据。
 */
export function useEditorFocusMode() {
  // 移动端判断：Capacitor 原生 App 或窗口宽度 < 768px
  const [isMobile, setIsMobile] = useState<boolean>(
    () => isCapacitor || (typeof window !== 'undefined' && window.innerWidth < 768),
  );
  // 移动端：左抽屉开关
  const [leftDrawerOpen, setLeftDrawerOpen] = useState(false);
  // 移动端：右面板折叠开关（默认折叠，点击 tab 展开）
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  // 移动端：全屏专注编辑模式（键盘弹出时编辑区占据全部可视空间）
  const [focusMode, setFocusMode] = useState(false);
  // 移动端：键盘弹出检测（智能折叠面包屑/底状态条/右面板）
  // Android 上 windowSoftInputMode=adjustNothing，visualViewport 不会变化，
  // 因此以 @capacitor/keyboard 事件为主、visualViewport 兜底。
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const prevKeyboardOpenRef = useRef(false);
  // 全屏专注编辑模式下的可视区域高度（跟随 visualViewport.height，避免被键盘遮挡）
  const [focusModeViewportHeight, setFocusModeViewportHeight] = useState<number>(
    typeof window !== 'undefined' && window.visualViewport
      ? window.visualViewport.height
      : typeof window !== 'undefined' ? window.innerHeight : 800
  );
  // 专注模式计时器：每次进入从 0 开始，仅展示不影响编辑
  const [focusElapsedSec, setFocusElapsedSec] = useState(0);
  useEffect(() => {
    if (!focusMode) {
      setFocusElapsedSec(0);
      return;
    }
    setFocusElapsedSec(0);
    const startedAt = Date.now();
    const timerId = window.setInterval(() => {
      setFocusElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timerId);
  }, [focusMode]);

  // 专注模式全屏状态（左上角按钮按是否全屏显示不同图标）
  const [isFocusFullscreen, setIsFocusFullscreen] = useState(false);
  const focusFullscreenRef = useRef(false);
  focusFullscreenRef.current = isFocusFullscreen;

  useEffect(() => {
    if (!focusMode) return;
    let cancelled = false;
    const api = window.electronAPI as unknown as {
      isFullScreen?: () => Promise<boolean>;
      onFullScreenStateChange?: (cb: (isFull: boolean) => void) => () => void;
      toggleFullScreen?: () => void;
    };
    const syncFromDocument = () => {
      // 没有 Electron 全屏桥接时（Web / Android），用 Fullscreen API 状态兜底
      if (!api?.onFullScreenStateChange) {
        setIsFocusFullscreen(!!document.fullscreenElement);
      }
    };
    api
      ?.isFullScreen?.()
      .then((v) => {
        if (!cancelled) setIsFocusFullscreen(!!v);
      })
      .catch(() => {});
    const unsubscribe = api?.onFullScreenStateChange?.((v) => {
      if (!cancelled) setIsFocusFullscreen(!!v);
    });
    document.addEventListener('fullscreenchange', syncFromDocument);
    // 兜底：部分平台全屏切换不一定派发事件，窗口尺寸变化后回查真实全屏状态
    let resizeTimer: number | undefined;
    const onWindowResize = () => {
      if (!api?.isFullScreen) return;
      if (resizeTimer) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        api
          .isFullScreen?.()
          .then((v) => {
            if (!cancelled) setIsFocusFullscreen(!!v);
          })
          .catch(() => {});
      }, 120);
    };
    window.addEventListener('resize', onWindowResize);
    return () => {
      cancelled = true;
      unsubscribe?.();
      if (resizeTimer) window.clearTimeout(resizeTimer);
      window.removeEventListener('resize', onWindowResize);
      document.removeEventListener('fullscreenchange', syncFromDocument);
      // 退出专注模式时，如果当前处于全屏则一并退出全屏
      if (focusFullscreenRef.current) {
        if (api?.toggleFullScreen) {
          api.toggleFullScreen();
        } else if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => {});
        }
      }
      setIsFocusFullscreen(false);
    };
  }, [focusMode]);

  const toggleFocusFullscreen = async () => {
    const api = window.electronAPI as unknown as {
      toggleFullScreen?: () => void;
      isFullScreen?: () => Promise<boolean>;
    };
    if (api?.toggleFullScreen) {
      // 立即切换图标，随后回查主进程真实全屏状态兜底
      const next = !focusFullscreenRef.current;
      setIsFocusFullscreen(next);
      api.toggleFullScreen();
      const sync = () => {
        api
          .isFullScreen?.()
          .then((v) => setIsFocusFullscreen(!!v))
          .catch(() => {});
      };
      window.setTimeout(sync, 120);
      window.setTimeout(sync, 420);
      return;
    }
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        setIsFocusFullscreen(false);
      } else if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
        setIsFocusFullscreen(!!document.fullscreenElement);
      }
    } catch {
      // 平台不支持 Fullscreen API 时忽略
    }
  };

  useEffect(() => {
    const onResize = () => setIsMobile(isCapacitor || window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!isMobile) return;
    let nativeHeight = 0;
    const apply = () => {
      const vvGap = window.visualViewport
        ? window.innerHeight - window.visualViewport.height
        : 0;
      const isOpen = nativeHeight > 100 || vvGap > 100;
      setKeyboardOpen(isOpen);
      setFocusModeViewportHeight(
        window.visualViewport ? window.visualViewport.height : window.innerHeight,
      );
      // 键盘弹出时自动收起右面板，避免挤占编辑区；
      // 但焦点本来就在面板内（如在面板里输入搜索词）时保持展开，
      // 否则面板会被卸载 → 焦点丢失 → 键盘收起，用户无法在面板里输入。
      if (isOpen && mobilePanelOpen) {
        const active = document.activeElement as HTMLElement | null;
        const inPanel = !!active?.closest?.('[data-mobile-panel]');
        if (!inPanel) setMobilePanelOpen(false);
      }
      // 键盘刚弹出时，把光标所在位置滚动到可视区内（布局收缩后容易把光标留在下方）
      if (isOpen && !prevKeyboardOpenRef.current) {
        window.setTimeout(() => {
          try {
            const sel = window.getSelection();
            if (!sel || sel.rangeCount === 0) return;
            const node = sel.getRangeAt(0).startContainer;
            const el =
              node.nodeType === Node.TEXT_NODE
                ? (node.parentElement as HTMLElement | null)
                : (node as HTMLElement);
            el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          } catch {
            /* 忽略：选区不可用时不影响输入 */
          }
        }, 240);
      }
      prevKeyboardOpenRef.current = isOpen;
    };
    const listeners = isCapacitor
      ? [
          Keyboard.addListener('keyboardWillShow', (info) => {
            nativeHeight = info.keyboardHeight;
            apply();
          }),
          Keyboard.addListener('keyboardDidShow', (info) => {
            nativeHeight = info.keyboardHeight;
            apply();
          }),
          Keyboard.addListener('keyboardWillHide', () => {
            nativeHeight = 0;
            apply();
          }),
        ]
      : [];
    const vv = window.visualViewport;
    if (vv) {
      vv.addEventListener('resize', apply);
      vv.addEventListener('scroll', apply);
    }
    return () => {
      listeners.forEach((p) => p.then((l) => l.remove()).catch(() => {}));
      if (vv) {
        vv.removeEventListener('resize', apply);
        vv.removeEventListener('scroll', apply);
      }
      prevKeyboardOpenRef.current = false;
    };
  }, [isMobile, mobilePanelOpen]);

  // Android 物理返回键：优先关闭移动端抽屉/面板/专注模式，而不是直接退页或退出应用
  useEffect(() => {
    if (!isMobile) return;
    const onAndroidBack = (e: Event) => {
      if (leftDrawerOpen) {
        e.preventDefault();
        setLeftDrawerOpen(false);
        return;
      }
      if (mobilePanelOpen) {
        e.preventDefault();
        setMobilePanelOpen(false);
        return;
      }
      if (focusMode) {
        e.preventDefault();
        setFocusMode(false);
      }
    };
    window.addEventListener('anke:android-back', onAndroidBack);
    return () => window.removeEventListener('anke:android-back', onAndroidBack);
  }, [isMobile, leftDrawerOpen, mobilePanelOpen, focusMode]);

  // 专注模式：桌面端按 Esc 退出
  useEffect(() => {
    if (!focusMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFocusMode(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [focusMode]);

  return {
    isMobile,
    leftDrawerOpen,
    setLeftDrawerOpen,
    mobilePanelOpen,
    setMobilePanelOpen,
    focusMode,
    setFocusMode,
    keyboardOpen,
    focusModeViewportHeight,
    focusElapsedSec,
    isFocusFullscreen,
    toggleFocusFullscreen,
  };
}
