import { create } from 'zustand';
import { normalizeDiceDisplayText } from '../utils/diceEngine';
import { getStoryDiceHistory, setStoryDiceHistory } from '../db/diceHistory';
import { readRaw, removeRaw } from '../utils/storageKeys';

export interface DiceHistoryRecord {
  id: string;
  timestamp: number;
  storyId: string;            // 所属 storyId
  diceName: string;
  diceType: string;          // e.g. "1d10" / "选项骰(10面)"
  result: string;            // 简短结果，如 "D10 = 8" 或 "3D6=2+5+3=10"
  resultDetail: string;      // 详细结果（例如命中了哪个选项 / 修饰符）
  sectionId: string;
  sectionTitle: string;
  payloadSnapshot: string;   // 掷骰后完整 data-payload JSON 字符串，供定位卡片
}

const MAX_RECORDS_PER_STORY = 200;
const LEGACY_STORAGE_KEY = 'anke-creator-dice-history';

interface DiceHistoryState {
  /** 当前已加载记录所属的作品；切换作品时立即重置，避免串作品 */
  storyId: string | null;
  /** 仅保存当前作品的骰子记录 */
  records: DiceHistoryRecord[];
  loading: boolean;
  /** 加载指定作品的骰子历史（每部作品独立保存在自己的作品数据中） */
  loadForStory: (storyId: string | null) => Promise<void>;
  addRecord: (r: DiceHistoryRecord) => void;
  addRecords: (records: DiceHistoryRecord[]) => void;
  clearAll: () => void;
  removeRecord: (id: string) => void;
}

