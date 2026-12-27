function normalizeFuzzyText(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[\s_\-./\\·—]+/g, '');
}

/**
 * 按名称做模糊匹配并返回匹配分（分数越高越匹配；-1 表示不匹配）。
 * 规则：
 * 1. 包含完整关键字得分最高（子串越短越精确）；
 * 2. 去掉空格/下划线/连字符后包含关键字也能匹配；
 * 3. 字符按顺序分散出现（如「人笑」匹配「人物_笑脸.png」）也视为模糊命中。
 */
export function fuzzyScoreName(name: string, rawKeyword: string): number {
  const keyword = String(rawKeyword || '').trim().toLowerCase();
  if (!keyword) return 0;
  const lowerName = String(name || '').toLowerCase();
  const compactName = normalizeFuzzyText(name);
  const compactKeyword = normalizeFuzzyText(keyword);
  if (!compactName || !compactKeyword) return -1;

  const directIdx = lowerName.indexOf(keyword);
  if (directIdx >= 0) {
    return 1000 - directIdx - (lowerName.length - keyword.length);
  }
  const compactIdx = compactName.indexOf(compactKeyword);
  if (compactIdx >= 0) {
    return 800 - compactIdx - (compactName.length - compactKeyword.length);
  }

  // 字符顺序子序列匹配
  let qi = 0;
  let score = 0;
  let consecutive = 0;
  let lastMatch = -2;
  for (let i = 0; i < compactName.length && qi < compactKeyword.length; i += 1) {
    if (compactName[i] === compactKeyword[qi]) {
      score += 10;
      if (i === lastMatch + 1) {
        consecutive += 1;
        score += consecutive * 3;
      } else {
        consecutive = 0;
      }
      lastMatch = i;
      qi += 1;
    }
  }
  if (qi < compactKeyword.length) return -1;
  return Math.max(1, score - compactName.length);
}

export function fuzzyMatchName(name: string, keyword: string): boolean {
  return fuzzyScoreName(name, keyword) >= 0;
}
