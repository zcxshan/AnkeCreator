// ============================================================
// 骨碌碌楼层 ProseMirror JSON → HTML
// ------------------------------------------------------------
// 桌面端（electron/gululuCrawler.ts）与移动端（utils/mobileCrawler.ts）
// 共用同一份转换逻辑，避免两端输出不一致。
// ============================================================

export interface PMNode {
  type: string;
  attrs?: Record<string, any> | null;
  content?: PMNode[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, any> | null }[];
}

function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      }[c] as string),
  );
}

function applyMarks(
  text: string,
  marks?: { type: string; attrs?: Record<string, any> | null }[],
): string {
  if (!marks || marks.length === 0) return text;
  let result = text;
  for (const mark of marks) {
    switch (mark.type) {
      case 'bold':
        result = `<b>${result}</b>`;
        break;
      case 'italic':
        result = `<i>${result}</i>`;
        break;
      case 'underline':
        result = `<u>${result}</u>`;
        break;
      case 'strike':
        result = `<s>${result}</s>`;
        break;
      case 'link': {
        const href = mark.attrs?.href || '';
        result = `<a href="${escapeHtml(href)}">${result}</a>`;
        break;
      }
    }
  }
  return result;
}

function renderInlineNodes(nodes: PMNode[]): string {
  let html = '';
  for (const node of nodes) {
    if (node.type === 'text' && node.text) {
      html += applyMarks(node.text, node.marks);
    } else if (node.type === 'hard_break') {
      html += '<br>';
    } else if (node.type === 'image') {
      const src = node.attrs?.src || '';
      if (src) html += `<img src="${escapeHtml(src)}" alt="" />`;
    } else if (node.content && node.content.length > 0) {
      html += renderInlineNodes(node.content);
    }
  }
  return html;
}

export function proseMirrorToHtml(paragraphContents: PMNode[] | any): string {
  if (!Array.isArray(paragraphContents)) return '';
  const blocks: string[] = [];
  for (const node of paragraphContents) {
    if (!node || typeof node !== 'object') continue;
    const inner = node.content ? renderInlineNodes(node.content) : '';
    switch (node.type) {
      case 'paragraph':
        blocks.push(`<p>${inner}</p>`);
        break;
      case 'heading': {
        const level = Math.min(6, Math.max(1, node.attrs?.level || 1));
        blocks.push(`<h${level}>${inner}</h${level}>`);
        break;
      }
      case 'blockquote':
        blocks.push(`<blockquote>${inner}</blockquote>`);
        break;
      case 'code_block':
        blocks.push(`<pre><code>${escapeHtml(inner)}</code></pre>`);
        break;
      case 'image': {
        const src = node.attrs?.src || '';
        if (src) blocks.push(`<img src="${escapeHtml(src)}" alt="" />`);
        break;
      }
      case 'hr':
        blocks.push('<hr />');
        break;
      case 'hard_break':
        blocks.push('<br />');
        break;
      default:
        // 未知块类型：尝试提取文本内容
        if (inner) blocks.push(`<p>${inner}</p>`);
        break;
    }
  }
  return blocks.join('');
}
