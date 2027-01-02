// ============================================================
// 本地存储统一登记表
//
// 应用的结构化数据（作品 / 角色 / 章节 / 节等）由 IndexedDB 或
// Electron SQLite 持久化；localStorage 只保存轻量偏好与 UI 状态。
//
// 这里集中登记所有 localStorage key，并提供容错读写工具：
//   - 隐私模式 / 磁盘配额不足时 setItem 会抛错，统一吞掉返回 false
//   - JSON 解析失败时回退到默认值，避免脏数据导致启动白屏
// ============================================================

export const STORAGE_KEYS = {
  /** 主题模式（light / dark），themeStore 写入 */
  themeMode: 'anke:theme-mode',
  /** 移动端主题选择意图（light / dark / system） */
  themeChoice: 'anke:theme-choice',
  /** zustand persist：全局设置 */
  settings: 'anke-creator-settings',
  /** 编辑界面按节记忆的滚动位置 */
  sectionScrollPositions: 'anke:section-scroll-positions',
  /** 安价抓取历史 */
  anjiaHistory: 'anjia-history',
  /** 本地上传提示弹窗「不再提示」 */
  localImageWarningDismissed: 'anke-creator-image-warning-dismissed',
  /** 创作日志每日字数目标（按作品区分，实际 key 需拼接 storyId） */
  creationGoalPrefix: 'anke:creation-goal:',
  /** 按时发布更新任务与历史记录 */
  ngaScheduler: 'anke-creator-nga-scheduler',
  /** 编辑界面右栏「预制排版」模板 */
  presetLayouts: 'anke:preset-layouts',
  /** 新手教程动画是否已首次体验 */
  onboardingSeen: 'anke:onboarding-seen',
} as const;

function getStorage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

/** 读取原始字符串；不可用或异常时返回 null */
export function readRaw(key: string): string | null {
  try {
    return getStorage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** 写入原始字符串；容量不足 / 隐私模式等异常时返回 false */
export function writeRaw(key: string, value: string): boolean {
  try {
    const storage = getStorage();
    if (!storage) return false;
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/** 删除 key；异常时忽略 */
export function removeRaw(key: string): void {
  try {
    getStorage()?.removeItem(key);
  } catch {
    // ignore
  }
}

/** 读取并解析 JSON；解析失败 / 类型不符时返回 fallback */
export function readJSON<T>(key: string, fallback: T): T {
  const raw = readRaw(key);
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as T;
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

/** 序列化并写入 JSON；失败时返回 false（调用方可决定是否提示） */
export function writeJSON(key: string, value: unknown): boolean {
  try {
    return writeRaw(key, JSON.stringify(value));
  } catch {
    return false;
  }
}
