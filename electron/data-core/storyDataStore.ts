// 作品数据核心存储（per-story / bundle 双布局读取写入、自愈、索引、统计缓存）
// 从 db-main.ts 抽离：供 db-main 组合层、各仓储模块和迁移模块共同复用。
import * as fs from 'fs';
import * as path from 'path';
import { getStoriesDir, getTrashDir } from '../paths';
import {
  readStoryDirectoryAt,
  writeStoryDirectoryAt,
  type DirectoryPayload,
} from './storyStore';
import {
  readStoryManifest,
  writeStoryManifest,
  readSectionFromManifest,
  readEntityFromManifest,
  type StoryEntityName,
  type StoryManifest,
} from './manifest';
import { writeJsonAtomic } from './atomicJson';
import {
  getStoryDir,
  getLegacyBundlePath,
  getLegacyBundleBakPath,
} from './storyPaths';
import { resolveStorageLayout } from './storageLayout';
import {
  markStoryDirty,
  clearStoryDirty,
  storyNeedsHeal,
  healStoryDirectoryAt,
} from './storyHeal';
import {
  nowISO,
  loadJSONWithRecovery,
  saveJSONWithBackup,
  loadGlobalJSON,
  saveGlobalJSON,
  readSectionContentFile,
  writeSectionContentFile,
  getDataDir,
  storyFilePath,
  storyBakPath,
  sectionContentFilePath,
  type SectionContentFile,
} from './fileStore';

export type { SectionContentFile };

// —— per-story 写入锁(mutex)—— //
// 同一 storyId 的所有写操作排队执行,避免并发 read-modify-write race
// 原理:每个 storyId 维护一个 Promise 链,新的写操作通过 withStoryWriteLock 排到链尾
// 注意:此锁为非重入锁,锁内不要再次调用同 storyId 的锁函数(会死锁)
//       内部辅助函数(如 _recomputeStoryStatsUnlocked)不获取锁,供已持锁的函数调用
export const storyWriteLocks = new Map<string, Promise<void>>();

export function withStoryWriteLock<T>(storyId: string, fn: () => T): Promise<T> {
  const prev = storyWriteLocks.get(storyId) || Promise.resolve();
  // 无论前一个 Promise 成功或失败,都执行当前 fn
  const next = prev.then(() => fn(), () => fn());
  // 把锁标记为完成(无论 fn 成功或失败),释放给下一个等待者
  storyWriteLocks.set(storyId, next.then(() => undefined, () => undefined));
  return next as Promise<T>;
}

