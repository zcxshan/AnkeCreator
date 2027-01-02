import { describe, it, expect, afterEach } from 'vitest';
import { Editor } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import { createAnkeExtensions } from './schema';
import { createAnkeCommands } from './commands';
import { sanitizeAnkeHtml } from './serialize';
import { bbcodeToHtml } from '../../utils/ngaBBCodeToHtml';

const mounted: Editor[] = [];

function setup(content: string) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const editor = new Editor({
    extensions: createAnkeExtensions(),
    content,
    element: host,
  });
  mounted.push(editor);
  const commands = createAnkeCommands({
    getEditor: () => editor,
    getContentEl: () => editor.view.dom as HTMLElement,
    getScrollEl: () => null,
  });
  return { editor, commands };
}

afterEach(() => {
  while (mounted.length > 0) {
    const editor = mounted.pop()!;
    const host = editor.view.dom.parentElement;
    editor.destroy();
    host?.remove();
  }
});

describe('编辑界面新增能力', () => {
  it('图片插入为行内节点，可与文字同处一个段落', () => {
    const { editor, commands } = setup('<p>前缀文字</p>');
    editor.commands.setTextSelection(3);
    commands.insertImage('https://example.com/a.png', 'original');
    const json = editor.getJSON();
    const paragraph = json.content?.[0] as any;
    expect(paragraph.type).toBe('paragraph');
    expect(paragraph.content?.some((n: any) => n.type === 'inlineImageBlock')).toBe(true);
    expect(editor.getJSON().content?.some((n: any) => n.type === 'imageBlock')).toBe(false);
    const html = sanitizeAnkeHtml(editor.view.dom.innerHTML);
    expect(html).toContain('data-type="inline-image-block"');
    expect(html).toMatch(/前缀<span[^>]*data-type="inline-image-block"[^>]*>/);
    expect(html).toContain('</span>文字');
  });

  it('选中已有行内图片后再次插入不会报错（直接替换）', () => {
    const { editor, commands } = setup(
      '<p>甲<span data-type="inline-image-block"><img src="https://example.com/old.png"></span>乙</p>',
    );
    let imagePos = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'inlineImageBlock') imagePos = pos;
      return true;
    });
    expect(imagePos).toBeGreaterThanOrEqual(0);
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, imagePos)));
    expect(() => commands.insertImage('https://example.com/new.png', 'original')).not.toThrow();
    const json = editor.getJSON();
    const paragraph = json.content?.[0] as any;
    expect(paragraph.content?.filter((n: any) => n.type === 'inlineImageBlock').length).toBe(1);
    const srcs = (paragraph.content || [])
      .filter((n: any) => n.type === 'inlineImageBlock')
      .map((n: any) => n.attrs.src);
    expect(srcs).toEqual(['https://example.com/new.png']);
  });

  it('insertHtml 可将 BBCode 预制排版转成富文本插入光标处', () => {
    const { editor, commands } = setup('<p>开头</p>');
    editor.commands.setTextSelection(3);
    commands.insertHtml(bbcodeToHtml('[b]名称[/b]：[i]台词[/i]'));
    const html = sanitizeAnkeHtml(editor.view.dom.innerHTML);
    expect(html).toContain('<b>名称</b>');
    expect(html).toContain('：');
    expect(html).toContain('<i>台词</i>');
  });

  it('表格解析后保持单元格内容，渲染层不再强制固定宽度', () => {
    const { editor } = setup('<table><tbody><tr><td><p>A</p></td><td><p>B</p></td></tr></tbody></table>');
    const table = editor.view.dom.querySelector('table') as HTMLTableElement | null;
    expect(table).not.toBeNull();
    expect(table?.textContent).toContain('A');
    expect(table?.textContent).toContain('B');
    // TableView 以 minWidth 约束最小尺寸，不再写死 width
    expect(table?.style.width).toBe('');
    expect(table?.style.minWidth).toBe('112px');
  });
});
