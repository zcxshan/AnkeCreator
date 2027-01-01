import { describe, expect, it } from 'vitest';
import { replaceTextInHtml, replaceTextInString } from './htmlTextReplace';

describe('htmlTextReplace', () => {
  it('替换正文文本并保留标签与属性', () => {
    const html =
      '<p>小明说：<strong>小明</strong>来了</p><p><a href="https://example.com/小明">小明的主页</a></p>';
    const res = replaceTextInHtml(html, '小明', '小红');
    expect(res.count).toBe(3);
    expect(res.html).toContain('<p>小红说：<strong>小红</strong>来了</p>');
    expect(res.html).toContain('href="https://example.com/小明"');
    expect(res.html).toContain('小红的主页');
  });

  it('大小写不敏感替换', () => {
    const res = replaceTextInHtml('<p>Alice and alice and ALICE</p>', 'alice', 'Bob');
    expect(res.count).toBe(3);
    expect(res.html).toBe('<p>Bob and Bob and Bob</p>');
  });

  it('跳过图片块与骰子卡内部，不修改其属性与内容', () => {
    const html =
      '<p>掷骰：小明</p><div data-type="dice-card" data-dice-label="小明"><span>1d100 小明</span></div>' +
      '<div data-type="image-block" data-src="xiaoming.png" alt="小明"><img src="xiaoming.png" alt="小明"></div>';
    const res = replaceTextInHtml(html, '小明', '小红');
    expect(res.count).toBe(1);
    expect(res.html).toContain('<p>掷骰：小红</p>');
    expect(res.html).toContain('data-dice-label="小明"');
    expect(res.html).toContain('1d100 小明');
    expect(res.html).toContain('alt="小明"');
  });

  it('替换字符串中的特殊符号按字面量处理', () => {
    const res = replaceTextInHtml('<p>价格 $10 元</p>', '$10', '$&');
    expect(res.count).toBe(1);
    expect(res.html).toBe('<p>价格 $&amp; 元</p>');
  });

  it('没有命中时原样返回 HTML', () => {
    const html = '<p>没有关键词</p>';
    const res = replaceTextInHtml(html, '不存在', 'x');
    expect(res.count).toBe(0);
    expect(res.html).toBe(html);
  });

  it('支持替换为空白（删除文本）', () => {
    const res = replaceTextInHtml('<p>前临时后</p>', '临时', '');
    expect(res.count).toBe(1);
    expect(res.html).toBe('<p>前后</p>');
  });

  it('纯文本替换大小写不敏感', () => {
    const res = replaceTextInString('Chapter 1: chapter One', 'chapter', 'Section');
    expect(res.count).toBe(2);
    expect(res.text).toBe('Section 1: Section One');
  });
});
