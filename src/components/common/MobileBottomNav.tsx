// ============================================================
// 移动端底部导航栏（仅 Android / iOS Capacitor 平台显示）
// - 4 Tab：首页 / 作品 / 资源 / 更多
// - "更多" 弹 BottomSheet 收纳次要功能（找安价/收集安价/教程/关于作者/设置/主题）
// - 桌面端（isElectron / isWeb）整个组件不渲染
// - 编辑入口已分离到 WorksListPage：用户先点"作品" tab → 点开作品 → 进入编辑区
// ============================================================

import { useEffect, useMemo, useState } from 'react';
import { isCapacitor } from '../../utils/platform';
import { STORAGE_KEYS, readRaw, removeRaw, writeRaw } from '../../utils/storageKeys';
import { useThemeStore } from '../../store/themeStore';
import { Icon, type IconName } from './Icon';
import { SettingsDialog } from './SettingsDialog';

type Route =
  | 'home'
  | 'works'
  | 'editor'
  | 'reader'
  | 'resource-library'
  | 'tutorial'
  | 'anjia-collect'
  | 'anke-collect'
  | 'find-anke'
  | 'dice-playground'
  | 'creation-log'
  | 'wheel-playground'
  | 'discovery'
  | 'playground';

interface MobileBottomNavProps {
  route: Route;
  onChangeRoute: (route: Route) => void;
  onShowAuthor: () => void;
  hasActiveStory: boolean;
}

interface TabItem {
  key: Route | 'more';
  label: string;
  icon: IconName;
}

const TABS: TabItem[] = [
  { key: 'home', label: '首页', icon: 'home' },
  { key: 'works', label: '作品', icon: 'book' },
  { key: 'resource-library', label: '资源', icon: 'folder' },
  { key: 'more', label: '更多', icon: 'menu' },
];

type MoreItemKey = 'anjia-collect' | 'anke-collect' | 'find-anke' | 'tutorial' | 'author' | 'settings';
type ThemeChoice = 'light' | 'dark' | 'system';

const MORE_ITEMS: Array<{ key: MoreItemKey; label: string; icon: IconName }> = [
  { key: 'anjia-collect', label: '收集安价', icon: 'scroll' },
  { key: 'anke-collect', label: '收集安科', icon: 'download' },
  { key: 'find-anke', label: '寻找安科', icon: 'search' },
  { key: 'tutorial', label: '使用教程', icon: 'book' },
  { key: 'author', label: '关于作者', icon: 'user' },
  { key: 'settings', label: '设置', icon: 'settings' },
];

const THEME_OPTIONS: Array<{ key: ThemeChoice; label: string; icon: IconName }> = [
  { key: 'light', label: '亮色', icon: 'sun' },
  { key: 'dark', label: '暗色', icon: 'moon' },
  { key: 'system', label: '跟随系统', icon: 'monitor' },
];

// 记录用户的主题选择意图（与 themeStore 的 themeMode 分开存）
const THEME_CHOICE_KEY = STORAGE_KEYS.themeChoice;

function readThemeChoice(): ThemeChoice {
  try {
    if (typeof localStorage === 'undefined') return 'system';
    const v = readRaw(THEME_CHOICE_KEY);
    if (v === 'light' || v === 'dark' || v === 'system') return v;
    // 没有显式 choice 时：若 store 已写入具体 mode（桌面端 toggle 留下的），沿用之
    const mode = readRaw(STORAGE_KEYS.themeMode);
    if (mode === 'light' || mode === 'dark') return mode;
  } catch {
    // ignore
  }
  return 'system';
}

