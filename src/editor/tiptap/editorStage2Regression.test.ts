// 阶段 2 编辑器回归测试：
// - 全选删除/纯文本覆盖表格后清理 tableWrapper 残留
// - ProseMirror 搜索高亮 Decoration（搜索框保持焦点时仍可见、不写入序列化内容）
// - 长文档 + 表格/列表/引用块/撤销重做/BBCode 往返
import { describe, it, expect, afterEach } from 'vitest';
import { Editor } from '@tiptap/core';
import { AllSelection, TextSelection } from '@tiptap/pm/state';
import { createAnkeExtensions } from './schema';
import { sanitizeAnkeHtml } from './serialize';
import { normalizePastedHtml } from './pasteNormalize';
import {
  clearVisualSearch,
  findVisualMatches,
  replaceVisualMatch,
  setVisualSearch,
  visualSearchPluginKey,
} from './visualSearch';
import { htmlToNGABBCode } from '../../utils/ngaHtmlToBBCode';
import { bbcodeToHtml } from '../../utils/ngaBBCodeToHtml';

const mounted: Editor[] = [];

function createEditor(content: string): Editor {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = new Editor({
    extensions: createAnkeExtensions(),
    content,
    element: el,
  });
  mounted.push(editor);
  return editor;
}

function serialized(editor: Editor): string {
  return sanitizeAnkeHtml(editor.view.dom.innerHTML);
}

afterEach(() => {
  while (mounted.length > 0) {
    const editor = mounted.pop()!;
    const host = editor.view.dom.parentElement;
    editor.destroy();
    host?.remove();
  }
});

const TABLE_HTML =
  '<table><tbody><tr><td><p>A</p></td><td><p>B</p></td></tr></tbody></table>';

describe('表格 tableWrapper 清理', () => {
  it('加载已保存的 tableWrapper 内容后可正常解析表格', () => {
    const editor = createEditor(
      '<p>before</p><div class="tableWrapper">' + TABLE_HTML + '</div><p>after</p>',
    );
    expect(editor.getJSON().content?.some((n: any) => n.type === 'table')).toBe(true);
    expect(serialized(editor)).toContain('<table');
    expect(serialized(editor)).not.toContain('tableWrapper');
  });

  it('全选删除后不残留 tableWrapper，文档为空段落', () => {
    const editor = createEditor('<p>before</p>' + TABLE_HTML + '<p>after</p>');
    const { state, view } = editor;
    view.dispatch(state.tr.setSelection(new AllSelection(state.doc)).deleteSelection());
    expect(serialized(editor)).not.toContain('tableWrapper');
    expect(editor.getJSON().content?.some((n: any) => n.type === 'table')).toBe(false);
  });

  it('全选后纯文本/多段覆盖不残留 tableWrapper', () => {
    const editor = createEditor('<p>before</p>' + TABLE_HTML + '<p>after</p>');
    const { state, view } = editor;
    view.dispatch(state.tr.setSelection(new AllSelection(state.doc)));
    editor
      .chain()
      .focus()
      .insertContent([
        { type: 'paragraph', content: [{ type: 'text', text: '第一行' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '第二行' }] },
      ])
      .run();
    expect(serialized(editor)).toBe('<p>第一行</p><p>第二行</p>');
    expect(serialized(editor)).not.toContain('tableWrapper');
  });

  it('序列化入口会移除空的 tableWrapper 并解包非空包装层', () => {
    expect(sanitizeAnkeHtml('<div class="tableWrapper"></div><p>正文</p>')).toBe('<p>正文</p>');
    expect(
      sanitizeAnkeHtml('<div class="tableWrapper"><table><tbody><tr><td>x</td></tr></tbody></table></div>'),
    ).toBe('<table><tbody><tr><td>x</td></tr></tbody></table>');
  });

  it('粘贴清洗遇到 tableWrapper 会解包为表格，不生成 p > table', () => {
    const out = normalizePastedHtml('<div class="tableWrapper">' + TABLE_HTML + '</div>');
    expect(out).toContain('<table');
    expect(out).not.toContain('tableWrapper');
    expect(out).not.toContain('<p><table');
  });
});

