/**
 * 人物属性等级换算（E / D / C / B / A / S）
 *
 * 规则以用户设置的 S 级阈值为基准：
 * - S：>= 100% S
 * - A：>= 80% S
 * - B：>= 60% S
 * - C：>= 40% S
 * - D：>= 20% S
 * - E：< 20% S
 * 属性值可以超过 S；雷达图按 S 封顶显示，但列表会保留原始数值。
 * 同时兼容用户直接填写字母等级（S/A/B/C/D/E、S+、SS、F 等）。
 */
export type AttributeGrade = 'E' | 'D' | 'C' | 'B' | 'A' | 'S';

export const ATTRIBUTE_GRADES: AttributeGrade[] = ['E', 'D', 'C', 'B', 'A', 'S'];

/** 字母等级在雷达图上的代表比例 */
const LETTER_RATIO: Record<AttributeGrade, number> = {
  E: 0.1,
  D: 0.3,
  C: 0.5,
  B: 0.7,
  A: 0.9,
  S: 1,
};

export interface AttributeGradeResult {
  grade: AttributeGrade;
  /** 0~1，用于雷达图与进度条（超过 S 时封顶为 1） */
  ratio: number;
  /** 解析出的原始数值（字母等级时为 null） */
  numeric: number | null;
  raw: string;
  isLetter: boolean;
}

export function normalizeAttributeSValue(value: unknown): number {
  const n = typeof value === 'number' ? value : parseFloat(String(value ?? ''));
  if (!Number.isFinite(n) || n <= 0) return 100;
  return n;
}

export function resolveAttributeGrade(raw: unknown, sValue: number): AttributeGradeResult | null {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const safeS = normalizeAttributeSValue(sValue);

  // 优先解析数字：支持 "80"、"80/100"、"力量80" 等
  const num = text.match(/-?\d+(?:\.\d+)?/);
  if (num) {
    const n = parseFloat(num[0]);
    if (!Number.isFinite(n)) return null;
    const value = Math.max(0, n);
    const ratio = Math.min(1, value / safeS);
    let grade: AttributeGrade;
    if (value >= safeS) grade = 'S';
    else if (value >= safeS * 0.8) grade = 'A';
    else if (value >= safeS * 0.6) grade = 'B';
    else if (value >= safeS * 0.4) grade = 'C';
    else if (value >= safeS * 0.2) grade = 'D';
    else grade = 'E';
    return { grade, ratio, numeric: value, raw: text, isLetter: false };
  }

  // 字母等级：S+ / SS / S 视为 S；F 视为 E
  const upper = text.toUpperCase().replace(/\s+/g, '');
  if (upper.startsWith('S')) {
    return { grade: 'S', ratio: 1, numeric: null, raw: text, isLetter: true };
  }
  const first = upper[0] as AttributeGrade;
  if (ATTRIBUTE_GRADES.includes(first)) {
    return {
      grade: first,
      ratio: LETTER_RATIO[first],
      numeric: null,
      raw: text,
      isLetter: true,
    };
  }
  if (upper.startsWith('F')) {
    return { grade: 'E', ratio: LETTER_RATIO.E, numeric: null, raw: text, isLetter: true };
  }
  return null;
}
