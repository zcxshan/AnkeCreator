// ============================================================
// 安科编辑器 —— 骰子卡渲染 / payload 读写（Tiptap 内核）
//
// 从旧 contenteditable 模块 diceCard.ts 机械搬迁以下符号及其最小依赖闭包：
//   getDicePayload / setDicePayload / renderDiceCard / scrollToDiceCard
//   （diceTextStyleToCss / applyTextStyle / formatNumericExpressionFromConfig /
//    clearDiceSelection / selectDiceCard / DICE_CARD_SELECTOR）
// 函数体与语义逐字保留，不含插入 / 删除 / 掷骰等编辑命令实现。
// ============================================================

import type { DiceTextStyle, DiceStyleConfig } from '../../types';
import { normalizeDiceDisplayText } from '../../utils/diceEngine';

const DICE_CARD_SELECTOR = 'div[data-type="dice-card"]';

const DICE_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="12" height="12" x="2" y="10" rx="2" ry="2"></rect><path d="m17.92 14 3.5-3.5a2.24 2.24 0 0 0 0-3l-5-4.92a2.24 2.24 0 0 0-3 0L10 6"></path><path d="M6 18h.01"></path><path d="M10 14h.01"></path><path d="M15 6h.01"></path><path d="M18 9h.01"></path></svg>';
const EDIT_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block"><path d="M12 20h9"></path><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg>';
const CHECK_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"></path></svg>';

/** 读取 payload（用 try/catch 保护 dataset.payload 可能为旧值 / 空） */
export function getDicePayload(block: HTMLElement): {
  payload: any;
  payloadStr: string;
} {
  const raw = block.getAttribute('data-payload') || '{}';
  try {
    return { payload: JSON.parse(raw), payloadStr: raw };
  } catch {
    return {
      payload: { version: 2, config: { id: '', kind: 'option', name: '骰子' }, lastResult: null },
      payloadStr: raw,
    };
  }
}

/** 写入 payload（同时更新 data-payload），返回 JSON 字符串 */
export function setDicePayload(block: HTMLElement, payload: any): string {
  const str = JSON.stringify(payload);
  block.setAttribute('data-payload', str);
  return str;
}

/** 取消所有骰子卡的选中态 */
function clearDiceSelection(editor: HTMLElement): void {
  const list = editor.querySelectorAll<HTMLElement>(DICE_CARD_SELECTOR);
  list.forEach((el) => el.removeAttribute('data-selected'));
}

/** 选中指定骰子卡 */
function selectDiceCard(editor: HTMLElement, block: HTMLElement): void {
  clearDiceSelection(editor);
  block.setAttribute('data-selected', 'true');
}

/** 需求4:把 DiceTextStyle 转换为内联 CSS 属性对象 */
function diceTextStyleToCss(style: DiceTextStyle | undefined): Partial<CSSStyleDeclaration> {
  if (!style) return {};
  const css: Partial<CSSStyleDeclaration> = {};
  if (style.bold !== undefined) css.fontWeight = style.bold ? '700' : '400';
  if (style.italic !== undefined) css.fontStyle = style.italic ? 'italic' : 'normal';
  if (style.underline !== undefined || style.strike !== undefined) {
    const decos: string[] = [];
    if (style.underline) decos.push('underline');
    if (style.strike) decos.push('line-through');
    css.textDecoration = decos.length > 0 ? decos.join(' ') : 'none';
  }
  if (style.color) css.color = style.color;
  if (style.fontFamily) css.fontFamily = style.fontFamily;
  if (style.fontSize) css.fontSize = style.fontSize;
  return css;
}

/** 需求4:把样式对象应用到 HTMLElement */
function applyTextStyle(el: HTMLElement, style: DiceTextStyle | undefined): void {
  if (!style) return;
  const css = diceTextStyleToCss(style);
  Object.assign(el.style, css);
}

