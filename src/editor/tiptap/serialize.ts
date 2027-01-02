// ============================================================
// 编辑器 HTML 序列化清洗
// ------------------------------------------------------------
// 背景（NGA 用户反馈 v3.5.4，工程文件膨胀到 23MB 崩溃）：
//   ProseMirror 会在渲染层动态插入临时占位 DOM（如 mark 边界的
//   <img class="ProseMirror-separator" contenteditable="false">、
//   行尾的 <br class="ProseMirror-trailingBreak"> 等）。这些元素
//   **不属于文档模型**，若随 view.dom.innerHTML 一并存库，下次
//   加载又会成为文档内容，PM 再在其周围插入新的临时节点 ——
//   无限增殖，直到工程文件膨胀、打开黑屏、数据丢失。
//
// 策略：
//   1. 序列化出口（onUpdate）清洗 —— 保证新写入的数据干净；
//   2. 内容入口（初始 content / setContent）清洗 —— 治愈存量污染；
//   3. 快速路径：HTML 中不含 "ProseMirror-" 子串时原样返回，
//      正常键入路径零额外开销。
// ============================================================

/** 判定是否可能含有 PM 临时元素的快速检查子串 */
const PM_MARKER = 'ProseMirror-';
const PM_PLACEHOLDER_MARKER = 'mark-placeholder';
const TABLE_WRAPPER_MARKER = 'tableWrapper';
const SEARCH_HIGHLIGHT_MARKER = 'anke-search-match';

/** 业务块节点类型：这些元素是文档模型的一部分，只清洗其 PM 痕迹，不整块删除 */
const BUSINESS_BLOCK_TYPES = new Set(['image-block', 'inline-image-block', 'audio-block', 'dice-card', 'collapse-block']);

/** 快速路径：两类标记均不存在时无需解析 */
function mayContainArtifacts(html: string): boolean {
  return (
    html.includes(PM_MARKER) ||
    html.includes(PM_PLACEHOLDER_MARKER) ||
    html.includes(TABLE_WRAPPER_MARKER) ||
    html.includes(SEARCH_HIGHLIGHT_MARKER)
  );
}

/** 从元素上剥离 ProseMirror- 前缀 class，保留其它 class；无剩余 class 时移除属性 */
function stripPmClasses(el: Element): void {
  const kept = Array.from(el.classList).filter((name) => !name.startsWith('ProseMirror-'));
  if (kept.length > 0) el.setAttribute('class', kept.join(' '));
  else el.removeAttribute('class');
  el.removeAttribute('contenteditable');
}

/**
 * 剥离 ProseMirror 渲染层临时 DOM，返回干净的 HTML。
 *
 * 识别两类特征：
 *   1. class 含 "ProseMirror-" 前缀的元素（separator / trailingBreak / widget 等）
 *      —— 但业务块（image-block / dice-card / collapse-block）自身可能被 PM 打上
 *      ProseMirror-selectednode 等瞬态类，此时只清理 class / contenteditable 属性，
 *      不能整块删除，否则正文内容会丢失。
 *   2. 带 mark-placeholder 属性的元素（PM 标注占位的另一形态）
 *
 * @param html 编辑器序列化出的 HTML（或存量库中的内容 HTML）
 */
export function stripProseMirrorArtifacts(html: string): string {
  if (!html || !mayContainArtifacts(html)) return html;
  const parsed = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  let removed = 0;
  parsed.querySelectorAll('[class*="ProseMirror-"]').forEach((el) => {
    const dataType = el.getAttribute('data-type');
    if (dataType && BUSINESS_BLOCK_TYPES.has(dataType)) {
      stripPmClasses(el);
      removed += 1;
      return;
    }
    el.remove();
    removed += 1;
  });
  parsed.querySelectorAll('[mark-placeholder]').forEach((el) => {
    el.remove();
    removed += 1;
  });
  // Table 的 tableWrapper 是 NodeView 运行时包装层，不属于文档模型。
  // 全选替换/覆盖表格后若 DOM 中残留空包装层，直接落库会污染正文并产生幽灵空行；
  // 非空包装层也统一拆掉（渲染时 NodeView 会按需重新生成）。
  parsed.querySelectorAll('div.tableWrapper').forEach((wrapper) => {
    const table = wrapper.querySelector('table');
    if (table) wrapper.replaceWith(table);
    else wrapper.remove();
    removed += 1;
  });
  // 搜索高亮是视图层 Decoration，不属于文档内容；序列化时解包，避免随自动保存落库。
  parsed.querySelectorAll('.anke-search-match').forEach((highlight) => {
    const parent = highlight.parentNode;
    if (!parent) {
      highlight.remove();
      return;
    }
    while (highlight.firstChild) parent.insertBefore(highlight.firstChild, highlight);
    highlight.remove();
    removed += 1;
  });
  if (removed === 0) return html;
  return parsed.body.innerHTML;
}

/** 是否检测到存量污染（供加载侧判断是否需要回写治愈） */
export function hasProseMirrorArtifacts(html: string): boolean {
  return mayContainArtifacts(html);
}

/**
 * 补齐业务块（折叠块 / 引用块）必需属性。
 *
 * 历史数据与粘贴数据里常见缺失属性形态：
 *   - 折叠块缺 data-title（标题只存在于 .collapse-title 文本）或 data-collapsed
 *   - 普通 <blockquote> 缺 data-type="quote-block"
 * 缺属性会让 NodeView / BBCode 导出只能走兜底分支，补默认值可保证往返一致。
 */
function needsBusinessBlockNormalization(html: string): boolean {
  if (html.includes('collapse-block')) {
    const collapseTagRe = /<div\b[^>]*\bdata-type=["']collapse-block["'][^>]*>/gi;
    let match: RegExpExecArray | null;
    while ((match = collapseTagRe.exec(html))) {
      const tag = match[0];
      if (!/\bdata-title=["'][^"']+["']/.test(tag) || !/\bdata-collapsed=/.test(tag)) return true;
    }
  }
  if (html.includes('<blockquote')) {
    const quoteTagRe = /<blockquote\b[^>]*>/gi;
    let match: RegExpExecArray | null;
    while ((match = quoteTagRe.exec(html))) {
      if (!/\bdata-type=["'][^"']+["']/.test(match[0])) return true;
    }
  }
  return false;
}

export function sanitizeBusinessBlocks(html: string): string {
  if (!html || !needsBusinessBlockNormalization(html)) return html;
  const host = document.createElement('div');
  host.innerHTML = html;
  host.querySelectorAll('div[data-type="collapse-block"]').forEach((element) => {
    if (!element.getAttribute('data-title')) {
      const title = element.querySelector('.collapse-title')?.textContent?.trim();
      element.setAttribute('data-title', title || '折叠');
    }
    if (!element.hasAttribute('data-collapsed')) {
      element.setAttribute('data-collapsed', 'false');
    }
  });
  host.querySelectorAll('blockquote').forEach((element) => {
    if (!element.getAttribute('data-type')) {
      element.setAttribute('data-type', 'quote-block');
    }
  });
  return host.innerHTML;
}

/** 编辑器读写统一清洗入口：先剥 PM 临时 DOM，再补齐业务块属性 */
export function sanitizeAnkeHtml(html: string): string {
  return sanitizeBusinessBlocks(stripProseMirrorArtifacts(html));
}
