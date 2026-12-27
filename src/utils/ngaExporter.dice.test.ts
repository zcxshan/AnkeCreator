import { describe, expect, it } from 'vitest';
import { renderDiceBlock } from './ngaExporter';
import type { DiceConfig, DiceResult } from '../types';

function makeResult(patch: Partial<DiceResult> & { rolls: number[]; total: number }): DiceResult {
  return {
    kind: 'numeric',
    modifier: 0,
    timestamp: 1700000000000,
    ...patch,
  };
}

function numericConfig(patch: Partial<DiceConfig>): DiceConfig {
  return { id: 'd1', kind: 'numeric', name: '', count: 1, numericFaces: 100, modifier: 0, ...patch };
}

describe('renderDiceBlock - 数值骰子 BBCode 最后一行写出计算过程', () => {
  it('多颗骰子：2d100=64+23=87', () => {
    const bb = renderDiceBlock({
      config: numericConfig({ count: 2, numericFaces: 100 }),
      lastResult: makeResult({ rolls: [64, 23], total: 87 }),
    });
    expect(bb).toBe('[b]ROLL 2d100=64+23=87[/b]');
  });

  it('单颗骰子带修正值：1d100+10=50+10=60', () => {
    const bb = renderDiceBlock({
      config: numericConfig({ count: 1, numericFaces: 100, modifier: 10 }),
      lastResult: makeResult({ rolls: [50], total: 60, modifier: 10 }),
    });
    expect(bb).toBe('[b]ROLL 1d100+10=50+10=60[/b]');
  });

  it('单颗骰子无修正：1d100=50（不重复输出总数）', () => {
    const bb = renderDiceBlock({
      config: numericConfig({ count: 1, numericFaces: 100 }),
      lastResult: makeResult({ rolls: [50], total: 50 }),
    });
    expect(bb).toBe('[b]ROLL 1d100=50[/b]');
  });

  it('多颗骰子带负修正：2d6-1=3+4-1=6', () => {
    const bb = renderDiceBlock({
      config: numericConfig({ count: 2, numericFaces: 6, modifier: -1 }),
      lastResult: makeResult({ rolls: [3, 4], total: 6, modifier: -1 }),
    });
    expect(bb).toBe('[b]ROLL 2d6-1=3+4-1=6[/b]');
  });

  it('未投掷时输出占位值', () => {
    const bb = renderDiceBlock({
      config: numericConfig({ count: 1, numericFaces: 20 }),
      lastResult: null,
    });
    expect(bb).toBe('[b]ROLL 1d20=0[/b]');
  });

  it('表达式模式沿用 displayText 中的展开过程', () => {
    const bb = renderDiceBlock({
      config: numericConfig({ expression: '2*3d100+1d10-5', numericFaces: undefined, count: undefined }),
      lastResult: makeResult({
        rolls: [64, 23, 50, 7],
        total: 176,
        displayText: '[2*3d100+1d10-5=2*(64+23)+(50+7)-5=299]',
      }),
    });
    expect(bb).toBe('[b]ROLL 2*3d100+1d10-5=2*(64+23)+(50+7)-5=299[/b]');
  });

  it('骰子名称会加在 ROLL 前缀之前', () => {
    const bb = renderDiceBlock({
      config: numericConfig({ name: '祥子', count: 2, numericFaces: 100 }),
      lastResult: makeResult({ rolls: [64, 23], total: 87 }),
    });
    expect(bb).toBe('[b]祥子 ROLL 2d100=64+23=87[/b]');
  });
});

describe('renderDiceBlock - 选项骰子 BBCode 包含每个选项前面的骰点', () => {
  const optionConfig: DiceConfig = {
    id: 'o1',
    kind: 'option',
    name: '',
    faces: 2,
    options: [
      { id: 'a', displayValue: '1', values: [1], content: '否' },
      { id: 'b', displayValue: '2', values: [2], content: '是' },
    ],
  };

  it('未投掷时保留骰点前缀', () => {
    const bb = renderDiceBlock({ config: optionConfig, lastResult: null });
    expect(bb).toContain('1. 否');
    expect(bb).toContain('2. 是');
  });

  it('投掷后命中项加粗且仍包含骰点前缀', () => {
    const bb = renderDiceBlock({
      config: optionConfig,
      lastResult: {
        kind: 'option',
        rolls: [2],
        total: 2,
        modifier: 0,
        hitOptionId: 'b',
        hitOptionContent: '是',
        timestamp: 1700000000000,
      },
    });
    expect(bb).toContain('1. 否');
    expect(bb).toContain('[b]2. 是[/b]');
    expect(bb).toContain('[b]ROLL 1d2=2[/b]');
  });
});