function genId(): string {
  return `dhr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

// 串行持久化队列，避免连续掷骰/删除时的并发写覆盖
let persistChain: Promise<unknown> = Promise.resolve();
function persistRecords(storyId: string, records: DiceHistoryRecord[]): void {
  if (!storyId) return;
  const snapshot = [...records];
  persistChain = persistChain
    .then(() => setStoryDiceHistory(storyId, snapshot))
    .catch((e) => {
      console.warn('[diceHistory] 保存作品骰子记录失败:', e);
    });
}

/** 兼容旧版全局 localStorage 历史：首次打开作品时把属于该作品的记录迁入作品数据 */
function migrateLegacyRecords(storyId: string): DiceHistoryRecord[] {
  const raw = readRaw(LEGACY_STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { state?: { records?: DiceHistoryRecord[] } };
    const all = Array.isArray(parsed?.state?.records) ? parsed.state.records : [];
    const mine = all
      .filter((r) => r && r.storyId === storyId)
      .map((r) => ({ ...r, id: r.id || genId() }));
    if (mine.length > 0) {
      const remain = all.filter((r) => !r || r.storyId !== storyId);
      if (remain.length === 0) removeRaw(LEGACY_STORAGE_KEY);
      else {
        try {
          localStorage.setItem(
            LEGACY_STORAGE_KEY,
            JSON.stringify({ ...parsed, state: { ...(parsed as any).state, records: remain } }),
          );
        } catch {
          // ignore
        }
      }
    }
    return mine.slice(0, MAX_RECORDS_PER_STORY);
  } catch {
    return [];
  }
}

let loadToken = 0;

export const useDiceHistoryStore = create<DiceHistoryState>()((set, get) => ({
  storyId: null,
  records: [],
  loading: false,

  loadForStory: async (storyId) => {
    const token = ++loadToken;
    if (!storyId) {
      set({ storyId: null, records: [], loading: false });
      return;
    }
    // 切作品时立即清空旧作品记录，防止界面短暂显示上一个作品的骰子历史
    set({ storyId, records: [], loading: true });
    let rows: DiceHistoryRecord[] = [];
    try {
      rows = await getStoryDiceHistory(storyId);
    } catch (e) {
      console.warn('[diceHistory] 读取作品骰子记录失败:', e);
      rows = [];
    }
    if (rows.length === 0) {
      const legacy = migrateLegacyRecords(storyId);
      if (legacy.length > 0) {
        rows = legacy;
        persistRecords(storyId, rows);
      }
    }
    // 加载令牌：快速切换作品时丢弃迟到的旧作品响应
    if (token !== loadToken || get().storyId !== storyId) return;
    set({ records: rows.slice(0, MAX_RECORDS_PER_STORY), loading: false });
  },

  addRecord: (r) => {
    const sid = get().storyId || r.storyId || '';
    if (!sid) return;
    const record = { ...r, storyId: sid, id: r.id || genId() };
    const next = [record, ...get().records.filter((x) => x.id !== record.id)].slice(
      0,
      MAX_RECORDS_PER_STORY,
    );
    set({ records: next });
    persistRecords(sid, next);
  },

  addRecords: (incoming) => {
    if (!Array.isArray(incoming) || incoming.length === 0) return;
    const sid = get().storyId || incoming[0]?.storyId || '';
    if (!sid) return;
    const existingIds = new Set(get().records.map((r) => r.id));
    const normalized = incoming
      .map((r) => ({ ...r, storyId: sid, id: r.id || genId() }))
      .filter((r) => !existingIds.has(r.id));
    if (normalized.length === 0) return;
    const next = [...normalized, ...get().records].slice(0, MAX_RECORDS_PER_STORY);
    set({ records: next });
    persistRecords(sid, next);
  },

  clearAll: () => {
    const sid = get().storyId;
    set({ records: [] });
    if (sid) persistRecords(sid, []);
  },

  removeRecord: (id) => {
    const sid = get().storyId;
    const next = get().records.filter((r) => r.id !== id);
    set({ records: next });
    if (sid) persistRecords(sid, next);
  },
}));

/** 工具：从骰子 payload + 节信息构建一条记录 */
export function buildDiceHistoryRecord(params: {
  payload: any;
  storyId: string;
  sectionId: string;
  sectionTitle: string;
}): DiceHistoryRecord | null {
  const { payload, storyId, sectionId, sectionTitle } = params;
  if (!payload || !payload.config) return null;
  const cfg: any = payload.config;
  const last: any = payload.lastResult;
  if (!last) return null;

  const kind: string = cfg.kind || 'option';
  const diceName: string = cfg.name || '骰子';

  let diceType: string;
  let result: string;
  let resultDetail: string;

  if (kind === 'numeric' && cfg.expression) {
    // 表达式模式：diceType 为表达式原文，result/detail 使用 displayText
    const expr = String(cfg.expression).trim();
    diceType = expr;
    const total: number = typeof last.total === 'number' ? last.total : 0;
    if (typeof last.displayText === 'string' && last.displayText) {
      const normalized = normalizeDiceDisplayText(last.displayText);
      result = normalized;
      resultDetail = normalized;
    } else {
      result = `${expr} = ${total}`;
      resultDetail = `掷出 ${total}`;
    }
  } else if (kind === 'numeric') {
    const count = Math.max(1, Math.min(10, Math.floor(cfg.count ?? 1)));
    const faces = Math.max(1, Math.min(1000, Math.floor(cfg.numericFaces ?? 100)));
    const modifier = Math.floor(cfg.modifier ?? 0);
    const modStr =
      modifier === 0 ? '' : modifier > 0 ? `+${modifier}` : `${modifier}`;
    diceType = `${count}d${faces}${modStr}`;

    const total: number = typeof last.total === 'number' ? last.total : 0;
    const rolls: number[] = Array.isArray(last.rolls) ? last.rolls : [total];
    if (count === 1 && modifier === 0) {
      result = `D${faces} = ${total}`;
      resultDetail = `掷出 ${total}`;
    } else {
      result = `${count > 1 ? count : ''}D${faces}${modStr}=${rolls.join('+')}${
        modifier === 0 ? '' : modifier > 0 ? `+${modifier}` : modifier
      }=${total}`;
      resultDetail = `各骰：${rolls.join(', ')}${modifier ? `，修饰符：${modStr}` : ''}，合计：${total}`;
    }
  } else {
    // 选项骰
    const faces = Math.max(1, Math.floor(cfg.faces ?? 2));
    diceType = `选项骰(${faces}面)`;
    const value: number = typeof last.total === 'number' ? last.total : (last.rolls?.[0] ?? 0);
    result = `D${faces} = ${value}`;
    if (last.hitOptionContent) {
      resultDetail = `命中：${last.hitOptionContent}`;
    } else {
      resultDetail = `掷出 ${value}（无匹配选项）`;
    }
  }

  return {
    id: genId(),
    timestamp: typeof last.timestamp === 'number' ? last.timestamp : Date.now(),
    storyId: storyId || '',
    diceName,
    diceType,
    result,
    resultDetail,
    sectionId,
    sectionTitle,
    payloadSnapshot: JSON.stringify(payload),
  };
}
