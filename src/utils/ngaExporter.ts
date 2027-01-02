// ============================================================
// 安科作者助手 - NGA 发帖代码导出器（节级）
//
// 把单节（section）的内容（HTML 字符串）转换为 NGA 论坛可直接
// 粘贴的 BBCode。沿用项目内置 [b]/[i]/[u]/[color]/[size]/[font]/
// [quote]/[collapse]/[img]/[list]/[url]/[sup]/[sub] 等标签。
// ============================================================

import type { Character, Section, Story, DiceConfig, DiceResult, DiceStyleConfig, DiceTextStyle } from '../types';
import { htmlToNGABBCode, cssColorToNga, cssFontToNga, ptToSizePercent } from './ngaHtmlToBBCode';
import { normalizeDiceDisplayText } from './diceEngine';

const DEFAULT_SECTION_SEPARATOR = '\n\n';

const DEFAULT_CHARACTER_COLORS = [
  'red',
  'blue',
  'green',
  'orange',
  'purple',
  'skyblue',
  'pink',
  'yellow',
];

/** 把 DiceTextStyle 转为 NGA BBCode 内联标签包裹。
 *  顺序：先 color/size/font（外层），再 b/i/u/del（内层）。
 *  只为 true 的布尔属性添加标签，避免空标签。 */
function diceTextStyleToBBCode(text: string, style: DiceTextStyle | undefined): string {
  if (!style) return text;
  let result = text;
  if (style.color) {
    const ngaName = cssColorToNga(style.color);
    if (ngaName) result = `[color=${ngaName}]${result}[/color]`;
  }
  if (style.fontSize) {
    const pct = ptToSizePercent(style.fontSize);
    if (pct) result = `[size=${pct}]${result}[/size]`;
  }
  if (style.fontFamily) {
    const ngaFont = cssFontToNga(style.fontFamily);
    if (ngaFont) result = `[font=${ngaFont}]${result}[/font]`;
  }
  if (style.bold) result = `[b]${result}[/b]`;
  if (style.italic) result = `[i]${result}[/i]`;
  if (style.underline) result = `[u]${result}[/u]`;
  if (style.strike) result = `[del]${result}[/del]`;
  return result;
}

/** 选项前面的骰点标签：优先使用 displayValue，旧数据无该字段时用 values 压缩生成 */
function formatOptionPointLabel(opt: {
  displayValue?: string;
  values?: number[];
}): string {
  const dv = String(opt.displayValue ?? '').trim();
  if (dv) return dv;
  const vals = [...new Set(opt.values ?? [])].sort((a, b) => a - b);
  if (vals.length === 0) return '';
  const parts: string[] = [];
  let i = 0;
  while (i < vals.length) {
    let j = i;
    while (j + 1 < vals.length && vals[j + 1] === vals[j] + 1) j += 1;
    if (j === i) parts.push(String(vals[i]));
    else if (j === i + 1) parts.push(`${vals[i]},${vals[j]}`);
    else parts.push(`${vals[i]}-${vals[j]}`);
    i = j + 1;
  }
  return parts.join(',');
}

/** 单个骰子 → NGA BBCode 折叠/引用块。
 *  - 数值骰子：始终 [b]标题ROLL 1dN=…[/b]
 *  - 选项骰子：
 *      options ≤ 10 → [quote]…[/quote] 包裹，首/末各一行 [b]…ROLL…[/b]，命中项 [b]…[/b]
 *      options >  10 → [collapse=标题ROLL 1dN=…]…[/collapse] 包裹，命中项 [b]…[/b]
 *  - 需求4:若 payload.style 存在，按用户配置的样式包裹对应文本
 *  由 ngaHtmlToBBCode 在转换 dice-card 节点时调用。 */