export function countWordsInHtml(html: string | null | undefined): number {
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

export type StoryRow = {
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

export type VolumeRow = {
  id: string;
  story_id: string;
  title: string;
  order_index: number;
  word_count?: number;
  created_at: string;
  updated_at: string;
};

export type ChapterRow = {
  id: string;
  story_id: string;
  volume_id: string | null;
  title: string;
  order_index: number;
  word_count?: number;
  created_at: string;
  updated_at: string;
};

export type SectionRow = {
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

export type CharacterVariantRow = {
  id: string;
  name: string;
  url: string;
  category?: string;
  order_index: number;
};

export type CharacterRow = {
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

export type RelationRow = {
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

export type OutlineRow = {
  id: string;
  story_id: string;
  content: string;
  order_index: number;
  created_at: string;
  updated_at: string;
};

export type StoryStatsRow = {
  story_id: string;
  word_count: number;
  section_count: number;
  chapter_count: number;
  updated_at: string;
};

export type DiceHistoryRecord = {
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
export interface StoryBundle {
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

export function emptyBundle(story: StoryRow): StoryBundle {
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
export function resolveSectionContentForPersist(section: {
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

export function bundleToDirectoryPayload(bundle: StoryBundle): DirectoryPayload {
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

export function directoryToBundle(dir: DirectoryPayload): StoryBundle {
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

// —— 节正文侧车（content sidecar） —— //
//
// 设计目标：自动保存只写「单节正文文件 + 元数据 bundle」，不再重写整份作品。
// 兼容策略：
//   - 旧数据里 section.content / section.bbcode 仍内联在 bundle 中，读取时照常可用
//     （hydrateSectionRow 优先使用内联内容）。
//   - 首次启动会把内联正文拆分到侧车（幂等，失败不置空，保证不丢数据）。
//   - 写入顺序永远是「先侧车、后 bundle」，侧车写失败则整次写入失败，bundle 不变。

/**
 * 读取节正文（侧车优先；旧数据回退到 bundle 内联内容）。
 * row 传 null 时只查侧车。
 */
export function hydrateSectionRow(row: SectionRow, storyId?: string): SectionRow {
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
export function persistSectionContentSidecar(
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
export function splitInlineSectionContent(bundle: StoryBundle): boolean {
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

export const healInProgress = new Set<string>();

/** 自愈后校准章节/卷/作品字数统计（只用元数据，不读其它节正文） */
export function reconcilePerStoryMetadataAfterHeal(
  storyId: string,
  dir: string,
  changedSectionIds: string[] = [],
): void {
  const manifest = readStoryManifest(dir);
  if (!manifest) return;
  const story = readEntityFromManifest<StoryRow & { stats?: StoryBundle['stats'] }>(
    dir,
    manifest,
    'story',
  );
  const chaptersPayload = readEntityFromManifest<{
    list: ChapterRow[];
    sections: SectionRow[];
  }>(dir, manifest, 'chapters');
  const volumes = readEntityFromManifest<VolumeRow[]>(dir, manifest, 'volumes');
  if (!story || !chaptersPayload || !volumes) return;

  const now = nowISO();
  let chaptersChanged = false;
  let volumesChanged = false;
  // 节文件代际前进后，把最新章节字数同步回章节元数据
  for (const sectionId of changedSectionIds) {
    const row = chaptersPayload.sections.find((s) => s.id === sectionId);
    if (!row) continue;
    const sec = readSectionFromManifest<{ word_count?: number; updated_at?: string }>(
      dir,
      manifest,
      sectionId,
    );
    if (!sec) continue;
    const wc = sec.word_count || 0;
    if ((row.word_count || 0) !== wc) {
      row.word_count = wc;
      chaptersChanged = true;
    }
    if (sec.updated_at && row.updated_at !== sec.updated_at) {
      row.updated_at = sec.updated_at;
      chaptersChanged = true;
    }
  }
  for (const ch of chaptersPayload.list) {
    const wc = chaptersPayload.sections
      .filter((s) => s.chapter_id === ch.id)
      .reduce((sum, s) => sum + (s.word_count || 0), 0);
    if ((ch.word_count || 0) !== wc) {
      ch.word_count = wc;
      chaptersChanged = true;
    }
  }
  for (const volume of volumes) {
    const chapterIds = new Set(
      chaptersPayload.list.filter((c) => c.volume_id === volume.id).map((c) => c.id),
    );
    const wc = chaptersPayload.sections
      .filter((s) => s.chapter_id && chapterIds.has(s.chapter_id))
      .reduce((sum, s) => sum + (s.word_count || 0), 0);
    if ((volume.word_count || 0) !== wc) {
      volume.word_count = wc;
      volumesChanged = true;
    }
  }
  const nextStats = {
    word_count: chaptersPayload.sections.reduce((sum, s) => sum + (s.word_count || 0), 0),
    section_count: chaptersPayload.sections.length,
    chapter_count: chaptersPayload.list.length,
  };
  const prevStats = story.stats;
  const statsChanged =
    !prevStats ||
    prevStats.word_count !== nextStats.word_count ||
    prevStats.section_count !== nextStats.section_count ||
    prevStats.chapter_count !== nextStats.chapter_count;

  if (!chaptersChanged && !volumesChanged && !statsChanged) return;
  markStoryDirty(dir, 'heal-reconcile');
  if (statsChanged) {
    writePerStoryEntity(dir, manifest, 'story', {
      ...story,
      stats: nextStats,
      updated_at: now,
    });
  }
  if (chaptersChanged) writePerStoryEntity(dir, manifest, 'chapters', chaptersPayload);
  if (volumesChanged) writePerStoryEntity(dir, manifest, 'volumes', volumes);
  manifest.generation = (manifest.generation ?? 0) + 1;
  manifest.updatedAt = now;
  writeStoryManifest(dir, manifest);
  writeStoryStats(storyId, nextStats);
  clearStoryDirty(dir);
}

/** 重启/读取时自愈 per-story 目录：保留合法高代际并校准 stats */
export function healPerStoryStory(storyId: string, dir = getStoryDir(getDataDir(), storyId)): void {
  if (healInProgress.has(storyId)) return;
  if (!fs.existsSync(dir)) return;
  healInProgress.add(storyId);
  try {
    const result = healStoryDirectoryAt(dir);
    if (!result.manifest) {
      clearStoryDirty(dir);
      return;
    }
    if (result.rebuilt || result.adoptedEntities.length > 0 || result.changedSections.length > 0) {
      reconcilePerStoryMetadataAfterHeal(storyId, dir, result.changedSections);
    }
    clearStoryDirty(dir);
  } catch (e) {
    console.warn(`[db-main] 作品自愈失败（保留标记下次重试）: ${storyId}`, e);
  } finally {
    healInProgress.delete(storyId);
  }
}

export function ensurePerStoryHealed(storyId: string, dir = getStoryDir(getDataDir(), storyId)): void {
  if (!fs.existsSync(dir)) return;
  if (!storyNeedsHeal(dir)) return;
  healPerStoryStory(storyId, dir);
}

export function healDirtyStoriesOnStartup(): void {
  if (resolveStorageLayout(getDataDir()) !== 'perStory') return;
  const storiesDir = getStoriesDir();
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(storiesDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === '__trash' || entry.name.startsWith('.')) continue;
    const dir = path.join(storiesDir, entry.name);
    if (!storyNeedsHeal(dir)) continue;
    try {
      healPerStoryStory(entry.name, dir);
    } catch (e) {
      console.warn(`[db-main] 启动自愈作品失败: ${entry.name}`, e);
    }
  }
}

export function readPerStoryDirectory(storyId: string): { dir: string; payload: DirectoryPayload | null } {
  const dir = getStoryDir(getDataDir(), storyId);
  ensurePerStoryHealed(storyId, dir);
  let payload = readStoryDirectoryAt(dir);
  if (!payload && fs.existsSync(dir) && !healInProgress.has(storyId)) {
    healPerStoryStory(storyId, dir);
    payload = readStoryDirectoryAt(dir);
  }
  return { dir, payload };
}

/** 读取作品元数据（不含节正文）。用于实体索引/统计等只需要 id/字数缓存的场景 */
export function readStoryMetadata(storyId: string): StoryBundle | null {
  if (resolveStorageLayout(getDataDir()) === 'perStory') {
    const { payload } = readPerStoryDirectory(storyId);
    return payload ? directoryToBundle(payload) : null;
  }
  return readStoryFile(storyId);
}

/** 只读取 story 元数据实体（列表/详情用，不读其它实体和节正文） */
export function readStoryPrimaryMetadata(storyId: string): StoryRow | null {
  if (resolveStorageLayout(getDataDir()) === 'perStory') {
    const dir = getStoryDir(getDataDir(), storyId);
    ensurePerStoryHealed(storyId, dir);
    let manifest = readStoryManifest(dir);
    let story = manifest
      ? readEntityFromManifest<StoryRow & { stats?: StoryBundle['stats'] }>(dir, manifest, 'story')
      : null;
    if (!story && fs.existsSync(dir) && !healInProgress.has(storyId)) {
      healPerStoryStory(storyId, dir);
      manifest = readStoryManifest(dir);
      story = manifest
        ? readEntityFromManifest<StoryRow & { stats?: StoryBundle['stats'] }>(dir, manifest, 'story')
        : null;
    }
    return story ? (story as unknown as StoryRow) : null;
  }
  const bundle = loadJSONWithRecovery<StoryBundle | null>(
    getLegacyBundlePath(getDataDir(), storyId),
    getLegacyBundleBakPath(getDataDir(), storyId),
    null,
  );
  return bundle?.story ?? null;
}

/** 读取 per-story 文件（含节正文） */
export function readStoryFile(storyId: string): StoryBundle | null {
  if (resolveStorageLayout(getDataDir()) === 'perStory') {
    const { dir, payload } = readPerStoryDirectory(storyId);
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
    return null;
  }
  return loadJSONWithRecovery<StoryBundle | null>(
    getLegacyBundlePath(getDataDir(), storyId),
    getLegacyBundleBakPath(getDataDir(), storyId),
    null,
  );
}

/** 写入 per-story 文件（带 .bak 备份） */
export function writeStoryFile(storyId: string, bundle: StoryBundle): void {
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
export function removeStoryStorageFiles(storyId: string): void {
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
export type IndexedEntityType =
  | 'characters'
  | 'character_relations'
  | 'outlines'
  | 'volumes'
  | 'chapters'
  | 'sections';

let entityStoryIndex: Map<string, string> | null = null;
export const storyIndexKeys = new Map<string, Set<string>>();

export function indexKey(type: string, id: string): string {
  return `${type}:${id}`;
}

export function refreshStoryIndex(storyId: string, bundle: StoryBundle): void {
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

export function buildEntityIndex(): void {
  entityStoryIndex = new Map();
  storyIndexKeys.clear();
  for (const sid of listStoryIds()) {
    const bundle = readStoryMetadata(sid);
    if (bundle) refreshStoryIndex(sid, bundle);
  }
}

export function forgetStoryIndex(storyId: string): void {
  if (!entityStoryIndex) return;
  const keys = storyIndexKeys.get(storyId);
  if (keys) {
    for (const key of keys) entityStoryIndex.delete(key);
    storyIndexKeys.delete(storyId);
  }
}

/** 列出 stories/ 目录下所有 storyId（兼容单文件与 perStory 目录；排除 __trash） */
export function listStoryIds(): string[] {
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
export function listTrashedStoryIds(): string[] {
  const dir = getTrashDir();
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    return entries
      .filter((entry) => {
        if (entry.name.startsWith('.')) return false;
        if (entry.isDirectory()) return true;
        return entry.name.endsWith('.json') && !entry.name.endsWith('.json.bak');
      })
      .map((entry) =>
        entry.isDirectory() ? entry.name : entry.name.replace(/\.json$/, ''),
      );
  } catch {
    return [];
  }
}

// —— 初始化 —— //


// —— Story Stats 缓存 —— //

export function readStoryStatsAll(): Record<string, StoryStatsRow> {
  return loadGlobalJSON<Record<string, StoryStatsRow>>('story_stats', {});
}

export function writeStoryStatsAll(all: Record<string, StoryStatsRow>): void {
  saveGlobalJSON('story_stats', all);
}

export function readStoryStats(storyId: string): StoryStatsRow | null {
  return readStoryStatsAll()[storyId] || null;
}

export function writeStoryStats(
  storyId: string,
  row: Omit<StoryStatsRow, 'story_id' | 'updated_at'>,
): void {
  const all = readStoryStatsAll();
  all[storyId] = { ...row, story_id: storyId, updated_at: nowISO() };
  writeStoryStatsAll(all);
}

export function deleteStoryStats(storyId: string): void {
  const all = readStoryStatsAll();
  if (all[storyId]) {
    delete all[storyId];
    writeStoryStatsAll(all);
  }
}

export function computeStoryStats(bundle: StoryBundle): StoryBundle['stats'] {
  return {
    word_count: bundle.sections.reduce((sum, s) => sum + (s.word_count || 0), 0),
    section_count: bundle.sections.length,
    chapter_count: bundle.chapters.length,
  };
}

/** 内部版本:不获取写锁(供已持锁的函数调用) */
export function _recomputeStoryStatsUnlocked(storyId: string): void {
  const bundle = readStoryMetadata(storyId);
  if (!bundle) return;
  const newStats = computeStoryStats(bundle);
  // 只用元数据重算 stats，不读取任何节正文
  bundle.stats = newStats;
  writeStoryMetadata(storyId, bundle);
  // 更新全局缓存
  writeStoryStats(storyId, newStats);
}

/** 公共版本:获取写锁(供外部调用) */
export function recomputeStoryStats(storyId: string): Promise<void> {
  return withStoryWriteLock(storyId, () => _recomputeStoryStatsUnlocked(storyId));
}

/** 重新计算指定章节的字数（所有节的 word_count 之和），并更新 bundle.chapters */
export function recomputeChapterWordCount(bundle: StoryBundle, chapterId: string): number {
  const wc = bundle.sections
    .filter((s) => s.chapter_id === chapterId)
    .reduce((sum, s) => sum + (s.word_count || 0), 0);
  const idx = bundle.chapters.findIndex((c) => c.id === chapterId);
  if (idx >= 0) bundle.chapters[idx].word_count = wc;
  return wc;
}

/** 重新计算指定卷的字数（卷下所有章的节字数之和），并更新 bundle.volumes */
export function recomputeVolumeWordCount(bundle: StoryBundle, volumeId: string): number {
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
export function recomputeChapterAndVolumeWordCount(bundle: StoryBundle, chapterId: string): void {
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
export function _recomputeStoryWordCountsUnlocked(storyId: string): void {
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


export const PER_STORY_ENTITY_FILES: Record<StoryEntityName, string> = {
  story: 'story.json',
  volumes: 'volumes.json',
  chapters: 'chapters.json',
  world: 'world.json',
  characters: 'characters.json',
  dice: 'dice.json',
};

export function writePerStoryEntity<T>(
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

export interface StorySectionContentWrite {
  id: string;
  content: string | null;
  bbcode: string | null;
  word_count: number;
  updated_at?: string;
}

export interface WriteStoryMetadataOptions {
  sectionContents?: StorySectionContentWrite[];
}

export function sameJsonValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * 写入作品元数据（不含节正文读写）：
 * - perStory 布局：按实体 diff，只重写发生变化的实体文件与 manifest；
 *   不触碰未修改的 sections/*.json 正文，复杂度与作品总节数无关。
 * - bundle 布局：回退到旧的整份写入；传入的 sectionContents 写入全局侧车。
 */
export function writeStoryMetadata(
  storyId: string,
  bundle: StoryBundle,
  options: WriteStoryMetadataOptions = {},
): void {
  if (resolveStorageLayout(getDataDir()) !== 'perStory') {
    const pending = options.sectionContents ?? [];
    if (pending.length > 0) {
      const map = new Map(pending.map((item) => [item.id, item]));
      for (const item of pending) writeSectionContentFile(item);
      bundle.sections = bundle.sections.map((row) =>
        map.has(row.id) ? { ...row, content: null, bbcode: null } : row,
      );
    }
    writeStoryFile(storyId, bundle);
    return;
  }

  writeStoryMetadataAt(storyId, getStoryDir(getDataDir(), storyId), bundle, options);
}

export function writeStoryMetadataAt(
  storyId: string,
  dir: string,
  bundle: StoryBundle,
  options: WriteStoryMetadataOptions = {},
): void {
  ensurePerStoryHealed(storyId, dir);
  let manifest = readStoryManifest(dir);
  if (!manifest) throw new Error(`[db-main] 作品目录缺少 manifest: ${storyId}`);

  let currentStory = readEntityFromManifest<Record<string, unknown>>(dir, manifest, 'story');
  let currentVolumes = readEntityFromManifest<VolumeRow[]>(dir, manifest, 'volumes');
  let currentChapters = readEntityFromManifest<{
    list: ChapterRow[];
    sections: SectionRow[];
  }>(dir, manifest, 'chapters');
  let currentWorld = readEntityFromManifest<Record<string, unknown>>(dir, manifest, 'world');
  let currentCharacters = readEntityFromManifest<CharacterRow[]>(dir, manifest, 'characters');
  let currentDice = readEntityFromManifest<Record<string, unknown>>(dir, manifest, 'dice');
  if (!currentStory || !currentVolumes || !currentChapters || !currentWorld || !currentCharacters || !currentDice) {
    // 可能是未带标记的代际不一致：触发一次自愈后重读，避免用旧代际覆盖新文件
    healPerStoryStory(storyId, dir);
    const healedManifest = readStoryManifest(dir);
    if (healedManifest) {
      manifest = healedManifest;
      currentStory = readEntityFromManifest<Record<string, unknown>>(dir, manifest, 'story');
      currentVolumes = readEntityFromManifest<VolumeRow[]>(dir, manifest, 'volumes');
      currentChapters = readEntityFromManifest<{ list: ChapterRow[]; sections: SectionRow[] }>(dir, manifest, 'chapters');
      currentWorld = readEntityFromManifest<Record<string, unknown>>(dir, manifest, 'world');
      currentCharacters = readEntityFromManifest<CharacterRow[]>(dir, manifest, 'characters');
      currentDice = readEntityFromManifest<Record<string, unknown>>(dir, manifest, 'dice');
    }
  }
  if (!currentStory) throw new Error(`[db-main] 作品元数据不可读: ${storyId}`);

  const desiredStory = { ...bundle.story, stats: bundle.stats };
  const desiredVolumes = bundle.volumes;
  const desiredSectionsMeta = bundle.sections.map(({ content: _c, bbcode: _b, ...meta }) => meta);
  const desiredChapters = { list: bundle.chapters, sections: desiredSectionsMeta };
  const desiredWorld = {
    character_relations: bundle.character_relations,
    outlines: bundle.outlines,
  };
  const desiredCharacters = bundle.characters;
  const desiredDice = { dice_history: bundle.dice_history || [] };

  const entityChanges: Array<[StoryEntityName, unknown]> = [];
  if (!sameJsonValue(currentStory, desiredStory)) entityChanges.push(['story', desiredStory]);
  if (!sameJsonValue(currentVolumes, desiredVolumes)) entityChanges.push(['volumes', desiredVolumes]);
  if (!sameJsonValue(currentChapters, desiredChapters)) entityChanges.push(['chapters', desiredChapters]);
  if (!sameJsonValue(currentWorld, desiredWorld)) entityChanges.push(['world', desiredWorld]);
  if (!sameJsonValue(currentCharacters, desiredCharacters)) {
    entityChanges.push(['characters', desiredCharacters]);
  }
  if (!sameJsonValue(currentDice, desiredDice)) entityChanges.push(['dice', desiredDice]);

  const desiredSectionIds = new Set(desiredSectionsMeta.map((s) => s.id));
  const removedSectionIds = Object.keys(manifest.sections).filter(
    (id) => !desiredSectionIds.has(id),
  );
  const pendingContents = options.sectionContents ?? [];
  const pendingIds = new Set(pendingContents.map((s) => s.id));
  const missingSectionIds = desiredSectionsMeta
    .map((s) => s.id)
    .filter((id) => !manifest.sections[id] && !pendingIds.has(id));

  if (
    entityChanges.length === 0 &&
    pendingContents.length === 0 &&
    removedSectionIds.length === 0 &&
    missingSectionIds.length === 0
  ) {
    refreshStoryIndex(storyId, bundle);
    return;
  }

  const now = nowISO();
  markStoryDirty(dir, 'metadata-write');
  try {
    for (const [name, data] of entityChanges) {
      writePerStoryEntity(dir, manifest, name, data);
    }
    const sectionDir = path.join(dir, 'sections');
    fs.mkdirSync(sectionDir, { recursive: true });
    const writeSectionEntry = (item: StorySectionContentWrite) => {
      const prev = manifest.sections[item.id];
      const generation = (prev?.generation ?? 0) + 1;
      const relative = `sections/${item.id}.json`;
      writeJsonAtomic(
        path.join(dir, relative),
        {
          id: item.id,
          content: item.content ?? null,
          bbcode: item.bbcode ?? null,
          word_count: item.word_count || 0,
          updated_at: item.updated_at || now,
        },
        generation,
      );
      manifest.sections[item.id] = { path: relative, generation };
    };
    for (const item of pendingContents) writeSectionEntry(item);
    for (const id of missingSectionIds) {
      const meta = desiredSectionsMeta.find((s) => s.id === id);
      writeSectionEntry({
        id,
        content: null,
        bbcode: null,
        word_count: meta?.word_count || 0,
        updated_at: (meta as SectionRow | undefined)?.updated_at || now,
      });
    }
    for (const id of removedSectionIds) delete manifest.sections[id];
    manifest.generation = (manifest.generation ?? 0) + 1;
    manifest.updatedAt = now;
    writeStoryManifest(dir, manifest);
  } catch (e) {
    throw e;
  }

  for (const id of removedSectionIds) {
    for (const file of [
      path.join(dir, 'sections', `${id}.json`),
      path.join(dir, 'sections', `${id}.json.bak`),
    ]) {
      try {
        if (fs.existsSync(file)) fs.unlinkSync(file);
      } catch (e) {
        console.warn(`[db-main] 清理已删除节文件失败: ${file}`, e);
      }
    }
  }

  clearStoryDirty(dir);
  refreshStoryIndex(storyId, bundle);
}

// —— 辅助：根据实体 id 反查 storyId —— //

// —— 作品级骰子历史（存储于作品目录 dice.json）—— //

export function getStoryDiceHistory(storyId: string): unknown[] {
  const layout = resolveStorageLayout(getDataDir());
  if (layout === 'perStory') {
    const dir = getStoryDir(getDataDir(), storyId);
    if (!fs.existsSync(dir)) return [];
    try {
      const manifest = readStoryManifest(dir);
      if (!manifest) return [];
      const dice = readEntityFromManifest<{ dice_history?: unknown[] }>(dir, manifest, 'dice');
      return Array.isArray(dice?.dice_history) ? dice!.dice_history : [];
    } catch {
      return [];
    }
  }
  const bundle = readStoryFile(storyId);
  return Array.isArray(bundle?.dice_history) ? bundle!.dice_history : [];
}

/** 只读取作品骰子记录条数（列表统计用，不加载其余实体） */
export function getStoryDiceHistoryCount(storyId: string): number {
  return getStoryDiceHistory(storyId).length;
}

/** 写入某个作品的骰子历史：perStory 布局只写 dice.json + manifest，不触碰正文 */
export function setStoryDiceHistory(storyId: string, records: unknown[]): Promise<boolean> {
  const safeRecords = Array.isArray(records) ? records : [];
  return withStoryWriteLock(storyId, () => {
    try {
      const layout = resolveStorageLayout(getDataDir());
      if (layout === 'perStory') {
        const dir = getStoryDir(getDataDir(), storyId);
        if (!fs.existsSync(dir)) return false;
        ensurePerStoryHealed(storyId, dir);
        const manifest = readStoryManifest(dir);
        if (!manifest) return false;
        const current = readEntityFromManifest<Record<string, unknown>>(dir, manifest, 'dice');
        const base = current && typeof current === 'object' ? current : {};
        const desired = { ...base, dice_history: safeRecords };
        if (sameJsonValue(current, desired)) return true;
        markStoryDirty(dir, 'dice-history-write');
        writePerStoryEntity(dir, manifest, 'dice', desired);
        manifest.generation = (manifest.generation ?? 0) + 1;
        manifest.updatedAt = new Date().toISOString();
        writeStoryManifest(dir, manifest);
        clearStoryDirty(dir);
        return true;
      }
      const bundle = readStoryFile(storyId);
      if (!bundle) return false;
      bundle.dice_history = safeRecords as StoryBundle['dice_history'];
      writeStoryFile(storyId, bundle);
      return true;
    } catch (e) {
      console.error('[db-main] setStoryDiceHistory failed:', e);
      return false;
    }
  });
}

export function findStoryIdByEntityId(entityId: string, entityType: IndexedEntityType): string | null {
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

export function findStoryIdByChapterId(chapterId: string): string | null {
  return findStoryIdByEntityId(chapterId, 'chapters');
}