export function MobileBottomNav({ route, onChangeRoute, onShowAuthor, hasActiveStory }: MobileBottomNavProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [themeChoice, setThemeChoice] = useState<ThemeChoice>(readThemeChoice);
  const { setMode } = useThemeStore();

  // "跟随系统" 时监听系统主题变化，自动跟随
  useEffect(() => {
    if (themeChoice !== 'system') return;
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => {
      setMode(e.matches ? 'dark' : 'light');
    };
    mql.addEventListener?.('change', handler);
    return () => mql.removeEventListener?.('change', handler);
  }, [themeChoice, setMode]);

  // 安卓端收集安价/收集安科已支持本机抓取（CapacitorHttp），
  // 仅"寻找安科"仍依赖桌面端搜索能力，继续隐藏
  const visibleMoreItems = useMemo(
    () => MORE_ITEMS.filter((it) => it.key !== 'find-anke'),
    [],
  );

  // Android 物理返回键：优先收起"更多"面板，而不是直接退页
  useEffect(() => {
    if (!isCapacitor) return;
    const onAndroidBack = (e: Event) => {
      if (moreOpen) {
        e.preventDefault();
        setMoreOpen(false);
      }
    };
    window.addEventListener('anke:android-back', onAndroidBack);
    return () => window.removeEventListener('anke:android-back', onAndroidBack);
  }, [moreOpen]);

  // 桌面端不渲染
  if (!isCapacitor) return null;

  const handleTabClick = (key: Route | 'more') => {
    if (key === 'more') {
      setMoreOpen((v) => !v);
      return;
    }
    setMoreOpen(false);
    onChangeRoute(key);
  };

  const handleMoreItem = (key: MoreItemKey) => {
    if (key === 'settings') {
      setMoreOpen(false);
      setShowSettings(true);
      return;
    }
    setMoreOpen(false);
    if (key === 'author') {
      onShowAuthor();
    } else {
      onChangeRoute(key);
    }
  };

  const handleThemeChoice = (choice: ThemeChoice) => {
    setThemeChoice(choice);
    writeRaw(THEME_CHOICE_KEY, choice);
    if (choice === 'system') {
      // 清除显式 mode，让主题跟随系统；用当前系统偏好写入一次以同步 store
      removeRaw(STORAGE_KEYS.themeMode);
      const sysDark =
        typeof window !== 'undefined' && window.matchMedia
          ? window.matchMedia('(prefers-color-scheme: dark)').matches
          : false;
      setMode(sysDark ? 'dark' : 'light');
    } else {
      setMode(choice);
    }
  };

  const isActive = (key: Route | 'more') => {
    if (key === 'more') {
      return moreOpen || route === 'tutorial' || route === 'anjia-collect' || route === 'anke-collect' || route === 'find-anke';
    }
    return route === key;
  };

  // 所有 tab 都可点：编辑入口已从 tabbar 移除，用户从"作品" tab 进入编辑区
  const isDisabled = (_key: Route) => false;

  return (
    <>
      {/* BottomSheet 遮罩（仅"更多"打开时） */}
      {moreOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/40 md:hidden"
          onClick={() => setMoreOpen(false)}
        />
      )}

      {/* BottomSheet 内容 */}
      {moreOpen && (
        <div
          className="an-card fixed left-0 right-0 bottom-[64px] z-40 mx-2 mb-2 rounded-[var(--an-radius-md)] p-3 md:hidden"
          style={{ boxShadow: 'var(--an-shadow-pop-lg), var(--an-shadow-soft)' }}
        >
          <div className="text-[var(--an-ink-soft)] text-xs text-center mb-2 font-semibold">
            更多功能
          </div>
          <div
            className="overflow-y-auto"
            style={{ maxHeight: '60vh', WebkitOverflowScrolling: 'touch' }}
          >
            <div className="grid grid-cols-2 gap-2">
              {visibleMoreItems.map((item) => (
                <button
                  key={item.key}
                  onClick={() => handleMoreItem(item.key)}
                  className="flex flex-col items-center justify-center gap-1.5 py-3 rounded-[var(--an-radius-sm)] active:opacity-70 text-[var(--an-ink)]"
                  style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)' }}
                >
                  <span className="flex justify-center"><Icon name={item.icon} size={22} /></span>
                  <span className="text-[var(--text-primary)] text-[11.5px] leading-none">
                    {item.label}
                  </span>
                </button>
              ))}
            </div>

            {/* 主题切换 */}
            <div className="mt-3">
              <div
                className="text-[var(--an-ink-soft)] text-[12px] mb-1.5 px-1 font-semibold"
              >
                主题
              </div>
              <div className="grid grid-cols-3 gap-2">
                {THEME_OPTIONS.map((opt) => {
                  const active = themeChoice === opt.key;
                  return (
                    <button
                      key={opt.key}
                      onClick={() => handleThemeChoice(opt.key)}
                      className="flex flex-col items-center gap-1 py-2.5 rounded-[var(--an-radius-sm)] active:opacity-70 transition-colors"
                      style={{
                        background: active ? 'var(--an-pink)' : 'var(--an-card)',
                        border: `2px solid ${active ? 'var(--an-ink)' : 'var(--an-ink-faint)'}`,
                        boxShadow: active ? '0 2px 0 var(--an-ink)' : 'none',
                      }}
                    >
                      <span className="flex justify-center"><Icon name={opt.icon} size={20} /></span>
                      <span
                        className="text-[12px]"
                        style={{
                          color: active ? 'var(--text-on-accent)' : 'var(--text-primary)',
                        }}
                      >
                        {opt.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 底部导航栏（仅移动端） */}
      <nav
        className="mobile-bottom-nav fixed bottom-0 left-0 right-0 z-40 flex md:hidden"
        style={{
          background: 'var(--an-paper-2)',
          borderTop: '2px solid var(--an-ink)',
          paddingBottom: 'env(safe-area-inset-bottom, 0)',
        }}
      >
        {TABS.map((tab) => {
          const active = isActive(tab.key);
          const disabled = tab.key !== 'more' && isDisabled(tab.key as Route);
          return (
            <button
              key={tab.key}
              onClick={() => !disabled && handleTabClick(tab.key)}
              disabled={disabled}
              className="flex-1 flex flex-col items-center justify-center active:scale-90 active:opacity-70 disabled:opacity-30 transition-transform"
              style={{
                color: active ? 'var(--an-pink)' : 'var(--an-ink-soft)',
                minHeight: 56,
                gap: 3,
                paddingTop: 5,
                paddingBottom: 5,
                borderTop: active ? '3px solid var(--an-pink)' : '3px solid transparent',
                fontWeight: active ? 700 : 500,
              }}
            >
              <span className="flex justify-center"><Icon name={tab.icon} size={21} /></span>
              <span className="leading-none" style={{ fontSize: 11, letterSpacing: '0.02em' }}>
                {tab.label}
              </span>
            </button>
          );
        })}
      </nav>

      {/* 设置弹窗（复用桌面端 TitleBar 的 SettingsDialog） */}
      {showSettings && <SettingsDialog open={showSettings} onClose={() => setShowSettings(false)} />}
    </>
  );
}