export function renderDiceBlock(
  payload: { config: DiceConfig; lastResult: DiceResult | null; style?: DiceStyleConfig },
  opts: { mark_hit?: boolean } = {},
): string {
  const cfg = payload.config;
  const last = payload.lastResult;
  const style = payload.style;
  const markHit = opts.mark_hit ?? true;
  const kind = cfg.kind || 'option';

  const name = (cfg.name || '').trim();

  if (kind === 'option') {
    const faces = Math.max(1, Math.floor(cfg.faces ?? 2));
    const optsArr = cfg.options || [];
    if (optsArr.length === 0) {
      return `[b]（未配置选项）[/b]`;
    }
    // 按 value 升序
    const sorted = [...optsArr].sort(
      (a, b) => Math.min(...a.values) - Math.min(...b.values),
    );
    const value = last ? last.total : faces;
    const rollText = last ? `ROLL 1d${faces}=${value}` : `ROLL 1d${faces}=?`;
    const lines: string[] = [];
    // 首行：标题（不含 ROLL），空标题则跳过（名称行不应用 resultText，与 DOM 一致）
    if (name) lines.push(`[b]${name}[/b]`);
    sorted.forEach((opt) => {
      const lo = Math.min(...opt.values);
      const hi = Math.max(...opt.values);
      const isHit =
        markHit && last && last.total >= lo && last.total <= hi;
      // 选项文本包含每个选项前面的骰点，例如「1. 去学校」
      const pointLabel = formatOptionPointLabel(opt);
      const optionText = pointLabel ? `${pointLabel}. ${opt.content}` : opt.content;
      if (isHit) {
        // 命中选项：有 style 时应用 selectedOption（合并默认 bold:true），否则默认 [b]
        lines.push(
          style?.selectedOption
            ? diceTextStyleToBBCode(optionText, { bold: true, ...style.selectedOption })
            : `[b]${optionText}[/b]`,
        );
      } else {
        // 未命中选项：有 style 时应用 unselectedOption，否则纯文本
        lines.push(
          style?.unselectedOption
            ? diceTextStyleToBBCode(optionText, style.unselectedOption)
            : optionText,
        );
      }
    });
    // 末行：ROLL 1dN=命中值（有 style 时应用 resultText，合并默认 bold:true）
    lines.push(
      style?.resultText
        ? diceTextStyleToBBCode(rollText, { bold: true, ...style.resultText })
        : `[b]${rollText}[/b]`,
    );
    if (optsArr.length > 10) {
      return `[collapse=${name ? name + ' ' : ''}${rollText}]\n${lines.join('\n')}\n[/collapse]`;
    }
    return `[quote]\n${lines.join('\n')}\n[/quote]`;
  }

  // numeric：始终 [b]标题ROLL 表达式=…[/b]（有 style 时应用 resultText）
  const total = last ? last.total : 0;

  if (cfg.expression) {
    // 表达式模式：使用 displayText 或简化格式
    const displayText = normalizeDiceDisplayText(last?.displayText) || `[${cfg.expression}=?]`;
    const text = `${name ? name + ' ' : ''}ROLL ${displayText.slice(1, -1)}`;
    return style?.resultText
      ? diceTextStyleToBBCode(text, { bold: true, ...style.resultText })
      : `[b]${text}[/b]`;
  }

  // 传统模式：把每颗骰子的点数与修正值展开成计算过程
  //  2d100      -> 2d100=64+23=87
  //  1d100+10   -> 1d100+10=50+10=60
  //  1d100      -> 1d100=50（单骰无修正时省略重复的过程）
  const count = Math.max(1, Math.floor(cfg.count ?? 1));
  const faces = Math.max(1, Math.floor(cfg.numericFaces ?? 100));
  const modifier = Math.floor(cfg.modifier ?? 0);
  const modStr = modifier === 0 ? '' : modifier > 0 ? `+${modifier}` : `${modifier}`;
  const expr = `${count}d${faces}${modStr}`;
  let tail = `${total}`;
  const rolls = last?.rolls ?? [];
  if (rolls.length > 0) {
    const needProcess = rolls.length > 1 || modifier !== 0;
    if (needProcess) {
      tail = `${rolls.join('+')}${modStr}=${total}`;
    }
  }
  const text = `${name ? name + ' ' : ''}ROLL ${expr}=${tail}`;
  return style?.resultText
    ? diceTextStyleToBBCode(text, { bold: true, ...style.resultText })
    : `[b]${text}[/b]`;
}

/** 节级 NGA 导出选项 */
export interface SectionExportOptions {
  /** 是否把 {{角色名}} 替换为带颜色的 [color=xxx]角色名[/color] */
  mark_characters?: boolean;
  /** 是否在 BBCode 之前附加节标题行（默认 true） */
  include_title?: boolean;
  /** 角色列表（用于占位符染色；可空） */
  characters?: Character[];
}

export interface SectionExportResult {
  /** 单段完整 BBCode 代码 */
  code: string;
  /** 节标题 */
  title: string;
}

/**
 * 把单节内容导出为 NGA 发帖代码。
 *  - story: 当前 Story 实体（用于标题）
 *  - section: 当前节
 *  - opts:  导出选项
 */
export function exportSectionToNGA(
  story: Story | null | undefined,
  section: Section,
  opts: SectionExportOptions = {},
): SectionExportResult {
  const includeTitle = opts.include_title !== false;
  const markChars = opts.mark_characters !== false;
  const characters = opts.characters ?? [];

  const innerRaw = (section.content ?? '').trim();
  let body = innerRaw ? htmlToNGABBCode(innerRaw) : '';

  if (markChars && characters.length > 0 && body) {
    body = applyCharacterColorPlaceholders(body, characters);
  }

  const title = section.title || '未命名节';
  const titleLine = includeTitle
    ? `[size=130%][u]${title}[/u][/size]\n\n`
    : '';

  return {
    code: (titleLine + body).trim() + '\n',
    title,
  };
}

/**
 * 角色名占位符：{{角色名}}。
 * 实际编辑时占位符可能直接出现在文本里（用户从人物栏插入名字），
 * 也可能嵌入 BBCode 内部。本函数做"色标签包裹"：把 {{角色名}} 替换为
 * [color=xxx]角色名[/color]。
 */
const CHARACTER_PLACEHOLDER_RE = /\{\{([^{}]+?)\}\}/g;

function applyCharacterColorPlaceholders(
  text: string,
  characters: Character[],
): string {
  const nameToColor: Record<string, string> = {};
  characters.forEach((c, i) => {
    nameToColor[c.name] = DEFAULT_CHARACTER_COLORS[i % DEFAULT_CHARACTER_COLORS.length];
  });
  return text.replace(CHARACTER_PLACEHOLDER_RE, (_full, name: string) => {
    const trimmed = String(name || '').trim();
    const color = nameToColor[trimmed] ?? DEFAULT_CHARACTER_COLORS[0];
    return `[color=${color}]${trimmed}[/color]`;
  });
}

// 注意：旧 exportStoryToNGA 已被 exportSectionToNGA 取代；此处不再导出旧函数。