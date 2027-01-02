// 作品级骰子历史读写 facade
//
// 数据归属：每条记录都保存在对应安科作品的 dice.json（桌面端）或
// stories.dice_history（浏览器 / Android IndexedDB）中，各作品完全隔离。
// ============================================================

import type { DiceHistoryRecord } from '../store/diceHistoryStore';
import { BROWSER_DB, isBrowserDBAvailable } from './browserIndexedDB';

const memoryDiceHistory = new Map<string, DiceHistoryRecord[]>();

export async function getStoryDiceHistory(storyId: string): Promise<DiceHistoryRecord[]> {
  if (!storyId) return [];
  if (window.dbAPI?.getStoryDiceHistory) {
    const rows = await window.dbAPI.getStoryDiceHistory(storyId);
    return Array.isArray(rows) ? (rows as DiceHistoryRecord[]) : [];
  }
  if (isBrowserDBAvailable()) {
    const rows = await (BROWSER_DB as any).getStoryDiceHistory(storyId);
    return Array.isArray(rows) ? (rows as DiceHistoryRecord[]) : [];
  }
  return [...(memoryDiceHistory.get(storyId) ?? [])];
}

export async function setStoryDiceHistory(
  storyId: string,
  records: DiceHistoryRecord[],
): Promise<boolean> {
  if (!storyId) return false;
  const safe = Array.isArray(records) ? records : [];
  if (window.dbAPI?.setStoryDiceHistory) {
    return !!(await window.dbAPI.setStoryDiceHistory(storyId, safe));
  }
  if (isBrowserDBAvailable()) {
    return !!(await (BROWSER_DB as any).setStoryDiceHistory(storyId, safe));
  }
  memoryDiceHistory.set(storyId, safe);
  return true;
}