/** 渲染 / 刷新 dice-card 的 DOM。用 data-payload 驱动。 */
export function renderDiceCard(block: HTMLElement): void {
  const { payload } = getDicePayload(block);
  const cfg: any = (payload && payload.config) || { name: '骰子', kind: 'option' };
  const kind: string = cfg.kind || 'option';
  const lastResult: any = payload?.lastResult || null;
  const styleConfig: DiceStyleConfig | undefined = payload?.style;
  const rolled = !!lastResult;

  // 卡片整体外观：块级独占整行，贴合应用二次元贴纸风（墨线描边 + 贴纸投影 + 紧凑内边距）
  block.classList.add('anke-dice-card');
  block.setAttribute('contenteditable', 'false');
  block.setAttribute('contentEditable', 'false');
  block.setAttribute('data-rolled', rolled ? 'true' : 'false');
  block.setAttribute('data-kind', kind);
  block.style.cssText = [
    'display:block',
    'width:100%',
    'box-sizing:border-box',
    'margin:8px 0',
    'padding:8px 10px',
    'border-radius:var(--an-radius-sm, 14px)',
    'background:var(--dice-card-bg)',
    'border:2px solid var(--dice-card-border)',
    'font-size:12.5px',
    'line-height:1.5',
    'color:var(--dice-card-ink)',
    'outline:none',
    'user-select:auto',
    'box-shadow:var(--dice-card-shadow)',
  ].join(';');
  block.dataset.initialized = '1';

  // 每次渲染重建内部结构，避免旧版本残留内联样式影响新外观
  block.innerHTML = '';

  // ---------- 头部 ----------
  const head = document.createElement('div');
  head.style.cssText =
    'display:flex;align-items:center;justify-content:space-between;gap:6px;min-height:26px;';

  const left = document.createElement('div');
  left.style.cssText =
    'display:flex;align-items:center;gap:6px;min-width:0;flex:1 1 auto;';

  const iconWrap = document.createElement('span');
  iconWrap.setAttribute('aria-hidden', 'true');
  iconWrap.style.cssText =
    'display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:7px;flex-shrink:0;background:var(--dice-card-kind-bg);color:var(--dice-card-accent);';
  iconWrap.innerHTML = DICE_ICON_SVG.replace('width="15" height="15"', 'width="14" height="14"');

  const name = document.createElement('div');
  name.setAttribute('data-slot', 'name');
  name.style.cssText =
    'font-weight:700;font-size:12.5px;line-height:1.35;color:var(--dice-card-ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;';
  name.textContent = (cfg.name || '').trim() || '骰子';

  const kindLabel = document.createElement('div');
  kindLabel.setAttribute('data-slot', 'kind');
  kindLabel.style.cssText =
    'font-size:10px;line-height:1.4;padding:1px 7px;border-radius:999px;background:var(--dice-card-kind-bg);border:1px solid var(--dice-card-border);color:var(--dice-card-kind-fg);font-weight:700;white-space:nowrap;flex-shrink:0;';
  kindLabel.textContent =
    kind === 'numeric'
      ? `数值 · ${formatNumericExpressionFromConfig(cfg)}`
      : `选项 · D${cfg.faces ?? 2}`;

  left.appendChild(iconWrap);
  left.appendChild(name);
  left.appendChild(kindLabel);

  // 投掷动画滚动区（仅动画过程中显示，DOM 始终保留，避免重复创建）
  const rollDisplay = document.createElement('div');
  rollDisplay.setAttribute('data-slot', 'roll-display');
  rollDisplay.style.cssText =
    'display:none;align-items:center;gap:4px;flex-shrink:0;font-size:10.5px;line-height:1.4;font-family:Consolas, Menlo, monospace;color:var(--dice-card-ink);font-weight:700;padding:1px 7px;border-radius:999px;background:var(--dice-card-kind-bg);border:1px solid var(--dice-card-border);white-space:nowrap;';
  if (styleConfig?.resultText) applyTextStyle(rollDisplay, styleConfig.resultText);

  const rollEmoji = document.createElement('span');
  rollEmoji.setAttribute('data-slot', 'roll-emoji');
  rollEmoji.style.cssText = 'display:inline-flex;align-items:center;';
  rollEmoji.innerHTML = DICE_ICON_SVG.replace('width="15" height="15"', 'width="13" height="13"');

  const rollNumber = document.createElement('span');
  rollNumber.setAttribute('data-slot', 'roll-number');
  rollNumber.style.cssText = 'min-width:46px;text-align:right;';

  rollDisplay.appendChild(rollEmoji);
  rollDisplay.appendChild(rollNumber);

  // 右侧按钮组（编辑 + 掷骰；已投掷后按钮变为禁用态，保持原有尺寸）
  const rightBtns = document.createElement('div');
  rightBtns.style.cssText = 'display:flex;align-items:center;gap:5px;flex-shrink:0;';

  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.setAttribute('data-role', 'edit');
  editBtn.className = 'anke-dice-edit-btn';
  editBtn.title = '编辑骰子配置';
  editBtn.setAttribute('aria-label', '编辑骰子配置');
  editBtn.innerHTML = EDIT_ICON_SVG;
  editBtn.style.cssText =
    'width:26px;height:26px;padding:0;border-radius:8px;border:1.5px solid var(--dice-card-border);background:transparent;color:var(--dice-card-ink);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;transition:background 0.15s ease;';
  editBtn.addEventListener('mouseenter', () => {
    editBtn.style.background = 'var(--dice-card-kind-bg)';
  });
  editBtn.addEventListener('mouseleave', () => {
    editBtn.style.background = 'transparent';
  });

  const rollBtn = document.createElement('button');
  rollBtn.type = 'button';
  rollBtn.setAttribute('data-role', 'roll');
  rollBtn.className = 'anke-dice-roll-btn';
  rollBtn.style.cssText =
    'height:26px;min-width:64px;padding:0 10px;border-radius:999px;border:2px solid var(--dice-card-border);font-size:11.5px;line-height:1.2;font-weight:700;display:inline-flex;align-items:center;justify-content:center;gap:4px;flex-shrink:0;white-space:nowrap;user-select:none;transition:background 0.15s ease,transform 0.1s ease,box-shadow 0.1s ease;';
  if (rolled) {
    rollBtn.disabled = true;
    rollBtn.title = '已投掷，不能再次投掷';
    rollBtn.setAttribute('aria-disabled', 'true');
    rollBtn.style.background = 'var(--dice-card-kind-bg)';
    rollBtn.style.color = 'var(--dice-card-kind-fg)';
    rollBtn.style.cursor = 'default';
    rollBtn.style.boxShadow = 'none';
    rollBtn.innerHTML = `<span style="display:inline-flex;align-items:center;gap:4px">${CHECK_ICON_SVG}已投掷</span>`;
  } else {
    rollBtn.title = '掷骰';
    rollBtn.style.background = 'var(--dice-card-roll-bg)';
    rollBtn.style.color = 'var(--text-on-accent)';
    rollBtn.style.cursor = 'pointer';
    rollBtn.style.boxShadow = '0 2px 0 var(--dice-card-border)';
    rollBtn.innerHTML = `<span style="display:inline-flex;align-items:center;gap:4px">${DICE_ICON_SVG.replace('width="15" height="15"', 'width="12" height="12"')}掷骰</span>`;
    rollBtn.addEventListener('mouseenter', () => {
      rollBtn.style.background = 'var(--dice-card-roll-hover)';
      rollBtn.style.transform = 'translateY(-1px)';
    });
    rollBtn.addEventListener('mouseleave', () => {
      rollBtn.style.background = 'var(--dice-card-roll-bg)';
      rollBtn.style.transform = '';
    });
    rollBtn.addEventListener('mousedown', () => {
      rollBtn.style.transform = 'translateY(2px)';
      rollBtn.style.boxShadow = 'none';
    });
    rollBtn.addEventListener('mouseup', () => {
      rollBtn.style.transform = '';
      rollBtn.style.boxShadow = '0 2px 0 var(--dice-card-border)';
    });
    rollBtn.addEventListener('mouseleave', () => {
      rollBtn.style.boxShadow = '0 2px 0 var(--dice-card-border)';
    });
  }

  rightBtns.appendChild(editBtn);
  rightBtns.appendChild(rollBtn);

  head.appendChild(left);
  head.appendChild(rollDisplay);
  head.appendChild(rightBtns);
  block.appendChild(head);

  // ---------- 选项区（仅选项骰子） ----------
  const options = document.createElement('div');
  options.setAttribute('data-slot', 'options');
  options.style.cssText =
    kind === 'option'
      ? 'margin-top:6px;display:flex;flex-direction:column;gap:4px;'
      : 'display:none;';
  if (kind === 'option') {
    const opts: any[] = cfg.options || [];
    const hitId: string | null = lastResult?.hitOptionId || null;
    opts.forEach((opt) => {
      const isHit = !!hitId && opt.id === hitId;
      const row = document.createElement('div');
      row.setAttribute('data-option-id', opt.id);
      row.style.cssText = [
        'display:flex',
        'align-items:center',
        'gap:6px',
        'padding:3px 6px',
        'min-height:24px',
        'box-sizing:border-box',
        'border-radius:8px',
        'border:1.5px solid transparent',
        'line-height:1.4',
      ].join(';');
      if (isHit) {
        row.style.background = 'var(--dice-card-hit-bg)';
        row.style.color = 'var(--dice-card-hit-fg)';
        row.style.fontWeight = '700';
        row.style.borderColor = 'var(--dice-card-hit-border)';
        row.classList.add('anke-dice-hit');
        if (styleConfig?.selectedOption) applyTextStyle(row, styleConfig.selectedOption);
      } else {
        row.style.background = 'var(--dice-card-option-bg)';
        row.style.color = 'var(--dice-card-ink)';
        if (styleConfig?.unselectedOption) applyTextStyle(row, styleConfig.unselectedOption);
      }

      const val = document.createElement('span');
      val.textContent = opt.displayValue || '';
      val.style.cssText = [
        'display:inline-flex',
        'align-items:center',
        'justify-content:center',
        'min-width:32px',
        'padding:1px 6px',
        'border-radius:6px',
        'font-size:10.5px',
        'line-height:1.4',
        'font-family:Consolas, Menlo, monospace',
        'font-weight:700',
        'flex-shrink:0',
        'box-sizing:border-box',
      ].join(';');
      val.style.background = isHit ? 'var(--dice-card-roll-bg)' : 'var(--dice-card-kind-bg)';
      val.style.color = isHit ? 'var(--text-on-accent)' : 'var(--dice-card-kind-fg)';
      if (!isHit) val.style.border = '1px solid var(--dice-card-border)';

      const content = document.createElement('span');
      content.textContent = opt.content || '';
      content.style.cssText =
        'font-size:12px;line-height:1.4;flex:1;min-width:0;word-break:break-word;';

      row.appendChild(val);
      row.appendChild(content);
      options.appendChild(row);
    });
  }
  block.appendChild(options);

  // ---------- 结果区（投掷前后始终渲染，固定最小高度，保持卡片大小一致） ----------
  const result = document.createElement('div');
  result.setAttribute('data-slot', 'result');
  result.setAttribute('data-state', rolled ? 'rolled' : 'idle');
  result.style.cssText = [
    'margin-top:6px',
    'padding:4px 8px',
    'min-height:38px',
    'box-sizing:border-box',
    'display:flex',
    'flex-direction:column',
    'justify-content:center',
    'background:var(--dice-card-result-bg)',
    'border:1.5px solid var(--dice-card-border)',
    'border-left:4px solid var(--dice-card-accent)',
    'border-radius:8px',
    'color:var(--dice-card-ink)',
    'font-size:11px',
  ].join(';');

  const headDiv = document.createElement('div');
  headDiv.setAttribute('data-slot', 'result-head');
  headDiv.style.cssText =
    'font-family:Consolas, Menlo, monospace;font-size:11px;line-height:1.4;margin-bottom:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
  if (styleConfig?.resultText) applyTextStyle(headDiv, styleConfig.resultText);

  const bodyDiv = document.createElement('div');
  bodyDiv.setAttribute('data-slot', 'result-body');
  bodyDiv.style.cssText =
    'font-size:11px;line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';

  if (rolled) {
    let fallbackHead = '';
    if (kind === 'option') {
      fallbackHead = `ROLL 1d${Math.max(1, Math.floor(cfg.faces ?? 2))}=${lastResult.total}`;
    } else if (cfg.expression) {
      fallbackHead = `ROLL ${cfg.expression}=${lastResult.total}`;
    } else {
      fallbackHead = `ROLL ${formatNumericExpressionFromConfig(cfg)}=${lastResult.total}`;
    }
    headDiv.textContent = normalizeDiceDisplayText(lastResult.displayText) || fallbackHead;
    if (lastResult.kind === 'option') {
      bodyDiv.textContent = lastResult.hitOptionContent
        ? `命中：${lastResult.hitOptionContent}`
        : '未命中任何选项';
    } else {
      bodyDiv.textContent = `结果：${lastResult.total}`;
    }
  } else {
    // 投掷前占位：与投掷后结构、行数一致，卡片高度不跳动
    if (kind === 'option') {
      headDiv.textContent = `ROLL 1d${Math.max(1, Math.floor(cfg.faces ?? 2))}=?`;
      bodyDiv.textContent = '等待投掷…';
    } else if (cfg.expression) {
      headDiv.textContent = `ROLL ${cfg.expression}=?`;
      bodyDiv.textContent = '尚未投掷';
    } else {
      headDiv.textContent = `ROLL ${formatNumericExpressionFromConfig(cfg)}=?`;
      bodyDiv.textContent = '尚未投掷';
    }
  }
  result.appendChild(headDiv);
  result.appendChild(bodyDiv);
  block.appendChild(result);
}

