import { describe, expect, it } from 'vitest';
import { Node as PMNode } from '@tiptap/pm/model';
import { EditorState, NodeSelection, TextSelection } from '@tiptap/pm/state';
import { renderDiceCard } from '../tiptap/diceRender';
import { insertBlockOnNextLine } from '../tiptap/commands';
import { createAnkeSchema } from '../tiptap/schema';
import type { DiceBlockPayloadV2 } from '../../types';

function mountCard(payload: DiceBlockPayloadV2): HTMLElement {
  const block = document.createElement('div');
  block.setAttribute('data-type', 'dice-card');
  block.setAttribute('data-payload', JSON.stringify(payload));
  document.body.appendChild(block);
  renderDiceCard(block);
  return block;
}

const optionPayload = (rolled: boolean): DiceBlockPayloadV2 => ({
  version: 2,
  config: {
    id: 'd1',
    kind: 'option',
    name: '测试',
    faces: 2,
    options: [
      { id: 'a', displayValue: '1', values: [1], content: '否' },
      { id: 'b', displayValue: '2', values: [2], content: '是' },
    ],
  },
  lastResult: rolled
    ? {
        kind: 'option',
        rolls: [2],
        total: 2,
        modifier: 0,
        hitOptionId: 'b',
        hitOptionContent: '是',
        timestamp: 1700000000000,
      }
    : null,
});

describe('renderDiceCard 骰子卡样式与投掷状态', () => {
  it('占满整行（块级 100% 宽度）', () => {
    const block = mountCard(optionPayload(false));
    expect(block.style.display).toBe('block');
    expect(block.style.width).toBe('100%');
    expect(block.classList.contains('anke-dice-card')).toBe(true);
  });

  it('投掷前后拥有相同结构的结果区占位，尺寸一致', () => {
    const idle = mountCard(optionPayload(false));
    const rolled = mountCard(optionPayload(true));
    const idleResult = idle.querySelector('[data-slot="result"]') as HTMLElement;
    const rolledResult = rolled.querySelector('[data-slot="result"]') as HTMLElement;
    expect(idleResult).not.toBeNull();
    expect(rolledResult).not.toBeNull();
    expect(idleResult.style.minHeight).toBe(rolledResult.style.minHeight);
    expect(idleResult.children.length).toBe(rolledResult.children.length);
    expect(idleResult.getAttribute('data-state')).toBe('idle');
    expect(rolledResult.getAttribute('data-state')).toBe('rolled');
    expect(idle.querySelectorAll('[data-slot="options"] > div').length).toBe(2);
    expect(rolled.querySelector('.anke-dice-hit')?.textContent).toContain('是');
  });

  it('已投掷的骰子掷骰按钮禁用，不能再次投掷', () => {
    const idle = mountCard(optionPayload(false));
    const rolled = mountCard(optionPayload(true));
    const idleBtn = idle.querySelector('button[data-role="roll"]') as HTMLButtonElement;
    const rolledBtn = rolled.querySelector('button[data-role="roll"]') as HTMLButtonElement;
    expect(idleBtn.disabled).toBe(false);
    expect(rolledBtn.disabled).toBe(true);
    expect(rolledBtn.textContent).toContain('已投掷');
  });
});

describe('insertBlockOnNextLine 插入骰子不覆盖已有内容', () => {
  const schema = createAnkeSchema();
  const diceNode = (id: string) =>
    schema.nodes.diceCard.create({
      blockId: id,
      payload: JSON.stringify({ version: 2, config: { id, kind: 'numeric', name: id }, lastResult: null }),
    });

  function makeEditor(children: PMNode[], selectionPos: number, selectNode = false) {
    const doc = schema.nodes.doc.create(null, children);
    let state = EditorState.create({
      schema,
      doc,
      selection: selectNode
        ? NodeSelection.create(doc, selectionPos)
        : TextSelection.create(doc, selectionPos),
    });
    const editor = {
      schema,
      get state() {
        return state;
      },
      view: {
        dispatch(tr: any) {
          state = state.apply(tr);
        },
      },
    };
    return editor as any;
  }

  it('选中已有骰子后再创建骰子，应追加到下一行且保留原骰子', () => {
    const p1 = schema.nodes.paragraph.create(null, schema.text('第一行'));
    const p2 = schema.nodes.paragraph.create(null, schema.text('第二行'));
    const oldDice = diceNode('old');
    const oldDicePos = p1.nodeSize;
    const editor = makeEditor([p1, oldDice, p2], oldDicePos, true);
    insertBlockOnNextLine(editor, {
      type: 'diceCard',
      attrs: { blockId: 'new', payload: '{"version":2}' },
    });
    const doc = editor.state.doc;
    expect(doc.childCount).toBe(4);
    expect(doc.child(0).textContent).toBe('第一行');
    expect(doc.child(1).attrs.blockId).toBe('old');
    expect(doc.child(2).attrs.blockId).toBe('new');
    expect(doc.child(3).textContent).toBe('第二行');
  });

  it('光标在段落中时，新骰子插入当前行之后，不修改当前行文字', () => {
    const p1 = schema.nodes.paragraph.create(null, schema.text('第一行'));
    const p2 = schema.nodes.paragraph.create(null, schema.text('第二行'));
    const oldDice = diceNode('old');
    const editor = makeEditor([p1, oldDice, p2], 2);
    insertBlockOnNextLine(editor, {
      type: 'diceCard',
      attrs: { blockId: 'new', payload: '{"version":2}' },
    });
    const doc = editor.state.doc;
    expect(doc.child(0).textContent).toBe('第一行');
    expect(doc.child(1).attrs.blockId).toBe('new');
    // 原骰子未被覆盖
    expect(doc.toJSON().content?.some((n: any) => n.attrs?.blockId === 'old')).toBe(true);
  });
});
