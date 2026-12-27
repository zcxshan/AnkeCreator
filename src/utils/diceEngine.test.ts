import { describe, expect, it, beforeEach } from 'vitest';
import {
  parseDiceExpression,
  rollExpression,
  validateOptionPoint,
  validateOptionPointValues,
  createDefaultOptionDice,
  type DiceOptionValue,
} from './diceEngine';
import { useDiceStore } from '../store/diceStore';

describe('diceEngine kh/kl 取高/取低', () => {
  it('4d6kh3 只保留最高 3 颗求和', () => {
    const r = rollExpression('4d6kh3');
    expect(r.allRolls).toHaveLength(4);
    // 期望 = 按降序取前 3 之和
    const expected = [...r.allRolls].sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
    expect(r.total).toBe(expected);
    expect(r.detail).toContain(`k3=`);
  });

  it('4d6kl2 只保留最低 2 颗求和', () => {
    const r = rollExpression('4d6kl2');
    expect(r.allRolls).toHaveLength(4);
    // 期望 = 按升序取前 2 之和
    const expected = [...r.allRolls].sort((a, b) => a - b).slice(0, 2).reduce((a, b) => a + b, 0);
    expect(r.total).toBe(expected);
    expect(r.detail).toContain(`k2(低)=`);
  });

  it('1d100kh1 单骰等价于普通投掷', () => {
    const r = rollExpression('1d100kh1');
    expect(r.allRolls).toHaveLength(1);
    expect(r.total).toBe(r.allRolls[0]);
  });

  it('parseDiceExpression 预览保留 kh/kl 后缀', () => {
    expect(parseDiceExpression('1d100kh1').preview).toBe('1d100kh1');
    expect(parseDiceExpression('4d6kl2').preview).toBe('4d6kl2');
    expect(parseDiceExpression('1d20!').preview).toBe('1d20!');
    expect(parseDiceExpression('10d6>=5').preview).toBe('10d6>=5');
  });
});

describe('选项骰子骰点校验与新增自增', () => {
  const opts = (values: string[]): DiceOptionValue[] =>
    values.map((v, i) => ({ id: `o${i}`, displayValue: v, values: [], content: `选项${i}` }));

  it('骰点不能为空、不能小于 0、不能大于面数', () => {
    expect(validateOptionPoint('', 6)).toMatch(/不能为空/);
    expect(validateOptionPoint('-1', 6)).toMatch(/不能小于 0/);
    expect(validateOptionPoint('7', 6)).toMatch(/不能大于面数/);
    expect(validateOptionPoint('0', 6)).toBeNull();
    expect(validateOptionPoint('1-3', 6)).toBeNull();
    expect(validateOptionPoint('6', 6)).toBeNull();
  });

  it('所有选项逐个校验并给出行号', () => {
    expect(validateOptionPointValues(opts(['1', '']), 2)).toBe('第 2 个选项：骰点不能为空');
    expect(validateOptionPointValues(opts(['1', '3']), 2)).toBe(
      '第 2 个选项：骰点「3」不能大于面数 2',
    );
    expect(validateOptionPointValues(opts(['1', '2']), 2)).toBeNull();
  });

  beforeEach(() => {
    useDiceStore.getState().closeDialog();
    useDiceStore.getState().openDialog({ draft: createDefaultOptionDice() });
  });

  it('新增选项的骰点在现有基础上 +1，并自动扩展面数', () => {
    const store = useDiceStore.getState();
    store.addDraftOption();
    const draft = useDiceStore.getState().dialog.draft!;
    expect(draft.options).toHaveLength(3);
    expect(draft.options![2].displayValue).toBe('3');
    expect(draft.options![2].values).toEqual([3]);
    expect(draft.faces).toBe(3);
  });
});