/** 把数值骰子的配置格式化为 "3d6+2" 或表达式 */
function formatNumericExpressionFromConfig(cfg: any): string {
  if (cfg.expression) return cfg.expression;
  const count = Math.max(1, Math.floor(cfg.count ?? 1));
  const faces = Math.max(1, Math.floor(cfg.numericFaces ?? 100));
  const modifier = Math.floor(cfg.modifier ?? 0);
  const mod = modifier === 0 ? '' : modifier > 0 ? `+${modifier}` : `${modifier}`;
  return `${count}d${faces}${mod}`;
}

/** 给定历史记录的 payload JSON 字符串，在编辑器中找到对应的 dice-card 并滚动到它，选中并闪烁高亮 */
export function scrollToDiceCard(editor: HTMLElement, payloadSnapshot: string): boolean {
  if (!editor || !payloadSnapshot) return false;
  let snapshot: any = null;
  try {
    snapshot = JSON.parse(payloadSnapshot);
  } catch {
    return false;
  }
  const snapshotId: string =
    (snapshot && snapshot.config && (snapshot.config.id || snapshot.config.name)) || '';
  const snapshotTimestamp: number | null =
    snapshot && snapshot.lastResult && typeof snapshot.lastResult.timestamp === 'number'
      ? snapshot.lastResult.timestamp
      : null;

  const candidates = editor.querySelectorAll<HTMLElement>(DICE_CARD_SELECTOR);
  if (candidates.length === 0) return false;

  let best: HTMLElement | null = null;
  let bestScore = -1;

  candidates.forEach((el) => {
    let cur: any = null;
    try {
      cur = JSON.parse(el.getAttribute('data-payload') || '{}');
    } catch {
      return;
    }
    const curId: string =
      (cur && cur.config && (cur.config.id || cur.config.name)) || '';
    const curTimestamp: number | null =
      cur && cur.lastResult && typeof cur.lastResult.timestamp === 'number'
        ? cur.lastResult.timestamp
        : null;

    let score = 0;
    if (snapshotId && curId === snapshotId) score += 100;
    if (
      snapshotTimestamp != null &&
      curTimestamp != null &&
      Math.abs(curTimestamp - snapshotTimestamp) < 1000
    ) {
      score += 50;
    }
    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  });

  if (!best) {
    // 降级策略：找编辑器中第一个 dice-card
    best = candidates[0] || null;
  }

  if (best) {
    selectDiceCard(editor, best);
    try {
      (best as HTMLElement).scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch {
      // ignore
    }
    // 简单高亮闪烁
    const original = (best as HTMLElement).style.boxShadow;
    (best as HTMLElement).style.boxShadow = '0 0 0 3px var(--accent-bg)';
    window.setTimeout(() => {
      if (best) (best as HTMLElement).style.boxShadow = original;
    }, 1200);
    return true;
  }
  return false;
}
