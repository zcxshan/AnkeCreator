function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 毫秒时间戳 → datetime-local 输入框值（本地时间 YYYY-MM-DDTHH:mm） */
export function toDatetimeLocalValue(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** datetime-local 输入框值 → 毫秒时间戳；空/非法返回 NaN */
export function fromDatetimeLocalValue(value: string): number {
  if (!value) return NaN;
  return new Date(value).getTime();
}

/** 默认发布时间：当前时间 + 5 分钟，向上取整到 5 分钟 */
export function defaultPublishAt(now: number = Date.now()): number {
  const step = 5 * 60 * 1000;
  return Math.ceil((now + 5 * 60 * 1000) / step) * step;
}

/** 人类可读的本地时间（YYYY-MM-DD HH:mm） */
export function formatDateTime(ms: number): string {
  if (!Number.isFinite(ms)) return '-';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
