// 数据核心低层 JSON/路径/节侧车读写工具（从 db-main 抽取）
// 统一提供 tmp+rename 原子写、.bak 备份恢复、全局 JSON 与模板 JSON 读写。
import * as fs from 'fs';
import * as path from 'path';
import {
  getDataDir as getDataDirFromPaths,
  getStoriesDir,
  getTrashDir,
  getTemplatesDir,
  getSectionsDir,
} from '../paths';

export function uuid4(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function nowISO(): string {
  return new Date().toISOString();
}

export function nextOrderIndex(rows: { order_index?: number | null }[]): number {
  if (rows.length === 0) return 0;
  return Math.max(...rows.map((r) => Number(r.order_index) || 0)) + 1;
}

export function parseJSON<T>(raw: any, fallback: T): T {
  if (raw == null) return fallback;
  try {
    return typeof raw === 'string' ? (JSON.parse(raw) as T) : (raw as T);
  } catch {
    return fallback;
  }
}

export function serializeJSON(obj: any): string {
  try {
    return JSON.stringify(obj);
  } catch {
    return JSON.stringify({});
  }
}

export function getDataDir(): string {
  return getDataDirFromPaths();
}

export function storyFilePath(storyId: string): string {
  return path.join(getStoriesDir(), `${storyId}.json`);
}

export function storyBakPath(storyId: string): string {
  return path.join(getStoriesDir(), `${storyId}.json.bak`);
}

export function trashedStoryFilePath(storyId: string): string {
  return path.join(getTrashDir(), `${storyId}.json`);
}

export function templateFilePath(name: string): string {
  return path.join(getTemplatesDir(), `${name}.json`);
}

export function templateBakPath(name: string): string {
  return path.join(getTemplatesDir(), `${name}.json.bak`);
}

export function dataFilePath(name: string): string {
  return path.join(getDataDir(), `${name}.json`);
}

/** 通用 JSON 读取（带 .bak 恢复） */
export function loadJSONWithRecovery<T>(filePath: string, bakPath: string, fallback: T): T {
  // 主文件读取
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf-8');
      return JSON.parse(raw) as T;
    }
  } catch (e) {
    console.error(`[db-main] 主文件解析失败，尝试从 .bak 恢复: ${filePath}`, e);
    // 主文件损坏，尝试 .bak
    try {
      if (fs.existsSync(bakPath)) {
        const rawBak = fs.readFileSync(bakPath, 'utf-8');
        const parsed = JSON.parse(rawBak) as T;
        // 恢复主文件
        fs.writeFileSync(filePath, rawBak, 'utf-8');
        console.log(`[db-main] 已从 .bak 恢复: ${filePath}`);
        return parsed;
      }
    } catch (e2) {
      console.error(`[db-main] .bak 恢复也失败: ${bakPath}`, e2);
    }
    return fallback;
  }
  return fallback;
}

/**
 * 备份主文件到 .bak。
 *
 * 优先用硬链接（同一目录、同一卷，O(1)，不复制字节）：主文件之后通过
 * tmp + rename 整体替换，旧 inode 由 .bak 引用，语义与整份复制完全一致，
 * 但省掉每次保存一次全文件复制（大作品时这是主要写放大来源）。
 * 不支持硬链接的文件系统（FAT32、跨卷等）回退为 copyFileSync。
 */
export function backupFileForRollback(filePath: string, bakPath: string): void {
  if (!fs.existsSync(filePath)) return;
  try {
    if (fs.existsSync(bakPath)) fs.unlinkSync(bakPath);
    fs.linkSync(filePath, bakPath);
    return;
  } catch {
    // 硬链接失败：回退整份复制
  }
  try {
    fs.copyFileSync(filePath, bakPath);
  } catch (e) {
    console.warn(`[db-main] 备份 .bak 失败（不影响写入）: ${bakPath}`, e);
  }
}

/** 通用 JSON 写入（tmp + rename 原子替换 + .bak 备份） */
export function saveJSONWithBackup(filePath: string, bakPath: string, data: unknown): void {
  try {
    // 1. 若主文件存在，备份到 .bak（优先硬链接，避免整份复制）
    backupFileForRollback(filePath, bakPath);
    // 2. 写入 .tmp
    const tmp = filePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 0), 'utf-8');
    // 3. rename → 主文件（原子替换）
    fs.renameSync(tmp, filePath);
  } catch (e) {
    console.error(`[db-main] saveJSONWithBackup failed for ${filePath}`, e);
    throw e;
  }
}

/** 读取全局 JSON 文件（带 .bak 恢复，用于 favorites/story_favorites/story_stats） */
export function loadGlobalJSON<T>(name: string, fallback: T): T {
  const filePath = dataFilePath(name);
  return loadJSONWithRecovery<T>(filePath, `${filePath}.bak`, fallback);
}

/** 写入全局 JSON 文件（tmp + rename 原子替换 + .bak 备份） */
export function saveGlobalJSON(name: string, data: unknown): void {
  const filePath = dataFilePath(name);
  saveJSONWithBackup(filePath, `${filePath}.bak`, data);
}

/** 读取模板文件（带 .bak） */
export function readTemplateFile<T>(name: string, fallback: T): T {
  return loadJSONWithRecovery<T>(templateFilePath(name), templateBakPath(name), fallback);
}

/** 写入模板文件（带 .bak） */
export function writeTemplateFile<T>(name: string, data: T): void {
  saveJSONWithBackup(templateFilePath(name), templateBakPath(name), data);
}

// —— 节正文侧车（content sidecar） —— //

export interface SectionContentFile {
  format: 'anke-section-v1';
  id: string;
  content: string | null;
  bbcode: string | null;
  word_count: number;
  updated_at: string;
}

export function sectionContentFilePath(sectionId: string): string {
  return path.join(getSectionsDir(), `${sectionId}.json`);
}

export function sectionContentBakPath(sectionId: string): string {
  return sectionContentFilePath(sectionId) + '.bak';
}

/** 读取节正文侧车（带 .bak 恢复）；不存在返回 null */
export function readSectionContentFile(sectionId: string): SectionContentFile | null {
  return loadJSONWithRecovery<SectionContentFile | null>(
    sectionContentFilePath(sectionId),
    sectionContentBakPath(sectionId),
    null,
  );
}

/** 写入节正文侧车（tmp + rename + .bak） */
export function writeSectionContentFile(data: {
  id: string;
  content: string | null;
  bbcode: string | null;
  word_count: number;
  updated_at?: string;
}): void {
  const payload: SectionContentFile = {
    format: 'anke-section-v1',
    id: data.id,
    content: data.content ?? null,
    bbcode: data.bbcode ?? null,
    word_count: data.word_count || 0,
    updated_at: data.updated_at || nowISO(),
  };
  saveJSONWithBackup(
    sectionContentFilePath(data.id),
    sectionContentBakPath(data.id),
    payload,
  );
}

export function deleteSectionContentFile(sectionId: string): void {
  try {
    if (fs.existsSync(sectionContentFilePath(sectionId))) fs.unlinkSync(sectionContentFilePath(sectionId));
  } catch (e) {
    console.warn(`[db-main] 删除节正文失败: ${sectionId}`, e);
  }
  try {
    if (fs.existsSync(sectionContentBakPath(sectionId))) fs.unlinkSync(sectionContentBakPath(sectionId));
  } catch {
    /* 忽略 */
  }
}