describe('可视化搜索高亮 Decoration', () => {
  it('搜索框保持焦点时仍高亮全部匹配与当前匹配', () => {
    const editor = createEditor('<p>苹果 和 <b>苹果</b></p><p>还有苹果</p>');
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    expect(document.activeElement).toBe(input);

    setVisualSearch(editor, '苹果', 1);
    const all = editor.view.dom.querySelectorAll('.anke-search-match');
    const active = editor.view.dom.querySelectorAll('.anke-search-match-active');
    expect(all.length).toBe(3);
    expect(active.length).toBe(1);
    expect(active[0]?.textContent).toBe('苹果');
    expect(document.activeElement).toBe(input);
    expect(editor.state.doc.textContent).toBe('苹果 和 苹果还有苹果');

    input.remove();
  });

  it('搜索高亮不会随序列化写入正文，清理后装饰消失', () => {
    const editor = createEditor('<p>重复词 重复词</p>');
    setVisualSearch(editor, '重复词', 0);
    expect(serialized(editor)).toBe('<p>重复词 重复词</p>');
    expect(serialized(editor)).not.toContain('anke-search-match');
    clearVisualSearch(editor);
    expect(editor.view.dom.querySelectorAll('.anke-search-match').length).toBe(0);
    expect(editor.state.plugins.some((p) => (p as any).key === visualSearchPluginKey.key)).toBe(true);
  });

  it('替换匹配后高亮数量同步更新，并可撤销恢复', () => {
    const editor = createEditor('<p>苹果 苹果 苹果</p>');
    expect(findVisualMatches(editor, '苹果').length).toBe(3);
    setVisualSearch(editor, '苹果', 0);
    expect(replaceVisualMatch(editor, '苹果', '梨', 0)).toBe(true);
    expect(findVisualMatches(editor, '苹果').length).toBe(2);
    expect(editor.view.dom.querySelectorAll('.anke-search-match').length).toBe(2);
    editor.commands.undo();
    expect(findVisualMatches(editor, '苹果').length).toBe(3);
    expect(serialized(editor)).not.toContain('anke-search-match');
  });
});

