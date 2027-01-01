// ============================================================
// 主进程数据持久化层（Electron main process）—— per-story 文件方案 v2.0
//
// 每个 story 一个独立 JSON 文件，包含该 story 的所有关联数据：
//   - story 元数据
//   - volumes / chapters / sections
//   - characters / character_variants / character_relations
//   - outlines
//   - dice_history（由渲染层通过导出/导入携带，日常读写仍由 zustand 管理）
//   - stats（缓存统计）
//
// 文件结构：
//   <dataRoot>/data/stories/<storyId>.json          正常作品
//   <dataRoot>/data/stories/<storyId>.json.bak      上一次写入前的备份
//   <dataRoot>/data/sections/<sectionId>.json       节正文侧车（content/bbcode/word_count）
//   <dataRoot>/data/stories/__trash/<storyId>.json  软删除的作品
//   <dataRoot>/data/templates/                      跨作品共享模板
//   <dataRoot>/data/favorites.json                  收藏夹元数据
//   <dataRoot>/data/story_favorites.json            作品-收藏夹关联
//   <dataRoot>/data/story_stats.json                统计缓存（加速列表）
//
// 写入策略：
//   1. 先把当前主文件复制到 .bak（若存在）
//   2. 写入 .tmp 文件
//   3. rename .tmp → 主文件（原子替换）
//   4. 启动时若主文件 JSON 解析失败，自动从 .bak 恢复
// ============================================================

import * as fs from 'fs';
import * as path from 'path';
import type { CharacterTemplate, CharacterVariant } from '../src/types';
import { appendUrlRecord, removeUrlRecord } from '../src/utils/urlRecordStore';
import { migrateV13RootFolderBug } from '../src/utils/migrateImageLibraryRootFolder';
import { syncDiskToDbPure, type SyncDiskToDbResult } from '../src/utils/syncDiskToDb';
import {
  getDataDir as getDataDirFromPaths,
  getStoriesDir,
  getTrashDir,
  getTemplatesDir,
  getImagesDir,
  getSectionsDir,
  migrateFromUserDataIfNeeded,
} from './paths';
import {
  readStoryDirectoryAt,
  writeStoryDirectoryAt,
  type DirectoryPayload,
} from './data-core/storyStore';
import {
  readStoryManifest,
  readSectionFromManifest,
  readEntityFromManifest,
  writeStoryManifest,
  type StoryEntityName,
  type StoryManifest,
} from './data-core/manifest';
import { writeJsonAtomic } from './data-core/atomicJson';
import {
  getStoryDir,
  getLegacyBundlePath,
  getLegacyBundleBakPath,
} from './data-core/storyPaths';
import {
  resolveStorageLayout,
  initializeStorageLayout,
  readStorageLayout,
  writeStorageLayout,
} from './data-core/storageLayout';
import { migrateAllLegacyBundles } from './data-core/bundleToDirectory';
import { ensureDailySnapshot } from './snapshot';
import { repairEmptySectionContent } from './data-core/sectionRepair';
import { validateLocalUrlForFileOp } from '../src/utils/parseLocalUrl';

// —— 工具函数 —— //

