import { describe, expect, it } from 'vitest';
import { normalizeAttributeSValue, resolveAttributeGrade } from './attributeGrades';

describe('attributeGrades', () => {
  it('按 S 阈值计算 E-D-C-B-A-S 等级', () => {
    expect(resolveAttributeGrade('0', 100)?.grade).toBe('E');
    expect(resolveAttributeGrade('19', 100)?.grade).toBe('E');
    expect(resolveAttributeGrade('20', 100)?.grade).toBe('D');
    expect(resolveAttributeGrade('40', 100)?.grade).toBe('C');
    expect(resolveAttributeGrade('60', 100)?.grade).toBe('B');
    expect(resolveAttributeGrade('80', 100)?.grade).toBe('A');
    expect(resolveAttributeGrade('100', 100)?.grade).toBe('S');
  });

  it('S 阈值由用户决定', () => {
    expect(resolveAttributeGrade('50', 500)?.grade).toBe('E');
    expect(resolveAttributeGrade('100', 500)?.grade).toBe('D');
    expect(resolveAttributeGrade('400', 500)?.grade).toBe('A');
    expect(resolveAttributeGrade('500', 500)?.grade).toBe('S');
  });

  it('属性值可以超过 S，雷达比例封顶为 1 但保留原始数值', () => {
    const res = resolveAttributeGrade('150', 100);
    expect(res?.grade).toBe('S');
    expect(res?.ratio).toBe(1);
    expect(res?.numeric).toBe(150);
    expect(res?.raw).toBe('150');
  });

  it('兼容字母等级写法', () => {
    expect(resolveAttributeGrade('S', 100)?.grade).toBe('S');
    expect(resolveAttributeGrade('S+', 100)?.grade).toBe('S');
    expect(resolveAttributeGrade('A', 100)?.ratio).toBe(0.9);
    expect(resolveAttributeGrade('F', 100)?.grade).toBe('E');
  });

  it('文字描述不参与数值雷达图', () => {
    expect(resolveAttributeGrade('擅长剑术', 100)).toBeNull();
    expect(resolveAttributeGrade('', 100)).toBeNull();
  });

  it('S 阈值非法时回退为 100', () => {
    expect(normalizeAttributeSValue(0)).toBe(100);
    expect(normalizeAttributeSValue(-5)).toBe(100);
    expect(normalizeAttributeSValue('abc')).toBe(100);
    expect(normalizeAttributeSValue(250)).toBe(250);
  });
});