describe('长文档与复杂块回归', () => {
  function buildLongDoc(paragraphs = 400): string {
    const chunks: string[] = [];
    for (let i = 0; i < paragraphs; i += 1) {
      chunks.push(`<p>第${i}段 正文内容</p>`);
      if (i === 50) chunks.push('<table><tbody><tr><td><p>表A</p></td><td><p>表B</p></td></tr></tbody></table>');
      if (i === 100) chunks.push('<ul><li><p>列表一</p></li><li><p>列表二</p></li></ul>');
      if (i === 150) chunks.push('<ol><li><p>有序一</p></li></ol>');
      if (i === 200) chunks.push('<pre class="code-block">const a = 1;</pre>');
      if (i === 250) chunks.push('<blockquote data-type="quote-block"><p>引用正文</p></blockquote>');
    }
    return chunks.join('');
  }

  it('加载长文档并查找/替换保持在预算内且结构完整', () => {
    const html = buildLongDoc(400);
    const start = performance.now();
    const editor = createEditor(html);
    const matches = findVisualMatches(editor, '正文内容');
    const elapsed = performance.now() - start;
    expect(matches.length).toBeGreaterThanOrEqual(350);
    expect(elapsed).toBeLessThan(5000);
    const json = editor.getJSON();
    expect(json.content?.some((n: any) => n.type === 'table')).toBe(true);
    expect(json.content?.some((n: any) => n.type === 'bulletList')).toBe(true);
    expect(json.content?.some((n: any) => n.type === 'codeBlock')).toBe(true);
    expect(json.content?.some((n: any) => n.type === 'quoteBlock')).toBe(true);
  });

  it('输入与撤销/重做保持内容一致', () => {
    const editor = createEditor('<p>原始文本</p>');
    editor.commands.setTextSelection(3);
    editor.commands.insertContent('插入');
    expect(editor.state.doc.textContent).toBe('原始插入文本');
    editor.commands.undo();
    expect(editor.state.doc.textContent).toBe('原始文本');
    editor.commands.redo();
    expect(editor.state.doc.textContent).toBe('原始插入文本');
  });

  it('表格增删行列可执行并可撤销', () => {
    const editor = createEditor('<table><tbody><tr><td><p>A</p></td><td><p>B</p></td></tr></tbody></table>');
    editor.commands.setTextSelection(4);
    expect(editor.isActive('table')).toBe(true);
    editor.commands.addRowAfter();
    editor.commands.addColumnAfter();
    const tableAfterAdd = editor.getJSON().content?.find((n: any) => n.type === 'table') as any;
    expect(tableAfterAdd.content.length).toBe(2);
    expect(tableAfterAdd.content[0].content.length).toBe(3);
    editor.commands.deleteRow();
    editor.commands.deleteColumn();
    const tableAfterDelete = editor.getJSON().content?.find((n: any) => n.type === 'table') as any;
    expect(tableAfterDelete.content.length).toBe(1);
    expect(tableAfterDelete.content[0].content.length).toBe(2);
    editor.commands.undo();
    const tableAfterUndo = editor.getJSON().content?.find((n: any) => n.type === 'table') as any;
    expect(tableAfterUndo.content[0].content.length).toBe(3);
  });

  it('列表支持 Tab 缩进与 Shift+Tab 退出', () => {
    const editor = createEditor('<ul><li><p>第一项</p></li><li><p>第二项</p></li></ul>');
    let secondTextPos = 0;
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === '第二项') secondTextPos = pos;
      return true;
    });
    expect(secondTextPos).toBeGreaterThan(0);
    editor.commands.setTextSelection(secondTextPos + 1);
    editor.commands.keyboardShortcut('Tab');
    let depth = 0;
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'bulletList') depth += 1;
      return true;
    });
    expect(depth).toBeGreaterThanOrEqual(2);
    editor.commands.keyboardShortcut('Shift-Tab');
    depth = 0;
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'bulletList') depth += 1;
      return true;
    });
    expect(depth).toBe(1);
  });

  it('引用块内 Shift+Enter 插入软换行且不破坏引用结构', () => {
    const editor = createEditor('<blockquote data-type="quote-block"><p>第一行</p></blockquote>');
    editor.commands.setTextSelection(2);
    editor.commands.keyboardShortcut('Shift-Enter');
    editor.commands.insertContent('第二行');
    const quote = editor.getJSON().content?.find((n: any) => n.type === 'quoteBlock') as any;
    expect(quote).toBeTruthy();
    expect(quote.content[0].content.some((n: any) => n.type === 'hardBreak')).toBe(true);
    expect(editor.state.doc.textContent).toContain('第一行');
    expect(editor.state.doc.textContent).toContain('第二行');
  });

  it('复杂文档 BBCode 导出与回渲染保持表格/列表/代码块/引用块', () => {
    const editor = createEditor(
      '<p>开头</p>' +
        TABLE_HTML +
        '<ul><li><p>列表项</p></li></ul>' +
        '<pre class="code-block">const x = 1;</pre>' +
        '<blockquote data-type="quote-block"><p>引用文字</p></blockquote>',
    );
    const html = serialized(editor);
    expect(html).not.toContain('tableWrapper');
    const bbcode = htmlToNGABBCode(html);
    expect(bbcode).toContain('[table]');
    expect(bbcode).toContain('[list]');
    expect(bbcode).toContain('[code]');
    expect(bbcode).toContain('[quote]');
    const back = bbcodeToHtml(bbcode);
    expect(back).toContain('<table');
    expect(back).toContain('<ul');
    expect(back).toContain('<pre');
    expect(back).toContain('blockquote');
  });
});