function uuid4(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function nowISO(): string {
  return new Date().toISOString();
}

function nextOrderIndex(rows: { order_index?: number | null }[]): number {
  if (rows.length === 0) return 0;
  return Math.max(...rows.map((r) => Number(r.order_index) || 0)) + 1;
}

// —— per-story 写入锁(mutex)—— //
// 同一 storyId 的所有写操作排队执行,避免并发 read-modify-write race
// 原理:每个 storyId 维护一个 Promise 链,新的写操作通过 withStoryWriteLock 排到链尾
// 注意:此锁为非重入锁,锁内不要再次调用同 storyId 的锁函数(会死锁)
//       内部辅助函数(如 _recomputeStoryStatsUnlocked)不获取锁,供已持锁的函数调用
const storyWriteLocks = new Map<string, Promise<void>>();

function withStoryWriteLock<T>(storyId: string, fn: () => T): Promise<T> {
  const prev = storyWriteLocks.get(storyId) || Promise.resolve();
  // 无论前一个 Promise 成功或失败,都执行当前 fn
  const next = prev.then(() => fn(), () => fn());
  // 把锁标记为完成(无论 fn 成功或失败),释放给下一个等待者
  storyWriteLocks.set(storyId, next.then(() => undefined, () => undefined));
  return next as Promise<T>;
}

function parseJSON<T>(raw: any, fallback: T): T {
  if (raw == null) return fallback;
  try {
    return typeof raw === 'string' ? (JSON.parse(raw) as T) : (raw as T);
  } catch {
    return fallback;
  }
}

function serializeJSON(obj: any): string {
  try {
    return JSON.stringify(obj);
  } catch {
    return JSON.stringify({});
  }
}

function countWordsInHtml(html: string | null | undefined): number {
  if (!html) return 0;
  const text = String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    // 排除原子块（骰子卡 / 图片块）内部文字，与 UI 层 countWordsFromHtml 算法一致
    .replace(/<div\b[^>]*\bdata-type=["'](?:image-block|dice-card)["'][^>]*>[\s\S]*?<\/div>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, '');
  return text.length;
}

// —— 类型定义 —— //

type StoryRow = {
  id: string;
  title: string;
  description: string;
  category: string;
  order_index: number;
  is_starred: number;
  is_pinned: number;
  is_deleted?: number;
  deleted_at?: string;
  created_at: string;
  updated_at: string;
};

type VolumeRow = {
  id: string;
  story_id: string;
  title: string;
  order_index: number;
  word_count?: number;
  created_at: string;
  updated_at: string;
};

type ChapterRow = {
  id: string;
  story_id: string;
  volume_id: string | null;
  title: string;
  order_index: number;
  word_count?: number;
  created_at: string;
  updated_at: string;
};

type SectionRow = {
  id: string;
  chapter_id: string | null;
  title: string;
  content: string | null;
  bbcode?: string | null;
  order_index: number;
  word_count?: number;
  created_at: string;
  updated_at: string;
};

type CharacterVariantRow = {
  id: string;
  name: string;
  url: string;
  category?: string;
  order_index: number;
};

type CharacterRow = {
  id: string;
  story_id: string;
  name: string;
  avatar: string;
  personality: string;
  attributes: string;
  notes: string;
  variants: string;
  order_index: number;
  created_at: string;
  updated_at: string;
};

type RelationRow = {
  id: string;
  story_id: string;
  source_id: string;
  target_id: string;
  relation: string;
  note: string;
  order_index: number;
  created_at: string;
  updated_at: string;
};

type OutlineRow = {
  id: string;
  story_id: string;
  content: string;
  order_index: number;
  created_at: string;
  updated_at: string;
};

type StoryStatsRow = {
  story_id: string;
  word_count: number;
  section_count: number;
  chapter_count: number;
  updated_at: string;
};

type FavoriteRow = {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
};

type StoryFavoriteRow = {
  story_id: string;
  favorite_id: string;
  added_at: string;
};

type DiceHistoryRecord = {
  id: string;
  timestamp: number;
  storyId: string;
  diceName: string;
  diceType: string;
  result: string;
  resultDetail: string;
  sectionId: string;
  sectionTitle: string;
  payloadSnapshot: string;
};

/** per-story 文件完整结构 */
interface StoryBundle {
  format: 'anke-creator-story-v2';
  version: '2.0';
  exportedAt: string;
  story: StoryRow;
  volumes: VolumeRow[];
  chapters: ChapterRow[];
  sections: SectionRow[];
  characters: CharacterRow[];
  character_relations: RelationRow[];
  outlines: OutlineRow[];
  dice_history: DiceHistoryRecord[];
  stats: { word_count: number; section_count: number; chapter_count: number };
}

function emptyBundle(story: StoryRow): StoryBundle {
  return {
    format: 'anke-creator-story-v2',
    version: '2.0',
    exportedAt: nowISO(),
    story,
    volumes: [],
    chapters: [],
    sections: [],
    characters: [],
    character_relations: [],
    outlines: [],
    dice_history: [],
    stats: { word_count: 0, section_count: 0, chapter_count: 0 },
  };
}

/**
 * 解析节正文的落盘内容：bundle 内联字段优先，缺失时回退全局侧车。
 * 导入链路（bulkCreateSections / 旧 bundle）会把正文只写进侧车，
 * 此时若直接把 bundle 的 null 写进作品目录，编辑器会读到空正文。
 */
function resolveSectionContentForPersist(section: {
  id: string;
  content?: string | null;
  bbcode?: string | null;
}): { content: string | null; bbcode: string | null } {
  let content = section.content ?? null;
  let bbcode = section.bbcode ?? null;
  if (content == null || bbcode == null) {
    const side = readSectionContentFile(section.id);
    if (content == null) content = side?.content ?? null;
    if (bbcode == null) bbcode = side?.bbcode ?? null;
  }
  return { content, bbcode };
}

function bundleToDirectoryPayload(bundle: StoryBundle): DirectoryPayload {
  return {
    story: { ...bundle.story, stats: bundle.stats },
    volumes: bundle.volumes as unknown as Record<string, unknown>[],
    chapters: {
      list: bundle.chapters as unknown as Record<string, unknown>[],
      sections: bundle.sections.map(({ content: _content, bbcode: _bbcode, ...meta }) => meta),
    },
    world: {
      character_relations: bundle.character_relations as unknown as Record<string, unknown>[],
      outlines: bundle.outlines as unknown as Record<string, unknown>[],
    },
    characters: bundle.characters as unknown as Record<string, unknown>[],
    dice: { dice_history: bundle.dice_history as unknown as Record<string, unknown>[] },
    sections: bundle.sections.map((section) => {
      const resolved = resolveSectionContentForPersist(section);
      return {
        id: section.id,
        content: resolved.content,
        bbcode: resolved.bbcode,
        word_count: section.word_count || 0,
        updated_at: section.updated_at,
      };
    }),
  };
}

function directoryToBundle(dir: DirectoryPayload): StoryBundle {
  const stats = dir.story.stats as StoryBundle['stats'] | undefined;
  return {
    format: 'anke-creator-story-v2',
    version: '2.0',
    exportedAt: String(dir.story.exportedAt ?? nowISO()),
    story: dir.story as unknown as StoryRow,
    volumes: dir.volumes as unknown as VolumeRow[],
    chapters: dir.chapters.list as unknown as ChapterRow[],
    sections: dir.chapters.sections.map((section) => ({
      ...(section as unknown as SectionRow),
      content: null,
      bbcode: null,
    })),
    characters: dir.characters as unknown as CharacterRow[],
    character_relations: (dir.world.character_relations ?? []) as unknown as RelationRow[],
    outlines: (dir.world.outlines ?? []) as unknown as OutlineRow[],
    dice_history: (dir.dice.dice_history ?? []) as unknown as DiceHistoryRecord[],
    stats: stats ?? { word_count: 0, section_count: 0, chapter_count: 0 },
  };
}

// —— 文件读写 —— //

function getDataDir(): string {
  return getDataDirFromPaths();
}

function storyFilePath(storyId: string): string {
  return path.join(getStoriesDir(), `${storyId}.json`);
}

function storyBakPath(storyId: string): string {
  return path.join(getStoriesDir(), `${storyId}.json.bak`);
}

function trashedStoryFilePath(storyId: string): string {
  return path.join(getTrashDir(), `${storyId}.json`);
}

function templateFilePath(name: string): string {
  return path.join(getTemplatesDir(), `${name}.json`);
}

function templateBakPath(name: string): string {
  return path.join(getTemplatesDir(), `${name}.json.bak`);
}

function dataFilePath(name: string): string {
  return path.join(getDataDir(), `${name}.json`);
}

/** 通用 JSON 读取（带 .bak 恢复） */
function loadJSONWithRecovery<T>(filePath: string, bakPath: string, fallback: T): T {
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
function backupFileForRollback(filePath: string, bakPath: string): void {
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
function saveJSONWithBackup(filePath: string, bakPath: string, data: unknown): void {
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

// —— 节正文侧车（content sidecar） —— //
//
// 设计目标：自动保存只写「单节正文文件 + 元数据 bundle」，不再重写整份作品。
// 兼容策略：
//   - 旧数据里 section.content / section.bbcode 仍内联在 bundle 中，读取时照常可用
//     （hydrateSectionRow 优先使用内联内容）。
//   - 首次启动会把内联正文拆分到侧车（幂等，失败不置空，保证不丢数据）。
//   - 写入顺序永远是「先侧车、后 bundle」，侧车写失败则整次写入失败，bundle 不变。

interface SectionContentFile {
  format: 'anke-section-v1';
  id: string;
  content: string | null;
  bbcode: string | null;
  word_count: number;
  updated_at: string;
}

function sectionContentFilePath(sectionId: string): string {
  return path.join(getSectionsDir(), `${sectionId}.json`);
}

function sectionContentBakPath(sectionId: string): string {
  return sectionContentFilePath(sectionId) + '.bak';
}

/** 读取节正文侧车（带 .bak 恢复）；不存在返回 null */
function readSectionContentFile(sectionId: string): SectionContentFile | null {
  return loadJSONWithRecovery<SectionContentFile | null>(
    sectionContentFilePath(sectionId),
    sectionContentBakPath(sectionId),
    null,
  );
}

/** 写入节正文侧车（tmp + rename + .bak） */
function writeSectionContentFile(data: {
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

function deleteSectionContentFile(sectionId: string): void {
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

/**
 * 读取节正文（侧车优先；旧数据回退到 bundle 内联内容）。
 * row 传 null 时只查侧车。
 */
function hydrateSectionRow(row: SectionRow, storyId?: string): SectionRow {
  // 旧数据：正文还内联在 bundle 里，直接返回（迁移后此分支基本不会命中）
  if (row.content != null) return row;
  // perStory 布局：正文存在 stories/<id>/sections/<sectionId>.json
  if (storyId && resolveStorageLayout(getDataDir()) === 'perStory') {
    const dir = getStoryDir(getDataDir(), storyId);
    const manifest = readStoryManifest(dir);
    const section = manifest
      ? readSectionFromManifest<SectionContentFile>(dir, manifest, row.id)
      : null;
    if (section && section.content != null) {
      return {
        ...row,
        content: section.content,
        bbcode: section.bbcode ?? row.bbcode ?? null,
        word_count: section.word_count ?? row.word_count,
      };
    }
  }
  const side = readSectionContentFile(row.id);
  if (!side) return row;
  return {
    ...row,
    content: side.content ?? null,
    bbcode: side.bbcode ?? row.bbcode ?? null,
    word_count: side.word_count ?? row.word_count,
  };
}

/** 把一行的正文写入侧车，并返回可写入 bundle 的「纯元数据行」 */
function persistSectionContentSidecar(
  row: SectionRow,
  patch?: { content?: string | null; bbcode?: string | null },
): SectionRow {
  const existing = readSectionContentFile(row.id);
  const content =
    patch && 'content' in patch ? (patch.content ?? null) : (row.content ?? existing?.content ?? null);
  const bbcode =
    patch && 'bbcode' in patch ? (patch.bbcode ?? null) : (row.bbcode ?? existing?.bbcode ?? null);
  writeSectionContentFile({ id: row.id, content, bbcode, word_count: row.word_count || 0 });
  return { ...row, content: null, bbcode: null, updated_at: nowISO() };
}

/**
 * 把 bundle 中的内联正文拆分到侧车（幂等；侧车写入失败的行保持内联不置空）。
 * 返回是否有改动。
 */
function splitInlineSectionContent(bundle: StoryBundle): boolean {
  let changed = false;
  for (const row of bundle.sections) {
    if (row.content == null && row.bbcode == null) continue;
    const existing = readSectionContentFile(row.id);
    if (!existing) {
      try {
        writeSectionContentFile({
          id: row.id,
          content: row.content ?? null,
          bbcode: row.bbcode ?? null,
          word_count: row.word_count || 0,
          updated_at: row.updated_at,
        });
      } catch (e) {
        // 侧车写入失败：保留内联正文，下次再迁移，绝不置空
        console.error(`[db-main] 拆分节正文失败，保留内联内容: ${row.id}`, e);
        continue;
      }
      if (!fs.existsSync(sectionContentFilePath(row.id))) continue;
    }
    row.content = null;
    row.bbcode = null;
    changed = true;
  }
  return changed;
}

/** 读取 per-story 文件 */
function readStoryFile(storyId: string): StoryBundle | null {
  if (resolveStorageLayout(getDataDir()) === 'perStory') {
    const dir = getStoryDir(getDataDir(), storyId);
    const payload = readStoryDirectoryAt(dir);
    if (payload) {
      const bundle = directoryToBundle(payload);
      // 目录布局下正文按节分散在 sections/ 中；读回时补齐，
      // 保证后续 read-modify-write 不会把已有正文覆盖成 null。
      const manifest = readStoryManifest(dir);
      if (manifest) {
        bundle.sections = bundle.sections.map((row) => {
          const section = readSectionFromManifest<SectionContentFile>(dir, manifest, row.id);
          if (!section) return row;
          return {
            ...row,
            content: section.content ?? null,
            bbcode: section.bbcode ?? row.bbcode ?? null,
            word_count: section.word_count ?? row.word_count,
          };
        });
      }
      return bundle;
    }
  }
  return loadJSONWithRecovery<StoryBundle | null>(
    getLegacyBundlePath(getDataDir(), storyId),
    getLegacyBundleBakPath(getDataDir(), storyId),
    null,
  );
}

/**
 * 读取作品元数据（不含节正文）。用于实体索引/统计等只需要 id/字数缓存的场景，
 * 避免启动或兜底扫描时把整部作品所有节的正文都从磁盘读出并解析。
 */
function readStoryMetadata(storyId: string): StoryBundle | null {
  if (resolveStorageLayout(getDataDir()) === 'perStory') {
    const dir = getStoryDir(getDataDir(), storyId);
    const payload = readStoryDirectoryAt(dir);
    return payload ? directoryToBundle(payload) : null;
  }
  return readStoryFile(storyId);
}

/** 写入 per-story 文件（带 .bak 备份） */
function writeStoryFile(storyId: string, bundle: StoryBundle): void {
  bundle.exportedAt = nowISO();
  if (resolveStorageLayout(getDataDir()) === 'perStory') {
    writeStoryDirectoryAt(getStoryDir(getDataDir(), storyId), bundleToDirectoryPayload(bundle));
  } else {
    saveJSONWithBackup(
      getLegacyBundlePath(getDataDir(), storyId),
      getLegacyBundleBakPath(getDataDir(), storyId),
      bundle,
    );
  }
  // 同步维护实体索引（未构建时不做，首次查询会整体构建）
  refreshStoryIndex(storyId, bundle);
}

/** 删除作品在两种布局下的落盘文件（单文件 + .bak，或 perStory 目录） */
function removeStoryStorageFiles(storyId: string): void {
  try {
    if (fs.existsSync(storyFilePath(storyId))) fs.unlinkSync(storyFilePath(storyId));
  } catch {}
  try {
    if (fs.existsSync(storyBakPath(storyId))) fs.unlinkSync(storyBakPath(storyId));
  } catch {}
  try {
    const dir = getStoryDir(getDataDir(), storyId);
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
}

// —— 实体 id → storyId 索引 —— //
// 避免每次保存正文都遍历解析整个作品库。索引在进程内常驻，写盘/删除时增量维护。
type IndexedEntityType =
  | 'characters'
  | 'character_relations'
  | 'outlines'
  | 'volumes'
  | 'chapters'
  | 'sections';

let entityStoryIndex: Map<string, string> | null = null;
const storyIndexKeys = new Map<string, Set<string>>();

function indexKey(type: string, id: string): string {
  return `${type}:${id}`;
}

function refreshStoryIndex(storyId: string, bundle: StoryBundle): void {
  if (!entityStoryIndex) return;
  const previous = storyIndexKeys.get(storyId);
  if (previous) {
    for (const key of previous) entityStoryIndex.delete(key);
  }
  const keys = new Set<string>();
  const add = (type: string, id: string | null | undefined) => {
    if (!id) return;
    const key = indexKey(type, id);
    entityStoryIndex!.set(key, storyId);
    keys.add(key);
  };
  for (const row of bundle.characters) add('characters', row.id);
  for (const row of bundle.character_relations) add('character_relations', row.id);
  for (const row of bundle.outlines) add('outlines', row.id);
  for (const row of bundle.volumes) add('volumes', row.id);
  for (const row of bundle.chapters) add('chapters', row.id);
  for (const row of bundle.sections) add('sections', row.id);
  storyIndexKeys.set(storyId, keys);
}

function buildEntityIndex(): void {
  entityStoryIndex = new Map();
  storyIndexKeys.clear();
  for (const sid of listStoryIds()) {
    const bundle = readStoryMetadata(sid);
    if (bundle) refreshStoryIndex(sid, bundle);
  }
}

function forgetStoryIndex(storyId: string): void {
  if (!entityStoryIndex) return;
  const keys = storyIndexKeys.get(storyId);
  if (keys) {
    for (const key of keys) entityStoryIndex.delete(key);
    storyIndexKeys.delete(storyId);
  }
}

/** 列出 stories/ 目录下所有 storyId（兼容单文件与 perStory 目录；排除 __trash） */
function listStoryIds(): string[] {
  const dir = getStoriesDir();
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    return entries
      .filter((entry) => {
        if (entry.isDirectory()) {
          return entry.name !== '__trash' && !entry.name.startsWith('.');
        }
        return entry.name.endsWith('.json') && !entry.name.endsWith('.json.bak');
      })
      .map((entry) => (entry.isDirectory() ? entry.name : entry.name.replace(/\.json$/, '')))
      .filter((id) => id !== '__trash');
  } catch {
    return [];
  }
}

/** 列出 __trash/ 目录下所有 storyId */
function listTrashedStoryIds(): string[] {
  const dir = getTrashDir();
  try {
    const files = fs.readdirSync(dir);
    return files
      .filter((f) => f.endsWith('.json') && !f.endsWith('.json.bak'))
      .map((f) => f.replace(/\.json$/, ''));
  } catch {
    return [];
  }
}

/** 读取全局 JSON 文件（带 .bak 恢复，用于 favorites/story_favorites/story_stats） */
function loadGlobalJSON<T>(name: string, fallback: T): T {
  const filePath = dataFilePath(name);
  return loadJSONWithRecovery<T>(filePath, `${filePath}.bak`, fallback);
}

/** 写入全局 JSON 文件（tmp + rename 原子替换 + .bak 备份） */
function saveGlobalJSON(name: string, data: unknown): void {
  const filePath = dataFilePath(name);
  saveJSONWithBackup(filePath, `${filePath}.bak`, data);
}

/** 读取模板文件（带 .bak） */
function readTemplateFile<T>(name: string, fallback: T): T {
  return loadJSONWithRecovery<T>(templateFilePath(name), templateBakPath(name), fallback);
}

/** 写入模板文件（带 .bak） */
function writeTemplateFile<T>(name: string, data: T): void {
  saveJSONWithBackup(templateFilePath(name), templateBakPath(name), data);
}

// —— 初始化 —— //

let initialized = false;

export function initMainDatabase(): void {
  if (initialized) return;
  migrateFromUserDataIfNeeded();
  const dir = getDataDir();
  console.log('[db-main] data directory:', dir);

  // 确保子目录存在
  getStoriesDir();
  getTrashDir();
  getTemplatesDir();

  // 存储布局：首次启动确定「单文件 / perStory 目录」；旧单文件数据先迁移到目录布局
  // 已显式选择 bundle（如用户回滚）时不再次迁移，否则回滚无效
  const hadLayout = readStorageLayout(dir);
  const layout = initializeStorageLayout(dir);
  if (layout === 'bundle' && !hadLayout) {
    try {
      const migration = migrateAllLegacyBundles(dir, {
        createSnapshot: () => ensureDailySnapshot(dir),
      });
      if (migration.migrated > 0) {
        writeStorageLayout(dir, 'perStory');
      }
    } catch (e) {
      console.warn('[db-main] per-story 迁移失败，继续使用单文件布局:', e);
    }
  }

  // 迁移旧格式（AnkeCreatorData/ 下的 10 个全局文件）
  migrateFromOldFormatIfNeeded();

  // 初始化全局文件（favorites / story_favorites / story_stats）
  if (!fs.existsSync(dataFilePath('favorites'))) {
    saveGlobalJSON('favorites', {});
  }
  if (!fs.existsSync(dataFilePath('story_favorites'))) {
    saveGlobalJSON('story_favorites', {});
  }
  if (!fs.existsSync(dataFilePath('story_stats'))) {
    saveGlobalJSON('story_stats', {});
  }

  // 需求6:首次启动预填常用素材网站
  seedMaterialSitesIfEmpty();

  // 初始化模板文件
  if (!fs.existsSync(templateFilePath('world_templates'))) {
    writeTemplateFile('world_templates', {});
  }
  if (!fs.existsSync(templateFilePath('character_templates'))) {
    writeTemplateFile('character_templates', {});
  }

  initialized = true;

  // 启动迁移：如果 story_stats.json 为空但 stories 不为空，全量填充
  migrateStoryStatsIfNeeded();

  // v14：数据迁移（v13 "根目录"子目录污染，幂等，重复运行无副作用）
  try {
    migrateV13RootFolderBugData();
  } catch (e) {
    console.warn('[imageLibrary] v14 migration 失败:', e);
  }

  // v21：把旧 local:// URL 迁移为 local:/// 格式（与 scanImageDirectory 保持一致）
  try {
    migrateLocalUrlToPathBased();
  } catch (e) {
    console.warn('[imageLibrary] v21 URL 迁移失败:', e);
  }

  // v3.6：把内联在 bundle 里的节正文拆分到 <data>/sections/（后台分批执行，不阻塞启动）
  startSectionSidecarMigration();

  // 导入缺陷修复：作品目录 content 为空但侧车存有正文 → 幂等回填
  // （导入链路只写侧车，直接读作品目录会得到空正文）
  try {
    const repaired = repairEmptySectionContent({ dataDir: getDataDir() });
    if (repaired.repaired > 0) {
      console.log(
        `[db-main] 已从侧车回填 ${repaired.repaired} 个节的正文（扫描 ${repaired.stories} 个作品）`,
      );
    }
  } catch (e) {
    console.warn('[db-main] 节正文回填失败（不影响启动）:', e);
  }
}

const SECTION_SIDECAR_MARKER = '.migrated-sections-sidecar-v1';
const SECTION_SIDECAR_BACKUP_DIR = 'backup/pre-sections-sidecar';

/**
 * 后台迁移：把旧数据中内联的 section.content / section.bbcode 拆到侧车文件。
 *
 * 安全性：
 *   - 每个 story 在写锁内处理，避免与正在编辑的自动保存 race
 *   - 先写侧车、再写 bundle；侧车写入失败的行保持内联，绝不置空
 *   - 全部成功后写标记文件，之后启动不再扫描
 *   - 迁移前把整份 bundle 复制到 backup/pre-sections-sidecar/（一次性，便于回滚）
 */
function startSectionSidecarMigration(): void {
  const marker = path.join(getDataDir(), SECTION_SIDECAR_MARKER);
  if (fs.existsSync(marker)) return;
  const storyIds = listStoryIds();
  if (storyIds.length === 0) {
    try {
      fs.writeFileSync(marker, JSON.stringify({ at: nowISO(), stories: 0 }), 'utf-8');
    } catch {
      /* 标记写入失败则下次重试，无副作用 */
    }
    return;
  }

  let index = 0;
  let failures = 0;
  const step = async (): Promise<void> => {
    if (index >= storyIds.length) {
      if (failures === 0) {
        try {
          fs.writeFileSync(
            marker,
            JSON.stringify({ at: nowISO(), stories: storyIds.length, failures: 0 }),
            'utf-8',
          );
        } catch {
          /* 下次启动重试 */
        }
      } else {
        console.warn(`[db-main] 节正文迁移有 ${failures} 个作品失败，下次启动重试`);
      }
      return;
    }
    const storyId = storyIds[index++];
    try {
      await withStoryWriteLock(storyId, () => migrateStorySectionSidecars(storyId));
    } catch (e) {
      failures++;
      console.error(`[db-main] 节正文迁移失败: ${storyId}`, e);
    }
    setTimeout(() => void step(), 0);
  };
  setTimeout(() => void step(), 0);
}

function migrateStorySectionSidecars(storyId: string): void {
  const bundle = readStoryFile(storyId);
  if (!bundle) return;
  // 备份整份 bundle（一次性，便于用户回滚到拆分前的格式）
  const backupDir = path.join(getDataDir(), SECTION_SIDECAR_BACKUP_DIR);
  const backupPath = path.join(backupDir, `${storyId}.json`);
  try {
    if (!fs.existsSync(backupPath)) {
      if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
      fs.copyFileSync(storyFilePath(storyId), backupPath);
    }
  } catch (e) {
    console.warn(`[db-main] 备份 bundle 失败（继续迁移）: ${storyId}`, e);
  }
  if (!splitInlineSectionContent(bundle)) return;
  writeStoryFile(storyId, bundle);
}

/** 旧格式 → per-story 文件迁移 */
function migrateFromOldFormatIfNeeded(): void {
  const oldDataDir = path.join(getDataDirFromPaths(), '..', 'AnkeCreatorData');
  // 检查旧目录是否存在（注意：getDataDir 已改为 data/，旧目录是同级 AnkeCreatorData/）
  // 实际旧路径是 <dataRoot>/AnkeCreatorData/
  const dataRoot = path.dirname(getDataDirFromPaths());
  const legacyDir = path.join(dataRoot, 'AnkeCreatorData');
  const migrationFlag = path.join(getDataDir(), '.migrated-from-old-format');

  if (fs.existsSync(migrationFlag)) {
    return; // 已迁移
  }

  if (!fs.existsSync(legacyDir)) {
    return; // 无旧数据
  }

  console.log('[db-main] 检测到旧格式数据，开始迁移:', legacyDir);
  const startMs = Date.now();

  try {
    // 读取旧的 10 个全局表
    const readOld = <T>(name: string): Record<string, T> => {
      const p = path.join(legacyDir, `${name}.json`);
      if (!fs.existsSync(p)) return {};
      try {
        return JSON.parse(fs.readFileSync(p, 'utf-8')) as Record<string, T>;
      } catch {
        return {};
      }
    };

    const oldStories = readOld<StoryRow>('stories');
    const oldCharacters = readOld<CharacterRow>('characters');
    const oldOutlines = readOld<OutlineRow>('outlines');
    const oldVolumes = readOld<VolumeRow>('volumes');
    const oldChapters = readOld<ChapterRow>('chapters');
    const oldSections = readOld<SectionRow>('sections');
    const oldRelations = readOld<RelationRow>('character_relations');

    // 为每个 story 组装 bundle
    let count = 0;
    for (const storyId of Object.keys(oldStories)) {
      const story = oldStories[storyId];
      const volumes = Object.values(oldVolumes).filter((v) => v.story_id === storyId);
      const chapters = Object.values(oldChapters).filter((c) => c.story_id === storyId);
      const chapterIds = new Set(chapters.map((c) => c.id));
      const sections = Object.values(oldSections).filter((s) => s.chapter_id && chapterIds.has(s.chapter_id));
      const characters = Object.values(oldCharacters).filter((c) => c.story_id === storyId);
      const relations = Object.values(oldRelations).filter((r) => r.story_id === storyId);
      const outlines = Object.values(oldOutlines).filter((o) => o.story_id === storyId);

      const wordCount = sections.reduce((sum, s) => sum + (s.word_count || 0), 0);
      const bundle: StoryBundle = {
        format: 'anke-creator-story-v2',
        version: '2.0',
        exportedAt: nowISO(),
        story,
        volumes,
        chapters,
        sections,
        characters,
        character_relations: relations,
        outlines,
        dice_history: [],
        stats: {
          word_count: wordCount,
          section_count: sections.length,
          chapter_count: chapters.length,
        },
      };

      // 若 story 已软删除，写入 __trash/，否则写入 stories/
      const targetPath = story.is_deleted === 1 ? trashedStoryFilePath(storyId) : storyFilePath(storyId);
      try {
        fs.writeFileSync(targetPath, JSON.stringify(bundle, null, 0), 'utf-8');
        count++;
      } catch (e) {
        console.error(`[db-main] 迁移 story ${storyId} 失败:`, e);
      }
    }

    // 复制人物模板文件
    const oldCharTpl = path.join(legacyDir, 'character_templates.json');
    if (fs.existsSync(oldCharTpl)) {
      try {
        const data = JSON.parse(fs.readFileSync(oldCharTpl, 'utf-8'));
        writeTemplateFile('character_templates', data);
      } catch {}
    }

    // 复制 favorites / story_favorites
    for (const name of ['favorites', 'story_favorites', 'story_stats']) {
      const oldFile = path.join(legacyDir, `${name}.json`);
      if (fs.existsSync(oldFile)) {
        try {
          const data = JSON.parse(fs.readFileSync(oldFile, 'utf-8'));
          saveGlobalJSON(name, data);
        } catch {}
      }
    }

    // 写迁移标记
    fs.writeFileSync(
      migrationFlag,
      JSON.stringify(
        {
          migratedAt: nowISO(),
          from: legacyDir,
          to: getDataDir(),
          storyCount: count,
          note: '旧格式数据已迁移到 per-story 文件，旧 AnkeCreatorData/ 保留作为备份',
        },
        null,
        2,
      ),
      'utf-8',
    );

    const elapsed = Date.now() - startMs;
    console.log(`[db-main] 旧格式迁移完成：${count} 个作品，耗时 ${elapsed}ms`);
    console.log('[db-main] 旧数据保留在:', legacyDir);
  } catch (e) {
    console.error('[db-main] 旧格式迁移失败:', e);
    // 不写标记，下次启动重试
  }
}

/** 首次运行迁移：如果 story_stats.json 为空但 stories 不为空，全量填充 */
function migrateStoryStatsIfNeeded(): void {
  const statsAll = readStoryStatsAll();
  const stories = listStories();
  if (stories.length > 0 && Object.keys(statsAll).length === 0) {
    console.log(
      `[db-main] 首次运行 stats 迁移：开始为 ${stories.length} 个作品计算 stats...`,
    );
    for (const s of stories) recomputeStoryStats(s.id);
    console.log('[db-main] stats 迁移完成');
  }
}

// —— Story Stats 缓存 —— //

function readStoryStatsAll(): Record<string, StoryStatsRow> {
  return loadGlobalJSON<Record<string, StoryStatsRow>>('story_stats', {});
}

function writeStoryStatsAll(all: Record<string, StoryStatsRow>): void {
  saveGlobalJSON('story_stats', all);
}

function readStoryStats(storyId: string): StoryStatsRow | null {
  return readStoryStatsAll()[storyId] || null;
}

function writeStoryStats(
  storyId: string,
  row: Omit<StoryStatsRow, 'story_id' | 'updated_at'>,
): void {
  const all = readStoryStatsAll();
  all[storyId] = { ...row, story_id: storyId, updated_at: nowISO() };
  writeStoryStatsAll(all);
}

function deleteStoryStats(storyId: string): void {
  const all = readStoryStatsAll();
  if (all[storyId]) {
    delete all[storyId];
    writeStoryStatsAll(all);
  }
}

/** 内部版本:不获取写锁(供已持锁的函数调用) */
function _recomputeStoryStatsUnlocked(storyId: string): void {
  const bundle = readStoryFile(storyId);
  if (!bundle) return;
  const wordCount = bundle.sections.reduce((sum, s) => sum + (s.word_count || 0), 0);
  const newStats = {
    word_count: wordCount,
    section_count: bundle.sections.length,
    chapter_count: bundle.chapters.length,
  };
  // 更新 per-story 文件中的 stats 字段
  bundle.stats = newStats;
  writeStoryFile(storyId, bundle);
  // 更新全局缓存
  writeStoryStats(storyId, newStats);
}

/** 公共版本:获取写锁(供外部调用) */
export function recomputeStoryStats(storyId: string): Promise<void> {
  return withStoryWriteLock(storyId, () => _recomputeStoryStatsUnlocked(storyId));
}

/** 重新计算指定章节的字数（所有节的 word_count 之和），并更新 bundle.chapters */
function recomputeChapterWordCount(bundle: StoryBundle, chapterId: string): number {
  const wc = bundle.sections
    .filter((s) => s.chapter_id === chapterId)
    .reduce((sum, s) => sum + (s.word_count || 0), 0);
  const idx = bundle.chapters.findIndex((c) => c.id === chapterId);
  if (idx >= 0) bundle.chapters[idx].word_count = wc;
  return wc;
}

/** 重新计算指定卷的字数（卷下所有章的节字数之和），并更新 bundle.volumes */
function recomputeVolumeWordCount(bundle: StoryBundle, volumeId: string): number {
  const chapterIds = new Set(
    bundle.chapters.filter((c) => c.volume_id === volumeId).map((c) => c.id),
  );
  const wc = bundle.sections
    .filter((s) => s.chapter_id && chapterIds.has(s.chapter_id))
    .reduce((sum, s) => sum + (s.word_count || 0), 0);
  const idx = bundle.volumes.findIndex((v) => v.id === volumeId);
  if (idx >= 0) bundle.volumes[idx].word_count = wc;
  return wc;
}

/** 重新计算指定章节及其所属卷的字数（节内容变化时调用） */
function recomputeChapterAndVolumeWordCount(bundle: StoryBundle, chapterId: string): void {
  const chIdx = bundle.chapters.findIndex((c) => c.id === chapterId);
  if (chIdx < 0) return;
  recomputeChapterWordCount(bundle, chapterId);
  const volId = bundle.chapters[chIdx].volume_id;
  if (volId) recomputeVolumeWordCount(bundle, volId);
}

/**
 * 重新计算指定 story 下所有 sections 的 word_count，并反向回填章/卷 word_count
 * 用于导入流程完成后校准字数缓存，确保进度条走完时所有字数都已正确落盘
 * 内部版本:不获取写锁(供已持锁的函数调用)
 */
function _recomputeStoryWordCountsUnlocked(storyId: string): void {
  const bundle = readStoryFile(storyId);
  if (!bundle) return;
  // 旧数据先把内联正文拆到侧车，避免重算时把正文再写回 bundle
  splitInlineSectionContent(bundle);
  // 对所有 sections 重新计算 word_count（正文从侧车读取）
  for (const s of bundle.sections) {
    const full = hydrateSectionRow(s);
    const wc = countWordsInHtml(full.content ?? null);
    s.word_count = wc;
    if (full.content != null || full.bbcode != null) {
      writeSectionContentFile({
        id: s.id,
        content: full.content ?? null,
        bbcode: full.bbcode ?? null,
        word_count: wc,
      });
    }
  }
  // 反向回填所有章的字数
  for (const ch of bundle.chapters) {
    recomputeChapterWordCount(bundle, ch.id);
  }
  // 反向回填所有卷的字数
  for (const v of bundle.volumes) {
    recomputeVolumeWordCount(bundle, v.id);
  }
  const now = nowISO();
  bundle.story.updated_at = now;
  writeStoryFile(storyId, bundle);
  _recomputeStoryStatsUnlocked(storyId);
}

/** 公共版本:获取写锁(供外部调用) */
export function recomputeStoryWordCounts(storyId: string): Promise<void> {
  return withStoryWriteLock(storyId, () => _recomputeStoryWordCountsUnlocked(storyId));
}

// —— Story —— //

export function listStories(): StoryRow[] {
  const ids = listStoryIds();
  const stories: StoryRow[] = [];
  for (const id of ids) {
    const bundle = readStoryFile(id);
    if (bundle && bundle.story && !bundle.story.is_deleted) {
      stories.push(bundle.story);
    }
  }
  return stories.sort((a, b) => {
    if (a.is_pinned !== b.is_pinned) return b.is_pinned - a.is_pinned;
    return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
  });
}

export interface StoryWithStats extends StoryRow {
  wordCount: number;
  sectionCount: number;
  chapterCount: number;
}

export function listStoriesWithStats(): StoryWithStats[] {
  const stories = listStories();
  if (stories.length === 0) return [];
  const statsAll = readStoryStatsAll();
  return stories.map((story) => {
    const stats = statsAll[story.id];
    return {
      ...story,
      wordCount: stats?.word_count ?? 0,
      sectionCount: stats?.section_count ?? 0,
      chapterCount: stats?.chapter_count ?? 0,
    };
  });
}

export function getStory(id: string): StoryRow | undefined {
  const bundle = readStoryFile(id);
  return bundle?.story;
}

export function createStory(data: { title: string; description?: string; category?: string }): StoryRow {
  const existing = listStories();
  const order = existing.length > 0 ? Math.max(...existing.map((s) => s.order_index || 0)) + 1 : 0;
  const now = nowISO();
  const row: StoryRow = {
    id: uuid4(),
    title: data.title || '未命名作品',
    description: data.description || '',
    category: data.category || '',
    order_index: order,
    is_starred: 0,
    is_pinned: 0,
    created_at: now,
    updated_at: now,
  };
  const bundle = emptyBundle(row);
  writeStoryFile(row.id, bundle);
  writeStoryStats(row.id, { word_count: 0, section_count: 0, chapter_count: 0 });
  return row;
}

export function updateStory(id: string, patch: Partial<StoryRow>): StoryRow | undefined {
  const bundle = readStoryFile(id);
  if (!bundle) return undefined;
  bundle.story = { ...bundle.story, ...patch, updated_at: nowISO() };
  writeStoryFile(id, bundle);
  return bundle.story;
}

export function deleteStory(id: string): void {
  // 先清理该作品所有节的正文侧车
  const bundle = readStoryFile(id);
  if (bundle) {
    for (const s of bundle.sections) deleteSectionContentFile(s.id);
  }
  // 物理删除落盘文件（单文件 or perStory 目录）
  removeStoryStorageFiles(id);
  // 维护 stats 缓存
  deleteStoryStats(id);
  // 维护实体索引
  forgetStoryIndex(id);
  // 维护收藏夹关联
  cleanupStoryFromFavorites(id);
}

export function softDeleteStory(id: string): void {
  const bundle = readStoryFile(id);
  if (!bundle) return;
  const now = nowISO();
  bundle.story = { ...bundle.story, is_deleted: 1, deleted_at: now, updated_at: now };
  // 移动到 __trash/
  const trashPath = trashedStoryFilePath(id);
  try {
    fs.writeFileSync(trashPath, JSON.stringify(bundle, null, 0), 'utf-8');
    // 删除 stories/ 下的落盘文件（单文件 + .bak，或 perStory 目录）
    removeStoryStorageFiles(id);
  } catch (e) {
    console.error('[db-main] softDeleteStory failed:', e);
  }
}

export function restoreStory(id: string): void {
  const trashPath = trashedStoryFilePath(id);
  if (!fs.existsSync(trashPath)) return;
  try {
    const raw = fs.readFileSync(trashPath, 'utf-8');
    const bundle = JSON.parse(raw) as StoryBundle;
    const now = nowISO();
    bundle.story = { ...bundle.story, is_deleted: 0, deleted_at: '', updated_at: now };
    // 回收站中的旧数据可能仍内联正文，恢复时顺手拆分到侧车
    splitInlineSectionContent(bundle);
    writeStoryFile(id, bundle);
    fs.unlinkSync(trashPath);
  } catch (e) {
    console.error('[db-main] restoreStory failed:', e);
  }
}

export function permanentlyDeleteStory(id: string): void {
  // 删除 __trash/ 下的文件（先读出来清理正文侧车）
  const trashPath = trashedStoryFilePath(id);
  try {
    if (fs.existsSync(trashPath)) {
      const bundle = JSON.parse(fs.readFileSync(trashPath, 'utf-8')) as StoryBundle;
      for (const s of bundle.sections || []) deleteSectionContentFile(s.id);
      fs.unlinkSync(trashPath);
    }
  } catch (e) {
    console.error('[db-main] permanentlyDeleteStory 清理回收站失败:', e);
  }
  // 也删除 stories/ 下的（防止残留）
  deleteStory(id);
}

export function listTrashedStories(): StoryRow[] {
  const ids = listTrashedStoryIds();
  const stories: StoryRow[] = [];
  for (const id of ids) {
    try {
      const raw = fs.readFileSync(trashedStoryFilePath(id), 'utf-8');
      const bundle = JSON.parse(raw) as StoryBundle;
      if (bundle.story) stories.push(bundle.story);
    } catch {}
  }
  return stories.sort(
    (a, b) =>
      new Date(b.deleted_at || b.updated_at).getTime() -
      new Date(a.deleted_at || a.updated_at).getTime(),
  );
}

export function cleanupOldTrashed(days: number): number {
  const threshold = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const trashed = listTrashedStories();
  let count = 0;
  for (const s of trashed) {
    if (s.is_deleted === 1 && s.deleted_at && s.deleted_at < threshold) {
      permanentlyDeleteStory(s.id);
      count++;
    }
  }
  return count;
}

// —— Character —— //

export function listCharacters(storyId: string): any[] {
  const bundle = readStoryFile(storyId);
  if (!bundle) return [];
  return bundle.characters
    .filter((r) => r.story_id === storyId)
    .sort((a, b) => (a.order_index || 0) - (b.order_index || 0))
    .map((r) => ({
      id: r.id,
      story_id: r.story_id,
      name: r.name,
      avatar: r.avatar || '',
      personality: r.personality || '',
      attributes: parseJSON<Record<string, string | number>>(r.attributes, {}),
      notes: r.notes || '',
      variants: parseJSON<CharacterVariantRow[]>(r.variants, []),
      order_index: r.order_index,
      created_at: r.created_at,
      updated_at: r.updated_at,
    }));
}

export function createCharacter(data: {
  story_id: string;
  name: string;
  avatar?: string;
  personality?: string;
  attributes?: Record<string, string | number>;
  notes?: string;
  order_index?: number;
}): any {
  const bundle = readStoryFile(data.story_id);
  if (!bundle) throw new Error('story not found: ' + data.story_id);
  const existing = bundle.characters;
  const order = typeof data.order_index === 'number' ? data.order_index : nextOrderIndex(existing);
  const now = nowISO();
  const row: CharacterRow = {
    id: uuid4(),
    story_id: data.story_id,
    name: data.name || '未命名角色',
    avatar: data.avatar || '',
    personality: data.personality || '',
    attributes: serializeJSON(data.attributes || {}),
    notes: data.notes || '',
    variants: serializeJSON([]),
    order_index: order,
    created_at: now,
    updated_at: now,
  };
  bundle.characters.push(row);
  writeStoryFile(data.story_id, bundle);
  return {
    id: row.id,
    story_id: row.story_id,
    name: row.name,
    avatar: row.avatar,
    personality: row.personality,
    attributes: parseJSON(row.attributes, {}),
    notes: row.notes,
    variants: [],
    order_index: row.order_index,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function updateCharacter(
  id: string,
  patch: Partial<{
    name: string;
    avatar: string;
    personality: string;
    attributes: Record<string, string | number> | string;
    notes: string;
    order_index: number;
  }>,
): any | undefined {
  const storyId = findStoryIdByEntityId(id, 'characters');
  if (!storyId) return undefined;
  const bundle = readStoryFile(storyId);
  if (!bundle) return undefined;
  const idx = bundle.characters.findIndex((r) => r.id === id);
  if (idx < 0) return undefined;
  const dbPatch: any = {};
  if ('name' in patch) dbPatch.name = patch.name;
  if ('avatar' in patch) dbPatch.avatar = patch.avatar;
  if ('personality' in patch) dbPatch.personality = patch.personality;
  if ('notes' in patch) dbPatch.notes = patch.notes;
  if ('order_index' in patch) dbPatch.order_index = patch.order_index;
  if ('attributes' in patch) {
    dbPatch.attributes = typeof patch.attributes === 'string' ? patch.attributes : serializeJSON(patch.attributes);
  }
  bundle.characters[idx] = { ...bundle.characters[idx], ...dbPatch, updated_at: nowISO() };
  writeStoryFile(storyId, bundle);
  const row = bundle.characters[idx];
  return {
    id: row.id,
    story_id: row.story_id,
    name: row.name,
    avatar: row.avatar,
    personality: row.personality,
    attributes: parseJSON(row.attributes, {}),
    notes: row.notes,
    variants: parseJSON<CharacterVariantRow[]>(row.variants, []),
    order_index: row.order_index,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function deleteCharacter(id: string): void {
  const storyId = findStoryIdByEntityId(id, 'characters');
  if (!storyId) return;
  const bundle = readStoryFile(storyId);
  if (!bundle) return;
  bundle.characters = bundle.characters.filter((r) => r.id !== id);
  writeStoryFile(storyId, bundle);
}

export function reorderCharacters(storyId: string, orderedIds: string[]): void {
  const bundle = readStoryFile(storyId);
  if (!bundle) return;
  const orderMap: Record<string, number> = {};
  orderedIds.forEach((id, i) => (orderMap[id] = i));
  bundle.characters = bundle.characters
    .map((r) => ({ ...r, order_index: orderMap[r.id] ?? r.order_index }))
    .sort((a, b) => (a.order_index || 0) - (b.order_index || 0));
  writeStoryFile(storyId, bundle);
}

// —— Character Variants —— //

function findCharacterInBundle(bundle: StoryBundle, characterId: string): CharacterRow | undefined {
  return bundle.characters.find((c) => c.id === characterId);
}

export function listCharacterVariants(characterId: string): CharacterVariantRow[] {
  // 需要遍历所有 stories 找到 character（variants 内嵌在 characters 中）
  // 优化：先按 characterId 反查 storyId（用 findStoryIdByEntityId）
  const storyId = findStoryIdByEntityId(characterId, 'characters');
  if (!storyId) return [];
  const bundle = readStoryFile(storyId);
  if (!bundle) return [];
  const char = findCharacterInBundle(bundle, characterId);
  if (!char) return [];
  return parseJSON<CharacterVariantRow[]>(char.variants, []).sort(
    (a, b) => (a.order_index || 0) - (b.order_index || 0),
  );
}

export function createCharacterVariant(data: { character_id: string; name: string; url: string; category?: string; order_index?: number }): CharacterVariantRow {
  const storyId = findStoryIdByEntityId(data.character_id, 'characters');
  if (!storyId) throw new Error('character not found: ' + data.character_id);
  const bundle = readStoryFile(storyId);
  if (!bundle) throw new Error('story not found: ' + storyId);
  const charIdx = bundle.characters.findIndex((c) => c.id === data.character_id);
  if (charIdx < 0) throw new Error('character not found: ' + data.character_id);
  const variants = parseJSON<CharacterVariantRow[]>(bundle.characters[charIdx].variants, []);
  const order = typeof data.order_index === 'number' ? data.order_index : variants.length;
  const category = (data.category || '').trim() || undefined;
  const newVar: CharacterVariantRow = { id: uuid4(), name: data.name || '差分', url: data.url || '', category, order_index: order };
  variants.push(newVar);
  bundle.characters[charIdx].variants = serializeJSON(variants);
  bundle.characters[charIdx].updated_at = nowISO();
  writeStoryFile(storyId, bundle);
  return newVar;
}

export function createCharacterVariantsBatch(characterId: string, items: { name?: string; url: string; category?: string }[]): CharacterVariantRow[] {
  const storyId = findStoryIdByEntityId(characterId, 'characters');
  if (!storyId) throw new Error('character not found: ' + characterId);
  const bundle = readStoryFile(storyId);
  if (!bundle) throw new Error('story not found: ' + storyId);
  const charIdx = bundle.characters.findIndex((c) => c.id === characterId);
  if (charIdx < 0) throw new Error('character not found: ' + characterId);
  const variants = parseJSON<CharacterVariantRow[]>(bundle.characters[charIdx].variants, []);
  let order = variants.length;
  const created: CharacterVariantRow[] = [];
  for (const it of items) {
    const newVar: CharacterVariantRow = {
      id: uuid4(),
      name: (it.name || '差分').trim(),
      url: it.url || '',
      category: (it.category || '').trim() || undefined,
      order_index: order++,
    };
    variants.push(newVar);
    created.push(newVar);
  }
  bundle.characters[charIdx].variants = serializeJSON(variants);
  bundle.characters[charIdx].updated_at = nowISO();
  writeStoryFile(storyId, bundle);
  return created;
}

export function updateCharacterVariant(id: string, patch: Partial<{ name: string; url: string; category: string; order_index: number }>): void {
  // 遍历所有 stories 查找 variant
  const ids = listStoryIds();
  for (const storyId of ids) {
    const bundle = readStoryFile(storyId);
    if (!bundle) continue;
    let found = false;
    for (let i = 0; i < bundle.characters.length; i++) {
      const variants = parseJSON<CharacterVariantRow[]>(bundle.characters[i].variants, []);
      const idx = variants.findIndex((v) => v.id === id);
      if (idx >= 0) {
        variants[idx] = { ...variants[idx], ...patch };
        bundle.characters[i].variants = serializeJSON(variants);
        bundle.characters[i].updated_at = nowISO();
        found = true;
        break;
      }
    }
    if (found) {
      writeStoryFile(storyId, bundle);
      return;
    }
  }
}

export function deleteCharacterVariant(id: string): void {
  const ids = listStoryIds();
  for (const storyId of ids) {
    const bundle = readStoryFile(storyId);
    if (!bundle) continue;
    let found = false;
    for (let i = 0; i < bundle.characters.length; i++) {
      const variants = parseJSON<CharacterVariantRow[]>(bundle.characters[i].variants, []);
      const filtered = variants.filter((v) => v.id !== id);
      if (filtered.length !== variants.length) {
        bundle.characters[i].variants = serializeJSON(filtered);
        bundle.characters[i].updated_at = nowISO();
        found = true;
        break;
      }
    }
    if (found) {
      writeStoryFile(storyId, bundle);
      return;
    }
  }
}

export function reorderCharacterVariants(characterId: string, orderedIds: string[]): void {
  const storyId = findStoryIdByEntityId(characterId, 'characters');
  if (!storyId) return;
  const bundle = readStoryFile(storyId);
  if (!bundle) return;
  const charIdx = bundle.characters.findIndex((c) => c.id === characterId);
  if (charIdx < 0) return;
  const orderMap: Record<string, number> = {};
  orderedIds.forEach((id, i) => (orderMap[id] = i));
  const variants = parseJSON<CharacterVariantRow[]>(bundle.characters[charIdx].variants, [])
    .map((v) => ({ ...v, order_index: orderMap[v.id] ?? v.order_index }))
    .sort((a, b) => (a.order_index || 0) - (b.order_index || 0));
  bundle.characters[charIdx].variants = serializeJSON(variants);
  bundle.characters[charIdx].updated_at = nowISO();
  writeStoryFile(storyId, bundle);
}

// —— Character Relations —— //

export function listCharacterRelations(storyId: string): RelationRow[] {
  const bundle = readStoryFile(storyId);
  if (!bundle) return [];
  return bundle.character_relations
    .filter((r) => r.story_id === storyId)
    .sort((a, b) => (a.order_index || 0) - (b.order_index || 0));
}

export function createCharacterRelation(data: { story_id: string; source_id: string; target_id: string; relation: string; note?: string; order_index?: number }): RelationRow {
  const bundle = readStoryFile(data.story_id);
  if (!bundle) throw new Error('story not found: ' + data.story_id);
  const existing = bundle.character_relations;
  const order = typeof data.order_index === 'number' ? data.order_index : nextOrderIndex(existing);
  const now = nowISO();
  const row: RelationRow = {
    id: uuid4(),
    story_id: data.story_id,
    source_id: data.source_id,
    target_id: data.target_id,
    relation: data.relation || '',
    note: data.note || '',
    order_index: order,
    created_at: now,
    updated_at: now,
  };
  bundle.character_relations.push(row);
  writeStoryFile(data.story_id, bundle);
  return row;
}

export function updateCharacterRelation(id: string, patch: Partial<RelationRow>): RelationRow | undefined {
  const storyId = findStoryIdByEntityId(id, 'character_relations');
  if (!storyId) return undefined;
  const bundle = readStoryFile(storyId);
  if (!bundle) return undefined;
  const idx = bundle.character_relations.findIndex((r) => r.id === id);
  if (idx < 0) return undefined;
  bundle.character_relations[idx] = { ...bundle.character_relations[idx], ...patch, updated_at: nowISO() };
  writeStoryFile(storyId, bundle);
  return bundle.character_relations[idx];
}

export function deleteCharacterRelation(id: string): void {
  const storyId = findStoryIdByEntityId(id, 'character_relations');
  if (!storyId) return;
  const bundle = readStoryFile(storyId);
  if (!bundle) return;
  bundle.character_relations = bundle.character_relations.filter((r) => r.id !== id);
  writeStoryFile(storyId, bundle);
}

// —— Outline —— //

export function listOutlines(storyId: string): OutlineRow[] {
  const bundle = readStoryFile(storyId);
  if (!bundle) return [];
  return bundle.outlines
    .filter((r) => r.story_id === storyId)
    .sort((a, b) => (a.order_index || 0) - (b.order_index || 0));
}

export function createOutline(data: { story_id: string; content: string; order_index?: number }): OutlineRow {
  const bundle = readStoryFile(data.story_id);
  if (!bundle) throw new Error('story not found: ' + data.story_id);
  const existing = bundle.outlines;
  const order = typeof data.order_index === 'number' ? data.order_index : nextOrderIndex(existing);
  const now = nowISO();
  const row: OutlineRow = {
    id: uuid4(),
    story_id: data.story_id,
    content: data.content,
    order_index: order,
    created_at: now,
    updated_at: now,
  };
  bundle.outlines.push(row);
  writeStoryFile(data.story_id, bundle);
  return row;
}

export function updateOutline(id: string, patch: Partial<{ content: string; order_index: number }>): OutlineRow | undefined {
  const storyId = findStoryIdByEntityId(id, 'outlines');
  if (!storyId) return undefined;
  const bundle = readStoryFile(storyId);
  if (!bundle) return undefined;
  const idx = bundle.outlines.findIndex((r) => r.id === id);
  if (idx < 0) return undefined;
  bundle.outlines[idx] = { ...bundle.outlines[idx], ...patch, updated_at: nowISO() };
  writeStoryFile(storyId, bundle);
  return bundle.outlines[idx];
}

export function deleteOutline(id: string): void {
  const storyId = findStoryIdByEntityId(id, 'outlines');
  if (!storyId) return;
  const bundle = readStoryFile(storyId);
  if (!bundle) return;
  bundle.outlines = bundle.outlines.filter((r) => r.id !== id);
  writeStoryFile(storyId, bundle);
}

// —— Volume —— //

export function listVolumes(storyId: string): VolumeRow[] {
  const bundle = readStoryFile(storyId);
  if (!bundle) return [];
  return bundle.volumes
    .filter((r) => r.story_id === storyId)
    .sort((a, b) => (a.order_index || 0) - (b.order_index || 0));
}

export function createVolume(data: { story_id: string; title: string; order_index?: number }): Promise<VolumeRow> {
  return withStoryWriteLock(data.story_id, () => {
    const bundle = readStoryFile(data.story_id);
    if (!bundle) throw new Error('story not found: ' + data.story_id);
    const existing = bundle.volumes;
    const order = typeof data.order_index === 'number' ? data.order_index : nextOrderIndex(existing);
    const now = nowISO();
    const row: VolumeRow = {
      id: uuid4(),
      story_id: data.story_id,
      title: data.title,
      order_index: order,
      created_at: now,
      updated_at: now,
    };
    bundle.volumes.push(row);
    bundle.story.updated_at = now;
    writeStoryFile(data.story_id, bundle);
    return row;
  });
}

export function updateVolume(id: string, patch: Partial<VolumeRow>): Promise<VolumeRow | undefined> {
  const storyId = findStoryIdByEntityId(id, 'volumes');
  if (!storyId) return Promise.resolve(undefined);
  return withStoryWriteLock(storyId, () => {
    const bundle = readStoryFile(storyId);
    if (!bundle) return undefined;
    const idx = bundle.volumes.findIndex((r) => r.id === id);
    if (idx < 0) return undefined;
    bundle.volumes[idx] = { ...bundle.volumes[idx], ...patch, updated_at: nowISO() };
    bundle.story.updated_at = nowISO();
    writeStoryFile(storyId, bundle);
    return bundle.volumes[idx];
  });
}

export function deleteVolume(id: string): Promise<void> {
  const storyId = findStoryIdByEntityId(id, 'volumes');
  if (!storyId) return Promise.resolve();
  return withStoryWriteLock(storyId, () => {
    const bundle = readStoryFile(storyId);
    if (!bundle) return;
    // 级联删除该卷下的章和节
    const chaptersToDel = bundle.chapters.filter((c) => c.volume_id === id);
    const removedSectionIds: string[] = [];
    for (const ch of chaptersToDel) {
      for (const s of bundle.sections) {
        if (s.chapter_id === ch.id) removedSectionIds.push(s.id);
      }
      bundle.sections = bundle.sections.filter((s) => s.chapter_id !== ch.id);
    }
    bundle.chapters = bundle.chapters.filter((c) => c.volume_id !== id);
    bundle.volumes = bundle.volumes.filter((r) => r.id !== id);
    bundle.story.updated_at = nowISO();
    writeStoryFile(storyId, bundle);
    for (const secId of removedSectionIds) deleteSectionContentFile(secId);
    _recomputeStoryStatsUnlocked(storyId);
  });
}

export function reorderVolumes(storyId: string, orderedIds: string[]): Promise<void> {
  return withStoryWriteLock(storyId, () => {
    const bundle = readStoryFile(storyId);
    if (!bundle) return;
    const orderMap: Record<string, number> = {};
    orderedIds.forEach((id, i) => (orderMap[id] = i));
    bundle.volumes = bundle.volumes
      .map((r) => ({ ...r, order_index: orderMap[r.id] ?? r.order_index }))
      .sort((a, b) => (a.order_index || 0) - (b.order_index || 0));
    bundle.story.updated_at = nowISO();
    writeStoryFile(storyId, bundle);
  });
}

// —— Chapter —— //

export function listChapters(storyId: string): ChapterRow[] {
  const bundle = readStoryFile(storyId);
  if (!bundle) return [];
  return bundle.chapters
    .filter((r) => r.story_id === storyId)
    .sort((a, b) => (a.order_index || 0) - (b.order_index || 0));
}

export function listChaptersByVolume(volumeId: string): ChapterRow[] {
  // 需要遍历所有 stories 找到 volumeId
  const ids = listStoryIds();
  for (const storyId of ids) {
    const bundle = readStoryFile(storyId);
    if (!bundle) continue;
    const chapters = bundle.chapters
      .filter((r) => r.volume_id === volumeId)
      .sort((a, b) => (a.order_index || 0) - (b.order_index || 0));
    if (chapters.length > 0) return chapters;
  }
  return [];
}

export function createChapter(data: { story_id: string; volume_id?: string | null; title: string; order_index?: number }): Promise<ChapterRow> {
  return withStoryWriteLock(data.story_id, () => {
    const bundle = readStoryFile(data.story_id);
    if (!bundle) throw new Error('story not found: ' + data.story_id);
    const existing = bundle.chapters;
    const order = typeof data.order_index === 'number' ? data.order_index : nextOrderIndex(existing);
    const now = nowISO();
    const row: ChapterRow = {
      id: uuid4(),
      story_id: data.story_id,
      volume_id: data.volume_id ?? null,
      title: data.title,
      order_index: order,
      created_at: now,
      updated_at: now,
    };
    bundle.chapters.push(row);
    bundle.story.updated_at = now;
    writeStoryFile(data.story_id, bundle);
    // 内部调用不获取锁(已持锁),避免死锁
    _recomputeStoryStatsUnlocked(data.story_id);
    return row;
  });
}

export function updateChapter(id: string, patch: Partial<ChapterRow>): Promise<ChapterRow | undefined> {
  const storyId = findStoryIdByEntityId(id, 'chapters');
  if (!storyId) return Promise.resolve(undefined);
  return withStoryWriteLock(storyId, () => {
    const bundle = readStoryFile(storyId);
    if (!bundle) return undefined;
    const idx = bundle.chapters.findIndex((r) => r.id === id);
    if (idx < 0) return undefined;
    bundle.chapters[idx] = { ...bundle.chapters[idx], ...patch, updated_at: nowISO() };
    bundle.story.updated_at = nowISO();
    writeStoryFile(storyId, bundle);
    return bundle.chapters[idx];
  });
}

export function deleteChapter(id: string): Promise<void> {
  const storyId = findStoryIdByEntityId(id, 'chapters');
  if (!storyId) return Promise.resolve();
  return withStoryWriteLock(storyId, () => {
    const bundle = readStoryFile(storyId);
    if (!bundle) return;
    // 记录章所属的卷，用于删除后重算卷字数
    const ch = bundle.chapters.find((r) => r.id === id);
    const volId = ch?.volume_id;
    // 级联删除该章下的节
    const removedSectionIds = bundle.sections.filter((s) => s.chapter_id === id).map((s) => s.id);
    bundle.sections = bundle.sections.filter((s) => s.chapter_id !== id);
    bundle.chapters = bundle.chapters.filter((r) => r.id !== id);
    // 重算所属卷的字数
    if (volId) recomputeVolumeWordCount(bundle, volId);
    bundle.story.updated_at = nowISO();
    writeStoryFile(storyId, bundle);
    for (const secId of removedSectionIds) deleteSectionContentFile(secId);
    // 内部调用不获取锁(已持锁),避免死锁
    _recomputeStoryStatsUnlocked(storyId);
  });
}

export function reorderChapters(storyId: string, orderedIds: string[]): Promise<void> {
  return withStoryWriteLock(storyId, () => {
    const bundle = readStoryFile(storyId);
    if (!bundle) return;
    const orderMap: Record<string, number> = {};
    orderedIds.forEach((id, i) => (orderMap[id] = i));
    bundle.chapters = bundle.chapters
      .map((r) => ({ ...r, order_index: orderMap[r.id] ?? r.order_index }))
      .sort((a, b) => (a.order_index || 0) - (b.order_index || 0));
    writeStoryFile(storyId, bundle);
  });
}

export function moveChapters(
  storyId: string,
  targetVolumeId: string | null,
  orderedIds: string[],
): Promise<void> {
  return withStoryWriteLock(storyId, () => {
    const bundle = readStoryFile(storyId);
    if (!bundle) return;
    // 记录受影响的卷（源卷 + 目标卷）
    const affectedVolumeIds = new Set<string>();
    for (const ch of bundle.chapters) {
      if (orderedIds.includes(ch.id) && ch.volume_id) {
        affectedVolumeIds.add(ch.volume_id);
      }
    }
    if (targetVolumeId) affectedVolumeIds.add(targetVolumeId);
    const orderMap: Record<string, number> = {};
    orderedIds.forEach((id, i) => (orderMap[id] = i));
    bundle.chapters = bundle.chapters.map((r) =>
      orderedIds.includes(r.id)
        ? { ...r, volume_id: targetVolumeId, order_index: orderMap[r.id], updated_at: nowISO() }
        : r,
    );
    // 重算受影响卷的字数
    for (const volId of affectedVolumeIds) {
      recomputeVolumeWordCount(bundle, volId);
    }
    bundle.story.updated_at = nowISO();
    writeStoryFile(storyId, bundle);
  });
}

// —— Section —— //

/** 读取章节下的节元数据行（不读正文侧车，供列表/目录使用） */
function listSectionRowsRaw(chapterId: string): SectionRow[] {
  // 通过实体索引定位 story（避免每次遍历整个作品库）
  const storyId = findStoryIdByChapterId(chapterId);
  if (!storyId) return [];
  const bundle = readStoryFile(storyId);
  if (!bundle) return [];
  return bundle.sections
    .filter((r) => r.chapter_id === chapterId)
    .sort((a, b) => {
      const ao = a.order_index || 0;
      const bo = b.order_index || 0;
      if (ao !== bo) return ao - bo;
      // secondary key 用 id 保证同 order_index 时排序稳定
      return a.id < b.id ? -1 : 1;
    });
}

export function listSections(chapterId: string): SectionRow[] {
  return listSectionRowsRaw(chapterId).map((row) => hydrateSectionRow(row));
}

export function listSectionMetadata(chapterId: string) {
  return listSectionRowsRaw(chapterId).map((r) => ({
    id: r.id,
    chapter_id: r.chapter_id,
    title: r.title,
    order_index: r.order_index,
    word_count: r.word_count || 0,
    created_at: r.created_at,
    updated_at: r.updated_at,
  }));
}

export function createSection(data: { chapter_id: string; title: string; content?: string | null; bbcode?: string | null; order_index?: number }): Promise<SectionRow> {
  // 通过 chapter_id 反查 storyId(在锁外做查找)
  const storyId = findStoryIdByChapterId(data.chapter_id);
  if (!storyId) throw new Error('chapter not found: ' + data.chapter_id);
  return withStoryWriteLock(storyId, () => {
    const bundle = readStoryFile(storyId);
    if (!bundle) throw new Error('story not found: ' + storyId);
    const existing = bundle.sections.filter((s) => s.chapter_id === data.chapter_id);
    const order = typeof data.order_index === 'number' ? data.order_index : nextOrderIndex(existing);
    const content = data.content ?? null;
    const bbcode = data.bbcode ?? null;
    const wc = countWordsInHtml(content);
    const now = nowISO();
    // perStory：正文直接落在作品目录的 sections 文件里；bundle 布局只存元数据
    const isPerStory = resolveStorageLayout(getDataDir()) === 'perStory';
    const row: SectionRow = {
      id: uuid4(),
      chapter_id: data.chapter_id,
      title: data.title,
      content: isPerStory ? content : null,
      bbcode: isPerStory ? bbcode : null,
      word_count: wc,
      order_index: order,
      created_at: now,
      updated_at: now,
    };
    // 先写正文侧车，成功后才写 bundle（失败则本节不会被创建）
    writeSectionContentFile({ id: row.id, content, bbcode, word_count: wc, updated_at: now });
    bundle.sections.push(row);
    recomputeChapterAndVolumeWordCount(bundle, data.chapter_id);
    bundle.story.updated_at = now;
    writeStoryFile(storyId, bundle);
    // 内部调用不获取锁(已持锁),避免死锁
    _recomputeStoryStatsUnlocked(storyId);
    return { ...row, content, bbcode };
  });
}

export function updateSection(id: string, patch: Partial<SectionRow>): Promise<SectionRow | undefined> {
  const storyId = findStoryIdByEntityId(id, 'sections');
  if (!storyId) return Promise.resolve(undefined);
  return withStoryWriteLock(storyId, () => {
    const bundle = readStoryFile(storyId);
    if (!bundle) return undefined;
    const idx = bundle.sections.findIndex((r) => r.id === id);
    if (idx < 0) return undefined;
    const chId = bundle.sections[idx].chapter_id;
    const contentChanged = patch.content !== undefined;
    const bbcodeChanged = patch.bbcode !== undefined;
    let row: SectionRow = { ...bundle.sections[idx], ...patch, updated_at: nowISO() };
    if (contentChanged) row.word_count = countWordsInHtml(patch.content ?? null);
    if (contentChanged || bbcodeChanged) {
      if (resolveStorageLayout(getDataDir()) === 'perStory') {
        // perStory：正文随 bundle 行一起写入作品目录的 sections 文件
        row = { ...row, updated_at: nowISO() };
      } else {
        // 正文 / BBCode 写入侧车，bundle 只保留元数据
        row = persistSectionContentSidecar(row, {
          ...(contentChanged ? { content: patch.content ?? null } : {}),
          ...(bbcodeChanged ? { bbcode: patch.bbcode ?? null } : {}),
        });
      }
    }
    bundle.sections[idx] = row;
    if (contentChanged && chId) recomputeChapterAndVolumeWordCount(bundle, chId);
    bundle.story.updated_at = nowISO();
    writeStoryFile(storyId, bundle);
    if (contentChanged) _recomputeStoryStatsUnlocked(storyId);
    return hydrateSectionRow(bundle.sections[idx]);
  });
}

export function deleteSection(id: string): Promise<void> {
  const storyId = findStoryIdByEntityId(id, 'sections');
  if (!storyId) return Promise.resolve();
  return withStoryWriteLock(storyId, () => {
    const bundle = readStoryFile(storyId);
    if (!bundle) return;
    const sec = bundle.sections.find((r) => r.id === id);
    const chId = sec?.chapter_id;
    bundle.sections = bundle.sections.filter((r) => r.id !== id);
    if (chId) recomputeChapterAndVolumeWordCount(bundle, chId);
    bundle.story.updated_at = nowISO();
    writeStoryFile(storyId, bundle);
    // bundle 写入成功后再删正文侧车，避免写失败时正文先丢
    deleteSectionContentFile(id);
    _recomputeStoryStatsUnlocked(storyId);
  });
}

// —— Bulk Create (导入加速) —— //

export async function bulkCreateVolumes(rows: Array<{ story_id: string; title: string; order_index?: number; _oldId?: string }>): Promise<Array<{ id: string; _oldId?: string }>> {
  // 按 story_id 分组，每个 story 单独加锁
  const byStory: Record<string, Array<{ story_id: string; title: string; order_index?: number; _oldId?: string }>> = {};
  for (const r of rows) {
    if (!byStory[r.story_id]) byStory[r.story_id] = [];
    byStory[r.story_id].push(r);
  }
  const result: Array<{ id: string; _oldId?: string }> = [];
  const now = nowISO();
  for (const storyId of Object.keys(byStory)) {
    // 每个 story 单独加锁,避免与其他写操作 race
    await withStoryWriteLock(storyId, () => {
      const bundle = readStoryFile(storyId);
      if (!bundle) return;
      for (const r of byStory[storyId]) {
        const id = uuid4();
        const order = typeof r.order_index === 'number' ? r.order_index : nextOrderIndex(bundle.volumes);
        bundle.volumes.push({
          id,
          story_id: storyId,
          title: r.title,
          order_index: order,
          word_count: 0,
          created_at: now,
          updated_at: now,
        });
        result.push({ id, _oldId: r._oldId });
      }
      bundle.story.updated_at = now;
      writeStoryFile(storyId, bundle);
      // 内部调用不获取锁(已持锁),避免死锁
      _recomputeStoryStatsUnlocked(storyId);
    });
  }
  return result;
}

export async function bulkCreateChapters(rows: Array<{ story_id: string; volume_id?: string | null; title: string; order_index?: number; _oldId?: string }>): Promise<Array<{ id: string; _oldId?: string }>> {
  const byStory: Record<string, typeof rows> = {};
  for (const r of rows) {
    if (!byStory[r.story_id]) byStory[r.story_id] = [];
    byStory[r.story_id].push(r);
  }
  const result: Array<{ id: string; _oldId?: string }> = [];
  const now = nowISO();
  for (const storyId of Object.keys(byStory)) {
    // 每个 story 单独加锁,避免与其他写操作 race
    await withStoryWriteLock(storyId, () => {
      const bundle = readStoryFile(storyId);
      if (!bundle) return;
      for (const r of byStory[storyId]) {
        const id = uuid4();
        const order = typeof r.order_index === 'number' ? r.order_index : nextOrderIndex(bundle.chapters);
        bundle.chapters.push({
          id,
          story_id: storyId,
          volume_id: r.volume_id ?? null,
          title: r.title,
          order_index: order,
          word_count: 0,
          created_at: now,
          updated_at: now,
        });
        result.push({ id, _oldId: r._oldId });
      }
      bundle.story.updated_at = now;
      writeStoryFile(storyId, bundle);
      // 内部调用不获取锁(已持锁),避免死锁
      _recomputeStoryStatsUnlocked(storyId);
    });
  }
  return result;
}

export async function bulkCreateSections(rows: Array<{ chapter_id: string; title: string; content?: string | null; bbcode?: string | null; order_index?: number; _oldId?: string }>): Promise<Array<{ id: string; _oldId?: string }>> {
  // 通过 chapter_id 反查 storyId，按 story 分组
  const byStory: Record<string, typeof rows> = {};
  const chapterToStory: Record<string, string> = {};
  // 先扫描所有 stories 建立 chapterId → storyId 映射
  const storyIds = listStoryIds();
  for (const sid of storyIds) {
    const bundle = readStoryFile(sid);
    if (!bundle) continue;
    for (const ch of bundle.chapters) {
      chapterToStory[ch.id] = sid;
    }
  }
  for (const r of rows) {
    const sid = chapterToStory[r.chapter_id];
    if (!sid) continue;
    if (!byStory[sid]) byStory[sid] = [];
    byStory[sid].push(r);
  }
  const result: Array<{ id: string; _oldId?: string }> = [];
  const now = nowISO();
  for (const storyId of Object.keys(byStory)) {
    // 每个 story 单独加锁,避免与其他写操作 race
    await withStoryWriteLock(storyId, () => {
      const bundle = readStoryFile(storyId);
      if (!bundle) return;
      // === 归一化 order_index 防御 ===
      // 按 chapter_id 分组,每组按原 order_index 升序排,然后重写为 0..N-1
      // 防止 import 数据中同 order_index 重复/跳号/负数造成落库冲突
      const groupedByChapter: Record<string, Array<{ row: typeof rows[number]; normOrder: number }>> = {};
      for (const r of byStory[storyId]) {
        if (!groupedByChapter[r.chapter_id]) groupedByChapter[r.chapter_id] = [];
        groupedByChapter[r.chapter_id].push({ row: r, normOrder: r.order_index ?? 0 });
      }
      for (const chId of Object.keys(groupedByChapter)) {
        groupedByChapter[chId].sort((a, b) => a.normOrder - b.normOrder);
        groupedByChapter[chId].forEach((item, idx) => {
          item.normOrder = idx;
        });
      }
      // 写库阶段使用归一化后的 order_index
      for (const chId of Object.keys(groupedByChapter)) {
        for (const item of groupedByChapter[chId]) {
          const r = item.row;
          const id = uuid4();
          const wc = countWordsInHtml(r.content ?? null);
          // 正文侧车先落盘，bundle 只存元数据
          writeSectionContentFile({
            id,
            content: r.content ?? null,
            bbcode: r.bbcode ?? null,
            word_count: wc,
            updated_at: now,
          });
          bundle.sections.push({
            id,
            chapter_id: r.chapter_id,
            title: r.title,
            content: null,
            bbcode: null,
            word_count: wc,
            order_index: item.normOrder,
            created_at: now,
            updated_at: now,
          });
          result.push({ id, _oldId: r._oldId });
        }
      }
      // 重新计算受影响章/卷的字数缓存
      const affectedChapterIds = new Set(byStory[storyId].map((r) => r.chapter_id));
      for (const chId of affectedChapterIds) {
        recomputeChapterAndVolumeWordCount(bundle, chId);
      }
      bundle.story.updated_at = now;
      writeStoryFile(storyId, bundle);
      // 内部调用不获取锁(已持锁),避免死锁
      _recomputeStoryStatsUnlocked(storyId);
    });
  }
  return result;
}

function readSectionFromPerStory(id: string): SectionContentFile | null {
  if (resolveStorageLayout(getDataDir()) !== 'perStory') return null;
  const storyId = findStoryIdByEntityId(id, 'sections');
  if (!storyId) return null;
  const dir = getStoryDir(getDataDir(), storyId);
  const manifest = readStoryManifest(dir);
  return manifest ? readSectionFromManifest<SectionContentFile>(dir, manifest, id) : null;
}

export function getSectionContent(id: string): string | null {
  // perStory：正文存在 stories/<id>/sections/<sectionId>.json
  // 注意：导入后的作品目录 content 可能为 null（正文只在侧车），不能直接返回 null
  const fromDir = readSectionFromPerStory(id);
  if (fromDir?.content != null) return fromDir.content;
  // 侧车是 bundle 布局的正文唯一事实来源；perStory 下也用于回填空正文
  const side = readSectionContentFile(id);
  if (side?.content != null) return side.content;
  if (fromDir) return null;
  // 旧数据兼容：正文还内联在 bundle 中
  const storyId = findStoryIdByEntityId(id, 'sections');
  if (!storyId) return null;
  const bundle = readStoryFile(storyId);
  if (!bundle) return null;
  const sec = bundle.sections.find((s) => s.id === id);
  return sec ? sec.content : null;
}

/** 读取节的 BBCode 缓存（与 content 同一份落盘位置；旧数据回退到 bundle 内联字段） */
export function getSectionBBCode(id: string): string | null {
  const fromDir = readSectionFromPerStory(id);
  if (fromDir?.bbcode != null) return fromDir.bbcode;
  const side = readSectionContentFile(id);
  if (side?.bbcode != null) return side.bbcode;
  if (fromDir) return null;
  const storyId = findStoryIdByEntityId(id, 'sections');
  if (!storyId) return null;
  const bundle = readStoryFile(storyId);
  if (!bundle) return null;
  const sec = bundle.sections.find((s) => s.id === id);
  return sec ? (sec.bbcode ?? null) : null;
}

const PER_STORY_ENTITY_FILES: Record<StoryEntityName, string> = {
  story: 'story.json',
  volumes: 'volumes.json',
  chapters: 'chapters.json',
  world: 'world.json',
  characters: 'characters.json',
  dice: 'dice.json',
};

function writePerStoryEntity<T>(
  dir: string,
  manifest: StoryManifest,
  name: StoryEntityName,
  data: T,
): void {
  const fileName = PER_STORY_ENTITY_FILES[name];
  const prev = manifest.files[name];
  const generation = (prev?.generation ?? 0) + 1;
  writeJsonAtomic(path.join(dir, fileName), data, generation);
  manifest.files[name] = {
    path: fileName,
    generation,
    count: Array.isArray(data) ? data.length : undefined,
  };
}

/**
 * perStory 布局下保存单节正文的快路径。
 *
 * 旧实现每次自动保存都会 readStoryFile 读取整部作品所有节正文，再 writeStoryFile
 * 对每个节做 JSON 序列化比较 —— 作品越大保存越慢，输入体验卡顿。
 * 这里只读写：目标节文件 + 章节/卷/作品元数据 + manifest，复杂度与作品总节数无关。
 * 任何结构不符合预期时返回 false，调用方回退到通用路径。
 */
function setSectionContentPerStoryFast(
  storyId: string,
  id: string,
  content: string | null,
  bbcode: string | null | undefined,
): boolean {
  const dir = getStoryDir(getDataDir(), storyId);
  const manifest = readStoryManifest(dir);
  if (!manifest) return false;
  const chaptersPayload = readEntityFromManifest<{
    list: ChapterRow[];
    sections: SectionRow[];
  }>(dir, manifest, 'chapters');
  const volumes = readEntityFromManifest<VolumeRow[]>(dir, manifest, 'volumes');
  const story = readEntityFromManifest<StoryRow & { stats?: StoryBundle['stats'] }>(
    dir,
    manifest,
    'story',
  );
  if (!chaptersPayload || !Array.isArray(chaptersPayload.sections) || !volumes || !story) {
    return false;
  }
  const idx = chaptersPayload.sections.findIndex((s) => s.id === id);
  if (idx < 0) return false;

  const prevMeta = chaptersPayload.sections[idx];
  const oldWc = prevMeta.word_count || 0;
  const wc = countWordsInHtml(content);
  const now = nowISO();
  let nextBbcode: string | null;
  if (bbcode === undefined) {
    const existing = readSectionFromManifest<{ bbcode?: string | null }>(dir, manifest, id);
    nextBbcode = existing?.bbcode ?? prevMeta.bbcode ?? null;
  } else {
    nextBbcode = bbcode ?? null;
  }

  // 1) 先写目标节正文文件（原子替换 + .bak）
  const relative = `sections/${id}.json`;
  const prevSectionEntry = manifest.sections[id];
  const sectionGeneration = (prevSectionEntry?.generation ?? 0) + 1;
  writeJsonAtomic(
    path.join(dir, relative),
    {
      id,
      content: content ?? null,
      bbcode: nextBbcode,
      word_count: wc,
      updated_at: now,
    },
    sectionGeneration,
  );
  manifest.sections[id] = { path: relative, generation: sectionGeneration };

  // 2) 更新章节/卷/作品元数据（仅元数据文件，体积小）
  chaptersPayload.sections[idx] = { ...prevMeta, word_count: wc, updated_at: now };
  const chapter = prevMeta.chapter_id
    ? chaptersPayload.list.find((c) => c.id === prevMeta.chapter_id)
    : undefined;
  if (chapter) {
    chapter.word_count = chaptersPayload.sections
      .filter((s) => s.chapter_id === chapter.id)
      .reduce((sum, s) => sum + (s.word_count || 0), 0);
    const volume = chapter.volume_id ? volumes.find((v) => v.id === chapter.volume_id) : undefined;
    if (volume) {
      const chapterIds = new Set(
        chaptersPayload.list.filter((c) => c.volume_id === volume.id).map((c) => c.id),
      );
      const volumeWc = chaptersPayload.sections
        .filter((s) => s.chapter_id && chapterIds.has(s.chapter_id))
        .reduce((sum, s) => sum + (s.word_count || 0), 0);
      if ((volume.word_count || 0) !== volumeWc) {
        volume.word_count = volumeWc;
        writePerStoryEntity(dir, manifest, 'volumes', volumes);
      }
    }
  }
  writePerStoryEntity(dir, manifest, 'chapters', chaptersPayload);

  const prevStats = story.stats;
  const nextStats = {
    word_count: Math.max(0, (prevStats?.word_count || 0) + (wc - oldWc)),
    section_count: chaptersPayload.sections.length,
    chapter_count: chaptersPayload.list.length,
  };
  writePerStoryEntity(dir, manifest, 'story', { ...story, stats: nextStats, updated_at: now });

  manifest.generation = (manifest.generation ?? 0) + 1;
  manifest.updatedAt = now;
  writeStoryManifest(dir, manifest);

  // 3) 同步全局 stats 缓存
  writeStoryStats(storyId, nextStats);
  return true;
}

/**
 * 设置节内容(富文本 HTML)
 * 单次 read-modify-write 原子操作,配合 withStoryWriteLock 串行化,避免并发 lost-update
 * 内部一次性更新:content / word_count / chapter&volume word_count / story stats / stats 缓存
 */
export function setSectionContent(
  id: string,
  content: string | null,
  bbcode?: string | null,
): Promise<void> {
  const storyId = findStoryIdByEntityId(id, 'sections');
  if (!storyId) return Promise.resolve();
  return withStoryWriteLock(storyId, () => {
    const isPerStory = resolveStorageLayout(getDataDir()) === 'perStory';
    if (isPerStory && setSectionContentPerStoryFast(storyId, id, content, bbcode)) return;
    const bundle = readStoryFile(storyId);
    if (!bundle) return;
    const idx = bundle.sections.findIndex((s) => s.id === id);
    if (idx < 0) return;
    const oldWc = bundle.sections[idx].word_count || 0;
    const wc = countWordsInHtml(content);
    const now = nowISO();
    let existingBbcode: string | null = bundle.sections[idx].bbcode ?? null;
    if (isPerStory) {
      const dir = getStoryDir(getDataDir(), storyId);
      const manifest = readStoryManifest(dir);
      const existing = manifest
        ? readSectionFromManifest<SectionContentFile>(dir, manifest, id)
        : null;
      existingBbcode = existing?.bbcode ?? existingBbcode;
    }
    // 1) 先写正文（perStory 写进作品目录的 sections 文件；bundle 布局写侧车）
    //    失败会抛错，bundle 保持原样
    //    bbcode 显式传入时与 content 同一次原子写入，避免出现「正文已变、缓存未变」的中间态
    const metadataRow = isPerStory
      ? { ...bundle.sections[idx], content: null, bbcode: null, word_count: wc, updated_at: now }
      : persistSectionContentSidecar(
          { ...bundle.sections[idx], word_count: wc },
          bbcode === undefined ? { content } : { content, bbcode },
        );
    // 2) 再更新 bundle 中的元数据（字数统计等）
    bundle.sections[idx] = { ...metadataRow, word_count: wc };
    if (isPerStory) {
      bundle.sections[idx].content = content ?? null;
      bundle.sections[idx].bbcode =
        bbcode === undefined ? existingBbcode : (bbcode ?? null);
    }
    const chId = bundle.sections[idx].chapter_id;
    if (chId) recomputeChapterAndVolumeWordCount(bundle, chId);
    // 单次写入:同时更新 per-story 文件中的 stats 字段
    bundle.stats = {
      word_count: Math.max(0, (bundle.stats?.word_count || 0) + (wc - oldWc)),
      section_count: bundle.sections.length,
      chapter_count: bundle.chapters.length,
    };
    bundle.story.updated_at = nowISO();
    writeStoryFile(storyId, bundle);
    // 同步更新全局 stats 缓存文件
    writeStoryStats(storyId, bundle.stats);
  });
}

export function reorderSections(chapterId: string, orderedIds: string[]): Promise<void> {
  const storyId = findStoryIdByChapterId(chapterId);
  if (!storyId) return Promise.resolve();
  return withStoryWriteLock(storyId, () => {
    const bundle = readStoryFile(storyId);
    if (!bundle) return;
    const orderMap: Record<string, number> = {};
    orderedIds.forEach((id, i) => (orderMap[id] = i));
    bundle.sections = bundle.sections.map((r) =>
      r.chapter_id === chapterId
        ? { ...r, order_index: orderMap[r.id] ?? r.order_index, updated_at: nowISO() }
        : r,
    );
    bundle.story.updated_at = nowISO();
    writeStoryFile(storyId, bundle);
  });
}

export async function moveSections(
  targetChapterId: string | null,
  orderedIds: string[],
): Promise<void> {
  // 目标 chapter 与源 story 都通过实体索引查询，避免遍历整个作品库
  const targetStoryId: string | null = targetChapterId
    ? findStoryIdByEntityId(targetChapterId, 'chapters')
    : null;
  const orderedIdSet = new Set(orderedIds);
  const sourceStoryIds = new Set<string>();
  for (const sectionId of orderedIds) {
    const sid = findStoryIdByEntityId(sectionId, 'sections');
    if (sid) sourceStoryIds.add(sid);
  }
  // 目标章节必须存在。若目标为空/已失效，直接 no-op：
  // 下面的第一阶段会先把节从源作品移除，找不到目标就会永久删除这些节。
  if (!targetChapterId || !targetStoryId) return;
  // 受影响的所有 storyId(去重排序,避免死锁)
  const affectedStoryIds = Array.from(new Set([...sourceStoryIds, ...(targetStoryId ? [targetStoryId] : [])])).sort();
  if (affectedStoryIds.length === 0) return;

  const orderMap: Record<string, number> = {};
  orderedIds.forEach((id, i) => (orderMap[id] = i));
  const now = nowISO();

  // 第一阶段:从源 stories 中移除被移动的 sections(每个 story 单独加锁)
  const movedSections: SectionRow[] = [];
  for (const sid of affectedStoryIds) {
    if (!sourceStoryIds.has(sid)) continue;
    // 跳过目标 story(目标 story 在第二阶段统一处理:先移除再加入)
    if (sid === targetStoryId) continue;
    await withStoryWriteLock(sid, () => {
      const bundle = readStoryFile(sid);
      if (!bundle) return;
      const remaining: SectionRow[] = [];
      for (const s of bundle.sections) {
        if (orderedIdSet.has(s.id)) {
          // 先把正文落到侧车（旧数据的内联正文也在此完成迁移），再从源作品移除
          movedSections.push(persistSectionContentSidecar(s));
        } else {
          remaining.push(s);
        }
      }
      if (movedSections.length === 0) return;
      bundle.sections = remaining;
      // 重算受影响章/卷字数
      const affectedChapterIds = new Set<string>();
      for (const s of movedSections) {
        if (s.chapter_id) affectedChapterIds.add(s.chapter_id);
      }
      for (const chId of affectedChapterIds) {
        recomputeChapterAndVolumeWordCount(bundle, chId);
      }
      bundle.story.updated_at = now;
      writeStoryFile(sid, bundle);
    });
  }

  // 如果目标 story 也是源 story(同 story 内移动),先在锁内收集被移动的 sections
  if (targetStoryId && sourceStoryIds.has(targetStoryId)) {
    await withStoryWriteLock(targetStoryId, () => {
      const bundle = readStoryFile(targetStoryId!);
      if (!bundle) return;
      const remaining: SectionRow[] = [];
      for (const s of bundle.sections) {
        if (orderedIdSet.has(s.id)) {
          movedSections.push(persistSectionContentSidecar(s));
        } else {
          remaining.push(s);
        }
      }
      bundle.sections = remaining;
      // 先暂存,后面再加回来(下面再次获取锁会死锁,所以同 story 内一次性完成)
      // 重新加入目标章
      for (const s of movedSections) {
        bundle.sections.push({
          ...s,
          chapter_id: targetChapterId,
          order_index: orderMap[s.id] ?? s.order_index,
          updated_at: now,
        });
      }
      // 重算所有受影响章/卷字数
      const affectedChapterIds = new Set<string>();
      for (const s of movedSections) {
        if (s.chapter_id) affectedChapterIds.add(s.chapter_id);
      }
      if (targetChapterId) affectedChapterIds.add(targetChapterId);
      for (const chId of affectedChapterIds) {
        recomputeChapterAndVolumeWordCount(bundle, chId);
      }
      bundle.story.updated_at = now;
      writeStoryFile(targetStoryId!, bundle);
    });
    return;
  }

  // 第二阶段:把移除的 sections 加到目标 story(目标 story 不是源 story 的情况)
  if (targetStoryId && movedSections.length > 0) {
    await withStoryWriteLock(targetStoryId, () => {
      const bundle = readStoryFile(targetStoryId!);
      if (!bundle) return;
      for (const s of movedSections) {
        bundle.sections.push({
          ...s,
          chapter_id: targetChapterId,
          order_index: orderMap[s.id] ?? s.order_index,
          updated_at: now,
        });
      }
      // 重算目标章/卷字数
      if (targetChapterId) {
        recomputeChapterAndVolumeWordCount(bundle, targetChapterId);
      }
      bundle.story.updated_at = now;
      writeStoryFile(targetStoryId!, bundle);
    });
  }
}

// —— 辅助：根据实体 id 反查 storyId —— //

function findStoryIdByEntityId(entityId: string, entityType: IndexedEntityType): string | null {
  if (!entityStoryIndex) buildEntityIndex();
  const hit = entityStoryIndex?.get(indexKey(entityType, entityId));
  if (hit) return hit;

  // 索引未命中：可能是索引建立后由外部写入的旧数据，兜底扫描一次并补齐索引
  for (const storyId of listStoryIds()) {
    const bundle = readStoryMetadata(storyId);
    if (!bundle) continue;
    const rows: Array<{ id: string }> =
      entityType === 'sections' ? bundle.sections
        : entityType === 'chapters' ? bundle.chapters
          : entityType === 'volumes' ? bundle.volumes
            : entityType === 'characters' ? bundle.characters
              : entityType === 'character_relations' ? bundle.character_relations
                : bundle.outlines;
    if (rows.some((r) => r.id === entityId)) {
      refreshStoryIndex(storyId, bundle);
      return storyId;
    }
  }
  return null;
}

function findStoryIdByChapterId(chapterId: string): string | null {
  return findStoryIdByEntityId(chapterId, 'chapters');
}

// —— Templates —— //

export function listCharacterTemplates(): CharacterTemplate[] {
  const all = readTemplateFile<Record<string, any>>('character_templates', {});
  return Object.values(all)
    .sort(
      (a, b) =>
        (a.order_index ?? 0) - (b.order_index ?? 0) ||
        new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime(),
    )
    .map((r) => ({
      id: r.id,
      name: r.name,
      avatar: r.avatar || '',
      personality: r.personality || '',
      attributes: parseJSON<Record<string, string | number>>(r.attributes, {}),
      notes: r.notes || '',
      variants: parseJSON<CharacterVariant[]>(r.variants, []),
      order_index: r.order_index ?? 0,
      created_at: r.created_at,
      updated_at: r.updated_at,
    } as CharacterTemplate));
}

export function createCharacterTemplate(data: {
  name: string;
  avatar?: string;
  personality?: string;
  attributes?: Record<string, string | number>;
  notes?: string;
  variants?: CharacterVariant[];
}): CharacterTemplate {
  const all = readTemplateFile<Record<string, any>>('character_templates', {});
  const order = Object.values(all).length;
  const now = nowISO();
  const row: any = {
    id: uuid4(),
    name: data.name,
    avatar: data.avatar || '',
    personality: data.personality || '',
    attributes: serializeJSON(data.attributes || {}),
    notes: data.notes || '',
    variants: serializeJSON(data.variants || []),
    order_index: order,
    created_at: now,
    updated_at: now,
  };
  all[row.id] = row;
  writeTemplateFile('character_templates', all);
  return {
    id: row.id,
    name: row.name,
    avatar: row.avatar,
    personality: row.personality,
    attributes: parseJSON(row.attributes, {}),
    notes: row.notes,
    variants: parseJSON<CharacterVariant[]>(row.variants, []),
    order_index: row.order_index ?? 0,
    created_at: row.created_at,
    updated_at: row.updated_at,
  } as CharacterTemplate;
}

export function updateCharacterTemplate(
  id: string,
  patch: Partial<{
    name: string;
    avatar: string;
    personality: string;
    attributes: Record<string, string | number>;
    notes: string;
    variants: CharacterVariant[];
    order_index: number;
  }>,
): CharacterTemplate | undefined {
  const all = readTemplateFile<Record<string, any>>('character_templates', {});
  if (!all[id]) return undefined;
  const dbPatch: any = {};
  if ('name' in patch) dbPatch.name = patch.name;
  if ('avatar' in patch) dbPatch.avatar = patch.avatar;
  if ('personality' in patch) dbPatch.personality = patch.personality;
  if ('notes' in patch) dbPatch.notes = patch.notes;
  if ('attributes' in patch) dbPatch.attributes = serializeJSON(patch.attributes);
  if ('variants' in patch) dbPatch.variants = serializeJSON(patch.variants);
  if ('order_index' in patch) dbPatch.order_index = patch.order_index;
  all[id] = { ...all[id], ...dbPatch, updated_at: nowISO() };
  writeTemplateFile('character_templates', all);
  const row = all[id];
  return {
    id: row.id,
    name: row.name,
    avatar: row.avatar,
    personality: row.personality,
    attributes: parseJSON(row.attributes, {}),
    notes: row.notes,
    variants: parseJSON<CharacterVariant[]>(row.variants, []),
    order_index: row.order_index ?? 0,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function deleteCharacterTemplate(id: string): void {
  const all = readTemplateFile<Record<string, any>>('character_templates', {});
  if (!all[id]) return;
  delete all[id];
  writeTemplateFile('character_templates', all);
}

export function reorderCharacterTemplates(orderedIds: string[]): void {
  const all = readTemplateFile<Record<string, any>>('character_templates', {});
  orderedIds.forEach((id, i) => {
    if (all[id]) all[id] = { ...all[id], order_index: i, updated_at: nowISO() };
  });
  writeTemplateFile('character_templates', all);
}

// —— 聚合查询 —— //

export function getStoryWithAll(storyId: string): any {
  const bundle = readStoryFile(storyId);
  if (!bundle) return undefined;
  const story = bundle.story;
  // 正文从侧车 / 作品目录补齐（导出 / EPUB / 阅读需要完整内容）
  const sections = bundle.sections.map((row) => hydrateSectionRow(row, storyId));
  return {
    ...story,
    characters: bundle.characters.map((r) => ({
      ...r,
      attributes: parseJSON<Record<string, string | number>>(r.attributes, {}),
      variants: parseJSON<CharacterVariantRow[]>(r.variants, []),
    })),
    character_relations: bundle.character_relations,
    outlines: bundle.outlines,
    volumes: bundle.volumes,
    chapters: bundle.chapters.map((ch) => ({
      ...ch,
      sections: sections.filter((s) => s.chapter_id === ch.id),
    })),
    sections,
    dice_history: bundle.dice_history || [],
  };
}

export function getDataDirectory(): string {
  return getDataDir();
}

// —— 收藏夹 —— //

export function listFavorites(): FavoriteRow[] {
  const all = loadGlobalJSON<Record<string, FavoriteRow>>('favorites', {});
  return Object.values(all).sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
  );
}

export function createFavorite(data: { name: string }): FavoriteRow {
  if (!data.name || !data.name.trim()) {
    throw new Error('收藏夹名称不能为空');
  }
  const all = loadGlobalJSON<Record<string, FavoriteRow>>('favorites', {});
  const now = nowISO();
  const row: FavoriteRow = {
    id: uuid4(),
    name: data.name.trim(),
    created_at: now,
    updated_at: now,
  };
  all[row.id] = row;
  saveGlobalJSON('favorites', all);
  return row;
}

export function renameFavorite(id: string, name: string): FavoriteRow | null {
  if (!name || !name.trim()) {
    throw new Error('收藏夹名称不能为空');
  }
  const all = loadGlobalJSON<Record<string, FavoriteRow>>('favorites', {});
  if (!all[id]) return null;
  all[id] = { ...all[id], name: name.trim(), updated_at: nowISO() };
  saveGlobalJSON('favorites', all);
  return all[id];
}

export function getFavoriteStoryCount(favoriteId: string): number {
  const assocs = loadGlobalJSON<Record<string, StoryFavoriteRow>>('story_favorites', {});
  let count = 0;
  for (const _id in assocs) {
    if (assocs[_id].favorite_id === favoriteId) count++;
  }
  return count;
}

export function deleteFavoriteIfEmpty(id: string): { ok: boolean; error?: string } {
  const count = getFavoriteStoryCount(id);
  if (count > 0) {
    return {
      ok: false,
      error: `收藏夹内还有 ${count} 个作品，请先移出再删除`,
    };
  }
  const all = loadGlobalJSON<Record<string, FavoriteRow>>('favorites', {});
  if (!all[id]) return { ok: false, error: '收藏夹不存在' };
  delete all[id];
  saveGlobalJSON('favorites', all);
  return { ok: true };
}

export function addStoryToFavorite(storyId: string, favoriteId: string): boolean {
  const all = loadGlobalJSON<Record<string, StoryFavoriteRow>>('story_favorites', {});
  for (const _id in all) {
    if (all[_id].story_id === storyId && all[_id].favorite_id === favoriteId) {
      return false;
    }
  }
  const favs = loadGlobalJSON<Record<string, FavoriteRow>>('favorites', {});
  if (!favs[favoriteId]) return false;
  // 故事存在校验：检查落盘文件（单文件 or perStory 目录）
  if (
    !fs.existsSync(storyFilePath(storyId)) &&
    !readStoryManifest(getStoryDir(getDataDir(), storyId))
  ) {
    return false;
  }
  const row: StoryFavoriteRow = {
    story_id: storyId,
    favorite_id: favoriteId,
    added_at: nowISO(),
  };
  const newId = `${storyId}__${favoriteId}`;
  all[newId] = row;
  saveGlobalJSON('story_favorites', all);
  return true;
}

export function removeStoryFromFavorite(storyId: string, favoriteId: string): boolean {
  const all = loadGlobalJSON<Record<string, StoryFavoriteRow>>('story_favorites', {});
  let changed = false;
  for (const _id in all) {
    if (all[_id].story_id === storyId && all[_id].favorite_id === favoriteId) {
      delete all[_id];
      changed = true;
    }
  }
  if (changed) saveGlobalJSON('story_favorites', all);
  return changed;
}

export function getFavoritesForStory(storyId: string): FavoriteRow[] {
  const assocs = loadGlobalJSON<Record<string, StoryFavoriteRow>>('story_favorites', {});
  const favs = loadGlobalJSON<Record<string, FavoriteRow>>('favorites', {});
  const result: FavoriteRow[] = [];
  for (const _id in assocs) {
    if (assocs[_id].story_id === storyId && favs[assocs[_id].favorite_id]) {
      result.push(favs[assocs[_id].favorite_id]);
    }
  }
  return result;
}

export function getStoryIdsInFavorite(favoriteId: string): string[] {
  const assocs = loadGlobalJSON<Record<string, StoryFavoriteRow>>('story_favorites', {});
  const result: string[] = [];
  for (const _id in assocs) {
    if (assocs[_id].favorite_id === favoriteId) {
      result.push(assocs[_id].story_id);
    }
  }
  return result;
}

export function cleanupStoryFromFavorites(storyId: string): void {
  const all = loadGlobalJSON<Record<string, StoryFavoriteRow>>('story_favorites', {});
  let changed = false;
  for (const _id in all) {
    if (all[_id].story_id === storyId) {
      delete all[_id];
      changed = true;
    }
  }
  if (changed) saveGlobalJSON('story_favorites', all);
}

// —— 图片库 —— //
function sanitizeFolderName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 100);
}

type ImageLibraryFolderRow = {
  id: string;
  name: string;
  parentId: string | null;
  created_at: string;
  updated_at: string;
};

type ImageLibraryItemRow = {
  id: string;
  folderId: string | null;
  url: string;
  filename: string;
  source: 'local' | 'url';
  // 改动 v3：拖动换顺序字段，0-based 整数；缺失时按 created_at 排序
  order?: number;
  created_at: string;
};

type ImageLibraryData = {
  folders: Record<string, ImageLibraryFolderRow>;
  items: Record<string, ImageLibraryItemRow>;
};

/** 根据 folderId 递归构建磁盘目录路径（支持嵌套） */
export function buildFolderDiskPath(folderId: string, data?: ImageLibraryData): string | null {
  const d = data ?? loadImageLibrary();
  const folder = d.folders[folderId];
  if (!folder) return null;
  const parts: string[] = [];
  const visited = new Set<string>();  // v7: 循环引用检测，防止 parentId 链成环导致无限循环
  let cur: ImageLibraryFolderRow | null = folder;
  while (cur) {
    if (visited.has(cur.id)) break;  // 检测到循环，中断
    visited.add(cur.id);
    parts.unshift(sanitizeFolderName(cur.name));
    cur = cur.parentId ? d.folders[cur.parentId] : null;
  }
  return path.join(getImagesDir(), ...parts);
}

function loadImageLibrary(): ImageLibraryData {
  return loadGlobalJSON<ImageLibraryData>('image_library', { folders: {}, items: {} });
}

function saveImageLibrary(data: ImageLibraryData): void {
  saveGlobalJSON('image_library', data);
}

export function listImageLibraryFolders(parentId?: string | null): ImageLibraryFolderRow[] {
  const data = loadImageLibrary();
  let folders = Object.values(data.folders);
  if (parentId !== undefined) {
    folders = folders.filter((f) => f.parentId === parentId);
  }
  return folders.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
}

// v36: 列出所有文件夹(不过滤 parentId),用于子目录删除时的统计
export function listAllImageLibraryFolders(): ImageLibraryFolderRow[] {
  const data = loadImageLibrary();
  return Object.values(data.folders);
}

// v36: 列出所有图片项(不过滤 folderId),用于子目录删除时的统计
export function listAllImageLibraryItems(): ImageLibraryItemRow[] {
  const data = loadImageLibrary();
  return Object.values(data.items);
}

export function createImageLibraryFolder(folderData: { name: string; parentId: string | null }): ImageLibraryFolderRow {
  if (!folderData.name || !folderData.name.trim()) {
    throw new Error('文件夹名称不能为空');
  }
  const data = loadImageLibrary();
  const now = nowISO();
  const row: ImageLibraryFolderRow = {
    id: uuid4(),
    name: folderData.name.trim(),
    parentId: folderData.parentId,
    created_at: now,
    updated_at: now,
  };
  data.folders[row.id] = row;
  saveImageLibrary(data);
  // 同步创建磁盘子目录（修复：新建文件夹不在 data/images 下创建子目录的 bug）
  try {
    const diskPath = buildFolderDiskPath(row.id, data);
    if (diskPath && !fs.existsSync(diskPath)) {
      fs.mkdirSync(diskPath, { recursive: true });
    }
  } catch (e) {
    console.warn('[imageLibrary] 创建磁盘子目录失败:', e);
  }
  return row;
}

export function renameImageLibraryFolder(id: string, name: string): ImageLibraryFolderRow | null {
  const data = loadImageLibrary();
  if (!data.folders[id]) return null;

  // v35: 记录旧 URL 前缀（用于后续更新 item URL）
  const imagesDir = getImagesDir();
  const oldDiskPath = buildFolderDiskPath(id, data);
  let oldUrlPrefix: string | null = null;
  if (oldDiskPath) {
    const oldRel = path.relative(imagesDir, oldDiskPath).replace(/\\/g, '/');
    oldUrlPrefix = `local:///${oldRel}/`;
  }

  // 更新文件夹名
  data.folders[id].name = name.trim();
  data.folders[id].updated_at = nowISO();

  // v35: 计算新 URL 前缀
  const newDiskPath = buildFolderDiskPath(id, data);
  let newUrlPrefix: string | null = null;
  if (newDiskPath) {
    const newRel = path.relative(imagesDir, newDiskPath).replace(/\\/g, '/');
    newUrlPrefix = `local:///${newRel}/`;
  }

  // v35: 更新该文件夹及所有子文件夹下图片的 URL
  // 子文件夹下的图片 URL 也以 oldUrlPrefix 开头
  // （如 local:///oldName/child/image.png），会自动更新为 local:///newName/child/image.png
  if (oldUrlPrefix && newUrlPrefix && oldUrlPrefix !== newUrlPrefix) {
    for (const item of Object.values(data.items)) {
      if (!item.url || !item.url.startsWith(oldUrlPrefix)) continue;
      item.url = newUrlPrefix + item.url.slice(oldUrlPrefix.length);
    }
  }

  saveImageLibrary(data);

  // 同步 rename 磁盘目录
  try {
    if (oldDiskPath && newDiskPath && oldDiskPath !== newDiskPath && fs.existsSync(oldDiskPath)) {
      fs.renameSync(oldDiskPath, newDiskPath);
    }
  } catch (e) {
    console.warn('[imageLibrary] rename 磁盘目录失败:', e);
  }
  return data.folders[id];
}

export function deleteImageLibraryFolder(id: string): { ok: boolean; error?: string } {
  const data = loadImageLibrary();
  if (!data.folders[id]) return { ok: false, error: '文件夹不存在' };
  // 级联删除子文件夹和子项
  const toDeleteFolderIds = new Set<string>([id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const fid in data.folders) {
      if (data.folders[fid].parentId && toDeleteFolderIds.has(data.folders[fid].parentId!)) {
        if (!toDeleteFolderIds.has(fid)) {
          toDeleteFolderIds.add(fid);
          changed = true;
        }
      }
    }
  }
  for (const fid of toDeleteFolderIds) {
    delete data.folders[fid];
  }
  // 删除这些文件夹下的所有图片
  for (const itemId in data.items) {
    if (data.items[itemId].folderId && toDeleteFolderIds.has(data.items[itemId].folderId!)) {
      delete data.items[itemId];
    }
  }
  saveImageLibrary(data);
  // 同步删除磁盘目录
  try {
    const diskPath = buildFolderDiskPath(id, data);
    if (diskPath && fs.existsSync(diskPath)) {
      fs.rmSync(diskPath, { recursive: true, force: true });
    }
  } catch (e) {
    console.warn('[imageLibrary] 删除磁盘目录失败:', e);
  }
  return { ok: true };
}

export function listImageLibraryItems(folderId?: string | null): ImageLibraryItemRow[] {
  const data = loadImageLibrary();
  let items = Object.values(data.items);
  if (folderId !== undefined) {
    // v9 兼容老数据：folderId === null 时也匹配 folderId === undefined（历史遗留数据）
    if (folderId === null) {
      items = items.filter((it) => it.folderId === null || it.folderId === undefined);
    } else {
      items = items.filter((it) => it.folderId === folderId);
    }
  }
  // 改动 v3：优先按 order 升序排序，缺失 order 的项回退到 created_at 倒序
  return items.sort((a, b) => {
    const aHasOrder = typeof a.order === 'number';
    const bHasOrder = typeof b.order === 'number';
    if (aHasOrder && bHasOrder) {
      return a.order! - b.order!;
    }
    if (aHasOrder && !bHasOrder) return -1;
    if (!aHasOrder && bHasOrder) return 1;
    return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
  });
}

export function addImageLibraryItem(itemData: { folderId: string | null; url: string; filename: string; source: 'local' | 'url' }): ImageLibraryItemRow {
  const data = loadImageLibrary();
  // 改动 v3：自动设置 order = 当前 folder 内 item 总数（0-based 追加到末尾）
  const sameFolder = Object.values(data.items).filter((it) => it.folderId === itemData.folderId);
  const maxOrder = sameFolder.reduce((m, it) => (typeof it.order === 'number' ? Math.max(m, it.order) : m), -1);
  const row: ImageLibraryItemRow = {
    id: uuid4(),
    folderId: itemData.folderId,
    url: itemData.url,
    filename: itemData.filename,
    source: itemData.source,
    order: maxOrder + 1,
    created_at: nowISO(),
  };
  data.items[row.id] = row;
  saveImageLibrary(data);
  return row;
}

export function deleteImageLibraryItem(id: string): { ok: boolean; error?: string } {
  const data = loadImageLibrary();
  if (!data.items[id]) return { ok: false, error: '图片不存在' };
  delete data.items[id];
  saveImageLibrary(data);
  return { ok: true };
}

export function moveImageLibraryItem(id: string, folderId: string | null): ImageLibraryItemRow | null {
  const data = loadImageLibrary();
  const row = data.items[id];
  if (!row) return null;
  if (row.folderId === folderId) return row;  // 没变化
  // 改动 v3：跨文件夹移动时把 order 追加到目标 folder 末尾
  const sameFolder = Object.values(data.items).filter((it) => it.folderId === folderId && it.id !== id);
  const maxOrder = sameFolder.reduce((m, it) => (typeof it.order === 'number' ? Math.max(m, it.order) : m), -1);
  row.order = maxOrder + 1;
  // 改动 v3：磁盘文件也搬到目标 folder 子目录（仅 local:// 图片）
  if (row.url.startsWith('local://') && row.source === 'local') {
    try {
      // 用统一的 local:// 解析器：支持 local:/// / 子目录 / 中文目录
      // 旧实现直接 replace 得到以 / 开头的路径，被判非法后跳过磁盘搬移，
      // 导致 DB 改了 folderId 但文件没动，刷新时又被 reconcile 回滚（表现为拖拽无效）
      const parsed = validateLocalUrlForFileOp(row.url);
      if (!parsed.ok) {
        console.warn('[imageLibrary] 跳过非法本地 URL 的磁盘搬移:', row.url, parsed.error);
      } else {
        const oldUrlPath = parsed.relPath;
        const oldFullPath = path.join(getImagesDir(), oldUrlPath);
        const oldFolder = path.dirname(oldFullPath);
        // 目标子目录
        let newFolder: string | null = null;
        if (folderId) {
          newFolder = buildFolderDiskPath(folderId, data);
        } else {
          newFolder = getImagesDir();
        }
        if (newFolder && fs.existsSync(oldFullPath)) {
          if (!fs.existsSync(newFolder)) fs.mkdirSync(newFolder, { recursive: true });
          let newFullPath = path.join(newFolder, path.basename(oldFullPath));
          // v6 修复：目标已有同名文件 → 加 (1)(2) 后缀，避免跳过 rename 但 url 已改的 bug
          if (fs.existsSync(newFullPath) && newFullPath !== oldFullPath) {
            const ext = path.extname(oldFullPath);
            const stem = path.basename(oldFullPath, ext);
            let i = 1;
            while (fs.existsSync(path.join(newFolder, `${stem} (${i})${ext}`))) i++;
            newFullPath = path.join(newFolder, `${stem} (${i})${ext}`);
          }
          fs.renameSync(oldFullPath, newFullPath);
          // 修正 row.url 反映新位置
          const rel = path.relative(getImagesDir(), newFullPath).replace(/\\/g, '/');
          row.url = 'local:///' + rel;
        }
      }
    } catch (e) {
      // v6 修复：磁盘搬移失败时抛错，不让 DB 与磁盘状态不一致
      console.error('[imageLibrary] 搬移磁盘文件失败:', e);
      throw new Error('磁盘文件搬移失败：' + (e as Error).message);
    }
  }
  // v7 修复：URL 图片拖文件夹时维护 .urls.json（local:// 图片已由上面磁盘搬移处理）
  if (row.source === 'url' && row.url.startsWith('http')) {
    try {
      const imagesDir = getImagesDir();
      // 源文件夹路径（搬移前的 folderId）
      const oldFolderId = row.folderId;
      const oldDir = oldFolderId ? buildFolderDiskPath(oldFolderId, data) : imagesDir;
      // 目标文件夹路径
      const newDir = folderId ? buildFolderDiskPath(folderId, data) : imagesDir;
      // 从源 .urls.json 移除
      if (oldDir) removeUrlRecord(oldDir, row.url);
      // 追加到目标 .urls.json
      if (newDir) {
        appendUrlRecord({
          dir: newDir,
          record: { url: row.url, filename: row.filename, created_at: row.created_at || new Date().toISOString() },
        });
      }
    } catch (e) {
      console.error('[imageLibrary] 维护 .urls.json 失败:', e);
      // 不抛错：.urls.json 失败不应阻塞 DB 移动
    }
  }
  row.folderId = folderId;
  saveImageLibrary(data);
  return data.items[id];
}

/**
 * 改动 v13: 资源库 reconcile
 * 检测每个 item 的 folderId 与磁盘实际位置是否一致,不一致时以磁盘为准修正 folderId
 * - 文件实际在根目录但 DB folderId 是某个子目录 → folderId 设为 null
 * - 文件实际在子目录但 DB folderId 是 null → 保持 null (无法从 URL 反推 folderId,用户手动处理)
 * - folderId 指向已删除的文件夹 → folderId 设为 null
 * - URL 图片 (http://) 跳过
 *
 * 返回: 修正的 item 列表 (id, newFolderId, reason)
 */
export function reconcileImageLibrary(): Array<{ id: string; newFolderId: string | null; reason: string }> {
  const data = loadImageLibrary();
  const imagesDir = getImagesDir();
  const changes: Array<{ id: string; newFolderId: string | null; reason: string }> = [];
  for (const item of Object.values(data.items)) {
    // 跳过 URL 图片
    if (!item.url.startsWith('local://')) continue;
    // 解析 URL 对应的物理路径
    const urlPath = item.url.replace(/^local:\/\//, '');
    const actualPath = path.join(imagesDir, urlPath);
    const actualDir = path.normalize(path.dirname(actualPath));
    // 解析 folderId 对应的期望物理路径
    let expectedDir: string;
    if (item.folderId) {
      const nestedDir = buildFolderDiskPath(item.folderId, data);
      if (!nestedDir) {
        // folderId 无效 → 修正为 null
        changes.push({ id: item.id, newFolderId: null, reason: 'deleted-folder' });
        item.folderId = null;
        continue;
      }
      expectedDir = path.normalize(nestedDir);
    } else {
      expectedDir = path.normalize(imagesDir);
    }
    // 比较
    if (actualDir !== expectedDir) {
      // 不一致 → 以磁盘实际位置为准
      if (actualDir === path.normalize(imagesDir)) {
        // 文件实际在根 → folderId 设为 null
        changes.push({ id: item.id, newFolderId: null, reason: 'moved-from-folder-to-root' });
        item.folderId = null;
      } else {
        // 文件在某个子目录但 DB folderId 错 → 设为 null (保守)
        changes.push({ id: item.id, newFolderId: null, reason: 'folder-changed' });
        item.folderId = null;
      }
    }
  }
  if (changes.length > 0) {
    saveImageLibrary(data);
    console.log(`[imageLibrary] reconcile 修正了 ${changes.length} 个 item:`, changes);
  }
  return changes;
}

/**
 * 全量同步磁盘 data/images → DB（folders + items 一次性完成）。
 *
 * 三步（详见 src/utils/syncDiskToDb.ts）：
 * 1. 递归同步 folders：磁盘子目录 → DB folder 记录（同名同父级复用 folderId）
 * 2. 递归收集磁盘上所有图片文件
 * 3. 同步 items：磁盘有但 DB 没有 → 新增；DB 有但磁盘没有且 source='local' → 删除
 *
 * 调用时机：ImageLibraryPage.refresh() 在 reconcile 之后调用。
 * 失败处理：抛出异常由调用方决定（IPC 层会 catch 并返回 { ok: false }）。
 *
 * 持久化：仅在 foldersCreated/itemsAdded/itemsDeleted > 0 时写盘（foldersReused 不触发写盘）。
 */
export function syncDiskToDb(): SyncDiskToDbResult {
  const data = loadImageLibrary();
  const imagesDir = getImagesDir();
  const counters = syncDiskToDbPure(data, imagesDir);
  if (counters.foldersCreated > 0 || counters.itemsAdded > 0 || counters.itemsDeleted > 0) {
    saveImageLibrary(data);
    console.log(
      `[imageLibrary] syncDiskToDb: +${counters.foldersCreated} folders (reused ${counters.foldersReused}), +${counters.itemsAdded} items, -${counters.itemsDeleted} items`,
    );
  }
  return counters;
}

// v14：一次性数据迁移，修复 v13 引入的"根目录"子目录污染
// 详见 src/utils/migrateImageLibraryRootFolder.ts
// 启动时自动调用（initMainDatabase 末尾），幂等
export function migrateV13RootFolderBugData(): {
  changes: Array<{ id: string; oldUrl: string; newUrl: string; reason: string }>;
  deletedRootDir: boolean;
} {
  const data = loadImageLibrary();
  const imagesDir = getImagesDir();
  const items = Object.values(data.items).map((it) => ({
    id: it.id,
    url: it.url,
    folderId: it.folderId,
  }));
  const result = migrateV13RootFolderBug(items, imagesDir);
  if (result.changes.length > 0) {
    // 同步修改回 data.items
    for (const change of result.changes) {
      const row = data.items[change.id];
      if (row) row.url = change.newUrl;
    }
    saveImageLibrary(data);
    console.log(
      `[imageLibrary] v14 migrate 修复了 ${result.changes.length} 个 item:`,
      result.changes,
      result.deletedRootDir ? '(已删除空目录)' : '',
    );
  }
  return result;
}

/**
 * v21 迁移：把 DB 中旧 local://（两斜杠）URL 统一改为 local:///（三斜杠）。
 *
 * 背景：v19 把 scanImageDirectory 改为生成 local:/// 格式，
 * 但 DB 中已存的图片记录仍是旧 local:// 格式，
 * 导致 reconcileImageLibrary 和 dbUrls.has(f.url) 匹配失败。
 *
 * 规则：
 * - local://001/4.png → local:///001/4.png
 * - local://1.png → local:///1.png
 * - 已是 local:/// 格式 → 跳过
 * - 非 local:// 开头 → 跳过（http:// 等）
 *
 * 幂等：重复运行无副作用。
 */
export function migrateLocalUrlToPathBased(): void {
  const data = loadImageLibrary();
  let changed = false;
  for (const item of Object.values(data.items)) {
    if (!item.url.startsWith('local://')) continue;
    if (item.url.startsWith('local:///')) continue; // 已是新格式
    // local://xxx → local:///xxx
    const rest = item.url.replace(/^local:\/\//, '');
    item.url = `local:///${rest}`;
    changed = true;
  }
  if (changed) {
    saveImageLibrary(data);
    console.log('[imageLibrary] v21 迁移：local:// → local:///');
  }
}

// 改动 v3：资源库图片重命名 / 跨文件夹移动（DB 部分），同步 db 的 filename/url 等
export function updateImageLibraryItem(
  id: string,
  patch: { filename?: string; url?: string; folderId?: string | null; source?: 'local' | 'url' },
): ImageLibraryItemRow | null {
  const data = loadImageLibrary();
  const row = data.items[id];
  if (!row) return null;
  if (patch.filename !== undefined) row.filename = patch.filename;
  if (patch.url !== undefined) row.url = patch.url;
  if (patch.source !== undefined) row.source = patch.source;
  if (patch.folderId !== undefined) {
    // 跨文件夹移动时把 order 追加到目标 folder 末尾
    if (patch.folderId !== row.folderId) {
      const sameFolder = Object.values(data.items).filter(
        (it) => it.folderId === patch.folderId && it.id !== id,
      );
      const maxOrder = sameFolder.reduce(
        (m, it) => (typeof it.order === 'number' ? Math.max(m, it.order) : m),
        -1,
      );
      row.order = maxOrder + 1;
    }
    row.folderId = patch.folderId;
  }
  saveImageLibrary(data);
  return row;
}

// 改动 v3：拖动换顺序 — 按 ids 顺序重置 order（0, 1, 2, ...），仅对 folderId 相同的项生效
export function reorderImageLibraryItems(
  ids: string[],
  folderId: string | null,
): { ok: boolean; error?: string } {
  const data = loadImageLibrary();
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const row = data.items[id];
    if (row && row.folderId === folderId) {
      row.order = i;
    }
  }
  saveImageLibrary(data);
  return { ok: true };
}

// —— 素材网站推荐（material_sites）—— //
type MaterialSiteRow = {
  id: string;
  name: string;
  url: string;
  category: string; // MaterialCategory
  description?: string;
  created_at: string;
  updated_at: string;
};

function loadMaterialSites(): Record<string, MaterialSiteRow> {
  return loadGlobalJSON<Record<string, MaterialSiteRow>>('material_sites', {});
}

function saveMaterialSites(data: Record<string, MaterialSiteRow>): void {
  saveGlobalJSON('material_sites', data);
}

export function listMaterialSites(): MaterialSiteRow[] {
  const data = loadMaterialSites();
  return Object.values(data).sort((a, b) =>
    a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0,
  );
}

export function createMaterialSite(input: {
  name: string;
  url: string;
  category: string;
  description?: string;
}): MaterialSiteRow {
  const data = loadMaterialSites();
  const now = new Date().toISOString();
  const id = `mat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const row: MaterialSiteRow = {
    id,
    name: input.name,
    url: input.url,
    category: input.category,
    description: input.description || '',
    created_at: now,
    updated_at: now,
  };
  data[id] = row;
  saveMaterialSites(data);
  return row;
}

export function updateMaterialSite(
  id: string,
  patch: Partial<Omit<MaterialSiteRow, 'id' | 'created_at'>>,
): MaterialSiteRow | null {
  const data = loadMaterialSites();
  const row = data[id];
  if (!row) return null;
  if (patch.name !== undefined) row.name = patch.name;
  if (patch.url !== undefined) row.url = patch.url;
  if (patch.category !== undefined) row.category = patch.category;
  if (patch.description !== undefined) row.description = patch.description;
  row.updated_at = new Date().toISOString();
  saveMaterialSites(data);
  return row;
}

export function deleteMaterialSite(id: string): boolean {
  const data = loadMaterialSites();
  if (!data[id]) return false;
  delete data[id];
  saveMaterialSites(data);
  return true;
}

/**
 * 首次启动时预填常用素材网站（仅当 material_sites.json 不存在时执行）
 */
function seedMaterialSitesIfEmpty(): void {
  const p = dataFilePath('material_sites');
  if (fs.existsSync(p)) return;
  const presets: Array<{ name: string; url: string; category: string; description: string }> = [
    { name: 'Iconfont', url: 'https://www.iconfont.cn', category: '图标', description: '阿里巴巴矢量图标库' },
    { name: 'NGA 安科版块', url: 'https://bbs.nga.cn/thread.php?fid=784', category: '教程', description: 'NGA 安科创作交流版块' },
    { name: '骨碌碌', url: 'https://www.gululu.world/', category: '工具', description: '在线随机数/骰子生成工具' },
    { name: 'BanG Dream!差分', url: 'https://live2d.haneoka.org/', category: '图片', description: 'BanG Dream!全员Live2D差分制作工具' },
  ];
  const data: Record<string, MaterialSiteRow> = {};
  const now = new Date().toISOString();
  for (const item of presets) {
    const id = `mat-seed-${Math.random().toString(36).slice(2, 10)}`;
    data[id] = { id, ...item, created_at: now, updated_at: now };
  }
  saveMaterialSites(data);
}
