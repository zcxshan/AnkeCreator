/**
 * 在 HTML 正文中做大小写不敏感的文本替换。
 * - 只替换文本节点，不触碰标签、属性与实体；
 * - 跳过图片块 / 骰子卡等原子块内部，避免破坏业务数据；
 * - 没有命中时原样返回，保证未改动的节字节级不变。
 */
const SKIP_DATA_TYPES = new Set(['image-block', 'dice-card']);

function isInsideSkippedBlock(node: Node, root: HTMLElement): boolean {
  let el: HTMLElement | null = node.parentElement;
  while (el && el !== root) {
    const dataType = el.getAttribute('data-type');
    if (dataType && SKIP_DATA_TYPES.has(dataType)) return true;
    el = el.parentElement;
  }
  return false;
}

export function replaceTextInHtml(
  html: string,
  query: string,
  replacement: string,
): { html: string; count: number } {
  if (!html || !query) return { html, count: 0 };
  if (typeof DOMParser === 'undefined') return { html, count: 0 };

  const doc = new DOMParser().parseFromString(html, 'text/html');
  const root = doc.body;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let current = walker.nextNode();
  while (current) {
    if (current.nodeType === Node.TEXT_NODE && !isInsideSkippedBlock(current, root)) {
      textNodes.push(current as Text);
    }
    current = walker.nextNode();
  }

  const lowerQuery = query.toLowerCase();
  let count = 0;
  for (const node of textNodes) {
    const value = node.nodeValue || '';
    const lower = value.toLowerCase();
    let idx = lower.indexOf(lowerQuery);
    if (idx === -1) continue;
    let result = '';
    let last = 0;
    while (idx !== -1) {
      result += value.slice(last, idx) + replacement;
      count++;
      last = idx + query.length;
      idx = lower.indexOf(lowerQuery, last);
    }
    result += value.slice(last);
    node.nodeValue = result;
  }

  return count > 0 ? { html: root.innerHTML, count } : { html, count: 0 };
}

/** 纯文本（例如节标题）中的大小写不敏感替换 */
export function replaceTextInString(
  text: string,
  query: string,
  replacement: string,
): { text: string; count: number } {
  if (!text || !query) return { text, count: 0 };
  const lowerText = text.toLowerCase();
  const lowerQuery = query.toLowerCase();
  let idx = lowerText.indexOf(lowerQuery);
  if (idx === -1) return { text, count: 0 };
  let result = '';
  let last = 0;
  let count = 0;
  while (idx !== -1) {
    result += text.slice(last, idx) + replacement;
    count++;
    last = idx + query.length;
    idx = lowerText.indexOf(lowerQuery, last);
  }
  result += text.slice(last);
  return { text: result, count };
}
