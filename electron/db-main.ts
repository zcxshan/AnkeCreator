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
import {
  markStoryDirty,
  clearStoryDirty,
  storyNeedsHeal,
  healStoryDirectoryAt,
} from './data-core/storyHeal';
import { repairEmptySectionContent } from './data-core/sectionRepair';
import { validateLocalUrlForFileOp } from '../src/utils/parseLocalUrl';
import { seedMaterialSitesIfEmpty } from './data-core/materialSiteStore';
import { cleanupStoryFromFavorites } from './data-core/favoriteStore';
import {
  migrateV13RootFolderBugData,
  migrateLocalUrlToPathBased,
} from './data-core/imageLibraryStore';
export * from './data-core/characterTemplateStore';
export * from './data-core/favoriteStore';
export * from './data-core/imageLibraryStore';
export * from './data-core/materialSiteStore';
export * from './data-core/storyDataStore';
import {
  withStoryWriteLock,
  countWordsInHtml,
  emptyBundle,
  directoryToBundle,
  hydrateSectionRow,
  persistSectionContentSidecar,
  splitInlineSectionContent,
  ensurePerStoryHealed,
  healDirtyStoriesOnStartup,
  readStoryMetadata,
  readStoryPrimaryMetadata,
  readStoryFile,
  writeStoryFile,
  removeStoryStorageFiles,
  forgetStoryIndex,
  listStoryIds,
  listTrashedStoryIds,
  readStoryStatsAll,
  writeStoryStats,
  deleteStoryStats,
  computeStoryStats,
  recomputeStoryStats,
  recomputeVolumeWordCount,
  recomputeChapterAndVolumeWordCount,
  writePerStoryEntity,
  writeStoryMetadata,
  writeStoryMetadataAt,
  findStoryIdByEntityId,
  findStoryIdByChapterId,
  type StoryRow,
  type VolumeRow,
  type ChapterRow,
  type SectionRow,
  type CharacterVariantRow,
  type CharacterRow,
  type RelationRow,
  type OutlineRow,
  type StoryBundle,
  type StorySectionContentWrite,
} from './data-core/storyDataStore';
import {
  uuid4,
  nowISO,
  nextOrderIndex,
  parseJSON,
  serializeJSON,
  getDataDir,
  storyFilePath,
  storyBakPath,
  trashedStoryFilePath,
  templateFilePath,
  templateBakPath,
  dataFilePath,
  loadJSONWithRecovery,
  backupFileForRollback,
  saveJSONWithBackup,
  loadGlobalJSON,
  saveGlobalJSON,
  readTemplateFile,
  writeTemplateFile,
  sectionContentFilePath,
  sectionContentBakPath,
  readSectionContentFile,
  writeSectionContentFile,
  deleteSectionContentFile,
  type SectionContentFile,
} from './data-core/fileStore';

// —— 工具函数 —— //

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

  // 启动自愈：清理上次异常退出留下的未完成写入，保留合法最高代际
  healDirtyStoriesOnStartup();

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



// —— Story —— //

export function listStories(): StoryRow[] {
  const ids = listStoryIds();
  const stories: StoryRow[] = [];
  for (const id of ids) {
    const story = readStoryPrimaryMetadata(id);
    if (story && !story.is_deleted) {
      stories.push(story);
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
  return readStoryPrimaryMetadata(id) ?? undefined;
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
  const bundle = readStoryMetadata(id);
  if (!bundle) return undefined;
  bundle.story = { ...bundle.story, ...patch, updated_at: nowISO() };
  writeStoryMetadata(id, bundle);
  return bundle.story;
}

export function deleteStory(id: string): void {
  // 先清理旧布局的全局正文侧车（per-story 目录会整体删除）
  const bundle = readStoryMetadata(id);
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
  const now = nowISO();
  if (resolveStorageLayout(getDataDir()) === 'perStory') {
    const dir = getStoryDir(getDataDir(), id);
    if (!fs.existsSync(dir)) return;
    const bundle = readStoryMetadata(id);
    if (!bundle) return;
    const trashDir = path.join(getTrashDir(), id);
    try {
      fs.mkdirSync(getTrashDir(), { recursive: true });
      if (fs.existsSync(trashDir)) fs.rmSync(trashDir, { recursive: true, force: true });
      // 先整体移动目录（原子 rename），再在回收站目录内更新删除标记，避免中途崩溃导致作品消失
      fs.renameSync(dir, trashDir);
      bundle.story = { ...bundle.story, is_deleted: 1, deleted_at: now, updated_at: now };
      writeStoryMetadataAt(id, trashDir, bundle);
    } catch (e) {
      console.error('[db-main] softDeleteStory failed:', e);
    }
    return;
  }
  const bundle = readStoryFile(id);
  if (!bundle) return;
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
  const now = nowISO();
  const trashDir = path.join(getTrashDir(), id);
  if (
    resolveStorageLayout(getDataDir()) === 'perStory' &&
    fs.existsSync(trashDir) &&
    fs.statSync(trashDir).isDirectory()
  ) {
    try {
      const dir = getStoryDir(getDataDir(), id);
      fs.mkdirSync(getStoriesDir(), { recursive: true });
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      fs.renameSync(trashDir, dir);
      const bundle = readStoryMetadata(id);
      if (!bundle) return;
      bundle.story = { ...bundle.story, is_deleted: 0, deleted_at: '', updated_at: now };
      writeStoryMetadataAt(id, dir, bundle);
    } catch (e) {
      console.error('[db-main] restoreStory failed:', e);
    }
    return;
  }
  const trashPath = trashedStoryFilePath(id);
  if (!fs.existsSync(trashPath)) return;
  try {
    const raw = fs.readFileSync(trashPath, 'utf-8');
    const bundle = JSON.parse(raw) as StoryBundle;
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
  // 删除 __trash/ 下的 per-story 目录
  const trashDir = path.join(getTrashDir(), id);
  if (fs.existsSync(trashDir) && fs.statSync(trashDir).isDirectory()) {
    try {
      const payload = readStoryDirectoryAt(trashDir);
      if (payload) {
        const bundle = directoryToBundle(payload);
        for (const s of bundle.sections || []) deleteSectionContentFile(s.id);
      }
    } catch {}
    try {
      fs.rmSync(trashDir, { recursive: true, force: true });
    } catch (e) {
      console.error('[db-main] permanentlyDeleteStory 清理回收站目录失败:', e);
    }
  }
  // 删除 __trash/ 下的旧版单文件（先读出来清理正文侧车）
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
      const trashDir = path.join(getTrashDir(), id);
      if (fs.existsSync(trashDir) && fs.statSync(trashDir).isDirectory()) {
        if (storyNeedsHeal(trashDir)) healStoryDirectoryAt(trashDir);
        const manifest = readStoryManifest(trashDir);
        const story = manifest
          ? readEntityFromManifest<StoryRow>(trashDir, manifest, 'story')
          : null;
        if (story) stories.push(story);
        continue;
      }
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
  const bundle = readStoryMetadata(storyId);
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
  const bundle = readStoryMetadata(data.story_id);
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
  writeStoryMetadata(data.story_id, bundle);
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
  const bundle = readStoryMetadata(storyId);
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
  writeStoryMetadata(storyId, bundle);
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
  const bundle = readStoryMetadata(storyId);
  if (!bundle) return;
  bundle.characters = bundle.characters.filter((r) => r.id !== id);
  writeStoryMetadata(storyId, bundle);
}

export function reorderCharacters(storyId: string, orderedIds: string[]): void {
  const bundle = readStoryMetadata(storyId);
  if (!bundle) return;
  const orderMap: Record<string, number> = {};
  orderedIds.forEach((id, i) => (orderMap[id] = i));
  bundle.characters = bundle.characters
    .map((r) => ({ ...r, order_index: orderMap[r.id] ?? r.order_index }))
    .sort((a, b) => (a.order_index || 0) - (b.order_index || 0));
  writeStoryMetadata(storyId, bundle);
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
  const bundle = readStoryMetadata(storyId);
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
  const bundle = readStoryMetadata(storyId);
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
  writeStoryMetadata(storyId, bundle);
  return newVar;
}

export function createCharacterVariantsBatch(characterId: string, items: { name?: string; url: string; category?: string }[]): CharacterVariantRow[] {
  const storyId = findStoryIdByEntityId(characterId, 'characters');
  if (!storyId) throw new Error('character not found: ' + characterId);
  const bundle = readStoryMetadata(storyId);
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
  writeStoryMetadata(storyId, bundle);
  return created;
}

export function updateCharacterVariant(id: string, patch: Partial<{ name: string; url: string; category: string; order_index: number }>): void {
  // 遍历所有 stories 查找 variant
  const ids = listStoryIds();
  for (const storyId of ids) {
    const bundle = readStoryMetadata(storyId);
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
      writeStoryMetadata(storyId, bundle);
      return;
    }
  }
}

export function deleteCharacterVariant(id: string): void {
  const ids = listStoryIds();
  for (const storyId of ids) {
    const bundle = readStoryMetadata(storyId);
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
      writeStoryMetadata(storyId, bundle);
      return;
    }
  }
}

export function reorderCharacterVariants(characterId: string, orderedIds: string[]): void {
  const storyId = findStoryIdByEntityId(characterId, 'characters');
  if (!storyId) return;
  const bundle = readStoryMetadata(storyId);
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
  writeStoryMetadata(storyId, bundle);
}

// —— Character Relations —— //

export function listCharacterRelations(storyId: string): RelationRow[] {
  const bundle = readStoryMetadata(storyId);
  if (!bundle) return [];
  return bundle.character_relations
    .filter((r) => r.story_id === storyId)
    .sort((a, b) => (a.order_index || 0) - (b.order_index || 0));
}

export function createCharacterRelation(data: { story_id: string; source_id: string; target_id: string; relation: string; note?: string; order_index?: number }): RelationRow {
  const bundle = readStoryMetadata(data.story_id);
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
  writeStoryMetadata(data.story_id, bundle);
  return row;
}

export function updateCharacterRelation(id: string, patch: Partial<RelationRow>): RelationRow | undefined {
  const storyId = findStoryIdByEntityId(id, 'character_relations');
  if (!storyId) return undefined;
  const bundle = readStoryMetadata(storyId);
  if (!bundle) return undefined;
  const idx = bundle.character_relations.findIndex((r) => r.id === id);
  if (idx < 0) return undefined;
  bundle.character_relations[idx] = { ...bundle.character_relations[idx], ...patch, updated_at: nowISO() };
  writeStoryMetadata(storyId, bundle);
  return bundle.character_relations[idx];
}

export function deleteCharacterRelation(id: string): void {
  const storyId = findStoryIdByEntityId(id, 'character_relations');
  if (!storyId) return;
  const bundle = readStoryMetadata(storyId);
  if (!bundle) return;
  bundle.character_relations = bundle.character_relations.filter((r) => r.id !== id);
  writeStoryMetadata(storyId, bundle);
}

// —— Outline —— //

export function listOutlines(storyId: string): OutlineRow[] {
  const bundle = readStoryMetadata(storyId);
  if (!bundle) return [];
  return bundle.outlines
    .filter((r) => r.story_id === storyId)
    .sort((a, b) => (a.order_index || 0) - (b.order_index || 0));
}

export function createOutline(data: { story_id: string; content: string; order_index?: number }): OutlineRow {
  const bundle = readStoryMetadata(data.story_id);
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
  writeStoryMetadata(data.story_id, bundle);
  return row;
}

export function updateOutline(id: string, patch: Partial<{ content: string; order_index: number }>): OutlineRow | undefined {
  const storyId = findStoryIdByEntityId(id, 'outlines');
  if (!storyId) return undefined;
  const bundle = readStoryMetadata(storyId);
  if (!bundle) return undefined;
  const idx = bundle.outlines.findIndex((r) => r.id === id);
  if (idx < 0) return undefined;
  bundle.outlines[idx] = { ...bundle.outlines[idx], ...patch, updated_at: nowISO() };
  writeStoryMetadata(storyId, bundle);
  return bundle.outlines[idx];
}

export function deleteOutline(id: string): void {
  const storyId = findStoryIdByEntityId(id, 'outlines');
  if (!storyId) return;
  const bundle = readStoryMetadata(storyId);
  if (!bundle) return;
  bundle.outlines = bundle.outlines.filter((r) => r.id !== id);
  writeStoryMetadata(storyId, bundle);
}

// —— Volume —— //

export function listVolumes(storyId: string): VolumeRow[] {
  const bundle = readStoryMetadata(storyId);
  if (!bundle) return [];
  return bundle.volumes
    .filter((r) => r.story_id === storyId)
    .sort((a, b) => (a.order_index || 0) - (b.order_index || 0));
}

export function createVolume(data: { story_id: string; title: string; order_index?: number }): Promise<VolumeRow> {
  return withStoryWriteLock(data.story_id, () => {
    const bundle = readStoryMetadata(data.story_id);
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
    writeStoryMetadata(data.story_id, bundle);
    return row;
  });
}

export function updateVolume(id: string, patch: Partial<VolumeRow>): Promise<VolumeRow | undefined> {
  const storyId = findStoryIdByEntityId(id, 'volumes');
  if (!storyId) return Promise.resolve(undefined);
  return withStoryWriteLock(storyId, () => {
    const bundle = readStoryMetadata(storyId);
    if (!bundle) return undefined;
    const idx = bundle.volumes.findIndex((r) => r.id === id);
    if (idx < 0) return undefined;
    bundle.volumes[idx] = { ...bundle.volumes[idx], ...patch, updated_at: nowISO() };
    bundle.story.updated_at = nowISO();
    writeStoryMetadata(storyId, bundle);
    return bundle.volumes[idx];
  });
}

export function deleteVolume(id: string): Promise<void> {
  const storyId = findStoryIdByEntityId(id, 'volumes');
  if (!storyId) return Promise.resolve();
  return withStoryWriteLock(storyId, () => {
    const bundle = readStoryMetadata(storyId);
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
    bundle.stats = computeStoryStats(bundle);
    writeStoryMetadata(storyId, bundle);
    for (const secId of removedSectionIds) deleteSectionContentFile(secId);
    writeStoryStats(storyId, bundle.stats);
  });
}

export function reorderVolumes(storyId: string, orderedIds: string[]): Promise<void> {
  return withStoryWriteLock(storyId, () => {
    const bundle = readStoryMetadata(storyId);
    if (!bundle) return;
    const orderMap: Record<string, number> = {};
    orderedIds.forEach((id, i) => (orderMap[id] = i));
    bundle.volumes = bundle.volumes
      .map((r) => ({ ...r, order_index: orderMap[r.id] ?? r.order_index }))
      .sort((a, b) => (a.order_index || 0) - (b.order_index || 0));
    bundle.story.updated_at = nowISO();
    writeStoryMetadata(storyId, bundle);
  });
}

// —— Chapter —— //

export function listChapters(storyId: string): ChapterRow[] {
  const bundle = readStoryMetadata(storyId);
  if (!bundle) return [];
  return bundle.chapters
    .filter((r) => r.story_id === storyId)
    .sort((a, b) => (a.order_index || 0) - (b.order_index || 0));
}

export function listChaptersByVolume(volumeId: string): ChapterRow[] {
  // 通过实体索引定位作品，只读取该作品的章节元数据
  const storyId = findStoryIdByEntityId(volumeId, 'volumes');
  if (!storyId) return [];
  const bundle = readStoryMetadata(storyId);
  if (!bundle) return [];
  return bundle.chapters
    .filter((r) => r.volume_id === volumeId)
    .sort((a, b) => (a.order_index || 0) - (b.order_index || 0));
}

export function createChapter(data: { story_id: string; volume_id?: string | null; title: string; order_index?: number }): Promise<ChapterRow> {
  return withStoryWriteLock(data.story_id, () => {
    const bundle = readStoryMetadata(data.story_id);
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
    bundle.stats = computeStoryStats(bundle);
    writeStoryMetadata(data.story_id, bundle);
    writeStoryStats(data.story_id, bundle.stats);
    return row;
  });
}

export function updateChapter(id: string, patch: Partial<ChapterRow>): Promise<ChapterRow | undefined> {
  const storyId = findStoryIdByEntityId(id, 'chapters');
  if (!storyId) return Promise.resolve(undefined);
  return withStoryWriteLock(storyId, () => {
    const bundle = readStoryMetadata(storyId);
    if (!bundle) return undefined;
    const idx = bundle.chapters.findIndex((r) => r.id === id);
    if (idx < 0) return undefined;
    bundle.chapters[idx] = { ...bundle.chapters[idx], ...patch, updated_at: nowISO() };
    bundle.story.updated_at = nowISO();
    writeStoryMetadata(storyId, bundle);
    return bundle.chapters[idx];
  });
}

export function deleteChapter(id: string): Promise<void> {
  const storyId = findStoryIdByEntityId(id, 'chapters');
  if (!storyId) return Promise.resolve();
  return withStoryWriteLock(storyId, () => {
    const bundle = readStoryMetadata(storyId);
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
    bundle.stats = computeStoryStats(bundle);
    writeStoryMetadata(storyId, bundle);
    for (const secId of removedSectionIds) deleteSectionContentFile(secId);
    writeStoryStats(storyId, bundle.stats);
  });
}

export function reorderChapters(storyId: string, orderedIds: string[]): Promise<void> {
  return withStoryWriteLock(storyId, () => {
    const bundle = readStoryMetadata(storyId);
    if (!bundle) return;
    const orderMap: Record<string, number> = {};
    orderedIds.forEach((id, i) => (orderMap[id] = i));
    bundle.chapters = bundle.chapters
      .map((r) => ({ ...r, order_index: orderMap[r.id] ?? r.order_index }))
      .sort((a, b) => (a.order_index || 0) - (b.order_index || 0));
    writeStoryMetadata(storyId, bundle);
  });
}

export function moveChapters(
  storyId: string,
  targetVolumeId: string | null,
  orderedIds: string[],
): Promise<void> {
  return withStoryWriteLock(storyId, () => {
    const bundle = readStoryMetadata(storyId);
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
    writeStoryMetadata(storyId, bundle);
  });
}

// —— Section —— //

/** 读取章节下的节元数据行（不读正文侧车，供列表/目录使用） */
function listSectionRowsRaw(chapterId: string): SectionRow[] {
  // 通过实体索引定位 story（避免每次遍历整个作品库）
  const storyId = findStoryIdByChapterId(chapterId);
  if (!storyId) return [];
  const bundle = readStoryMetadata(storyId);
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
    const bundle = readStoryMetadata(storyId);
    if (!bundle) throw new Error('story not found: ' + storyId);
    const existing = bundle.sections.filter((s) => s.chapter_id === data.chapter_id);
    const order = typeof data.order_index === 'number' ? data.order_index : nextOrderIndex(existing);
    const content = data.content ?? null;
    const bbcode = data.bbcode ?? null;
    const wc = countWordsInHtml(content);
    const now = nowISO();
    const row: SectionRow = {
      id: uuid4(),
      chapter_id: data.chapter_id,
      title: data.title,
      content: null,
      bbcode: null,
      word_count: wc,
      order_index: order,
      created_at: now,
      updated_at: now,
    };
    bundle.sections.push(row);
    recomputeChapterAndVolumeWordCount(bundle, data.chapter_id);
    bundle.story.updated_at = now;
    bundle.stats = computeStoryStats(bundle);
    // 正文与元数据一次提交：perStory 写作品目录 sections/ 文件，bundle 布局写全局侧车
    writeStoryMetadata(storyId, bundle, {
      sectionContents: [{ id: row.id, content, bbcode, word_count: wc, updated_at: now }],
    });
    writeStoryStats(storyId, bundle.stats);
    return { ...row, content, bbcode };
  });
}

export function updateSection(id: string, patch: Partial<SectionRow>): Promise<SectionRow | undefined> {
  const storyId = findStoryIdByEntityId(id, 'sections');
  if (!storyId) return Promise.resolve(undefined);
  return withStoryWriteLock(storyId, () => {
    const bundle = readStoryMetadata(storyId);
    if (!bundle) return undefined;
    const idx = bundle.sections.findIndex((r) => r.id === id);
    if (idx < 0) return undefined;
    const prevRow = bundle.sections[idx];
    const chId = prevRow.chapter_id;
    const contentChanged = patch.content !== undefined;
    const bbcodeChanged = patch.bbcode !== undefined;
    const now = nowISO();
    let row: SectionRow = { ...prevRow, ...patch, updated_at: now };
    if (contentChanged) row.word_count = countWordsInHtml(patch.content ?? null);
    let sectionWrite: StorySectionContentWrite | undefined;
    if (contentChanged || bbcodeChanged) {
      let existingContent: string | null = prevRow.content ?? null;
      let existingBbcode: string | null = prevRow.bbcode ?? null;
      if (existingContent == null || existingBbcode == null) {
        if (resolveStorageLayout(getDataDir()) === 'perStory') {
          const dir = getStoryDir(getDataDir(), storyId);
          ensurePerStoryHealed(storyId, dir);
          const manifest = readStoryManifest(dir);
          const existing = manifest
            ? readSectionFromManifest<SectionContentFile>(dir, manifest, id)
            : null;
          existingContent = existing?.content ?? existingContent;
          existingBbcode = existing?.bbcode ?? existingBbcode;
        } else {
          const side = readSectionContentFile(id);
          existingContent = side?.content ?? existingContent;
          existingBbcode = side?.bbcode ?? existingBbcode;
        }
      }
      sectionWrite = {
        id,
        content: contentChanged ? (patch.content ?? null) : existingContent,
        bbcode: bbcodeChanged ? (patch.bbcode ?? null) : existingBbcode,
        word_count: row.word_count || 0,
        updated_at: now,
      };
    }
    bundle.sections[idx] = { ...row, content: null, bbcode: null };
    if (contentChanged && chId) recomputeChapterAndVolumeWordCount(bundle, chId);
    bundle.story.updated_at = now;
    const statsChanged = contentChanged;
    if (statsChanged) bundle.stats = computeStoryStats(bundle);
    writeStoryMetadata(
      storyId,
      bundle,
      sectionWrite ? { sectionContents: [sectionWrite] } : undefined,
    );
    if (statsChanged) writeStoryStats(storyId, bundle.stats);
    const updatedMeta = bundle.sections[idx];
    if (sectionWrite) {
      return { ...updatedMeta, content: sectionWrite.content, bbcode: sectionWrite.bbcode };
    }
    // perStory 下只改标题/排序时无需为返回值额外读取节正文；旧布局保持原有补全语义
    if (resolveStorageLayout(getDataDir()) === 'perStory') return updatedMeta;
    return hydrateSectionRow(updatedMeta, storyId);
  });
}

export function deleteSection(id: string): Promise<void> {
  const storyId = findStoryIdByEntityId(id, 'sections');
  if (!storyId) return Promise.resolve();
  return withStoryWriteLock(storyId, () => {
    const bundle = readStoryMetadata(storyId);
    if (!bundle) return;
    const sec = bundle.sections.find((r) => r.id === id);
    const chId = sec?.chapter_id;
    bundle.sections = bundle.sections.filter((r) => r.id !== id);
    if (chId) recomputeChapterAndVolumeWordCount(bundle, chId);
    bundle.story.updated_at = nowISO();
    bundle.stats = computeStoryStats(bundle);
    writeStoryMetadata(storyId, bundle);
    // manifest 写入成功后再删旧布局正文侧车；perStory 的节文件由元数据写入器清理
    deleteSectionContentFile(id);
    writeStoryStats(storyId, bundle.stats);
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
      const bundle = readStoryMetadata(storyId);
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
      bundle.stats = computeStoryStats(bundle);
      writeStoryMetadata(storyId, bundle);
      writeStoryStats(storyId, bundle.stats);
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
      const bundle = readStoryMetadata(storyId);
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
      bundle.stats = computeStoryStats(bundle);
      writeStoryMetadata(storyId, bundle);
      writeStoryStats(storyId, bundle.stats);
    });
  }
  return result;
}

export async function bulkCreateSections(rows: Array<{ chapter_id: string; title: string; content?: string | null; bbcode?: string | null; order_index?: number; _oldId?: string }>): Promise<Array<{ id: string; _oldId?: string }>> {
  // 通过实体索引反查 chapter_id → storyId（索引缺失时只读元数据重建，不读节正文）
  const byStory: Record<string, typeof rows> = {};
  for (const r of rows) {
    const sid = findStoryIdByEntityId(r.chapter_id, 'chapters');
    if (!sid) continue;
    if (!byStory[sid]) byStory[sid] = [];
    byStory[sid].push(r);
  }
  const result: Array<{ id: string; _oldId?: string }> = [];
  const now = nowISO();
  for (const storyId of Object.keys(byStory)) {
    // 每个 story 单独加锁,避免与其他写操作 race
    await withStoryWriteLock(storyId, () => {
      const bundle = readStoryMetadata(storyId);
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
      const sectionContents: StorySectionContentWrite[] = [];
      for (const chId of Object.keys(groupedByChapter)) {
        for (const item of groupedByChapter[chId]) {
          const r = item.row;
          const id = uuid4();
          const wc = countWordsInHtml(r.content ?? null);
          sectionContents.push({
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
      bundle.stats = computeStoryStats(bundle);
      writeStoryMetadata(storyId, bundle, { sectionContents });
      writeStoryStats(storyId, bundle.stats);
    });
  }
  return result;
}

function readPerStorySectionContent(storyId: string, sectionId: string): SectionContentFile | null {
  const dir = getStoryDir(getDataDir(), storyId);
  ensurePerStoryHealed(storyId, dir);
  const manifest = readStoryManifest(dir);
  if (manifest) {
    const fromDir = readSectionFromManifest<SectionContentFile>(dir, manifest, sectionId);
    if (fromDir) return fromDir;
  }
  return readSectionContentFile(sectionId);
}

function readSectionFromPerStory(id: string): SectionContentFile | null {
  if (resolveStorageLayout(getDataDir()) !== 'perStory') return null;
  const storyId = findStoryIdByEntityId(id, 'sections');
  if (!storyId) return null;
  return readPerStorySectionContent(storyId, id);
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
  ensurePerStoryHealed(storyId, dir);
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

  markStoryDirty(dir, 'section-fast-write');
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
  clearStoryDirty(dir);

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
    const bundle = readStoryMetadata(storyId);
    if (!bundle) return;
    const orderMap: Record<string, number> = {};
    orderedIds.forEach((id, i) => (orderMap[id] = i));
    bundle.sections = bundle.sections.map((r) =>
      r.chapter_id === chapterId
        ? { ...r, order_index: orderMap[r.id] ?? r.order_index, updated_at: nowISO() }
        : r,
    );
    bundle.story.updated_at = nowISO();
    writeStoryMetadata(storyId, bundle);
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

  if (resolveStorageLayout(getDataDir()) === 'perStory') {
    interface MovingSection {
      row: SectionRow;
      content: StorySectionContentWrite;
    }
    // 同一作品内移动：节正文文件原地保留，只需更新章节元数据
    if (sourceStoryIds.has(targetStoryId)) {
      await withStoryWriteLock(targetStoryId, () => {
        const bundle = readStoryMetadata(targetStoryId);
        if (!bundle) return;
        const moved: MovingSection[] = [];
        const remaining: SectionRow[] = [];
        for (const s of bundle.sections) {
          if (orderedIdSet.has(s.id)) {
            moved.push({
              row: s,
              content: { id: s.id, content: null, bbcode: null, word_count: s.word_count || 0, updated_at: now },
            });
          } else {
            remaining.push(s);
          }
        }
        if (moved.length === 0) return;
        const affectedChapterIds = new Set<string>();
        for (const m of moved) {
          if (m.row.chapter_id) affectedChapterIds.add(m.row.chapter_id);
        }
        if (targetChapterId) affectedChapterIds.add(targetChapterId);
        bundle.sections = remaining.concat(
          moved.map((m) => ({
            ...m.row,
            chapter_id: targetChapterId,
            order_index: orderMap[m.row.id] ?? m.row.order_index,
            updated_at: now,
            content: null,
            bbcode: null,
          })),
        );
        for (const chId of affectedChapterIds) {
          recomputeChapterAndVolumeWordCount(bundle, chId);
        }
        bundle.story.updated_at = now;
        bundle.stats = computeStoryStats(bundle);
        writeStoryMetadata(targetStoryId, bundle);
        writeStoryStats(targetStoryId, bundle.stats);
      });
      return;
    }

    // 跨作品移动：先把节正文读入内存，源作品元数据移除后再写入目标作品；目标失败时回滚源作品
    const movedAll: MovingSection[] = [];
    const rollbackList: Array<{ sid: string; bundle: StoryBundle; contents: StorySectionContentWrite[] }> = [];
    try {
      for (const sid of Array.from(sourceStoryIds).sort()) {
        if (sid === targetStoryId) continue;
        await withStoryWriteLock(sid, () => {
          const bundle = readStoryMetadata(sid);
          if (!bundle) return;
          const backup = JSON.parse(JSON.stringify(bundle)) as StoryBundle;
          const moved: MovingSection[] = [];
          const remaining: SectionRow[] = [];
          for (const s of bundle.sections) {
            if (orderedIdSet.has(s.id)) {
              const contentFile = readPerStorySectionContent(sid, s.id);
              moved.push({
                row: s,
                content: {
                  id: s.id,
                  content: contentFile?.content ?? null,
                  bbcode: contentFile?.bbcode ?? null,
                  word_count: contentFile?.word_count ?? s.word_count ?? 0,
                  updated_at: contentFile?.updated_at || now,
                },
              });
            } else {
              remaining.push(s);
            }
          }
          if (moved.length === 0) return;
          const affectedChapterIds = new Set<string>();
          for (const m of moved) {
            if (m.row.chapter_id) affectedChapterIds.add(m.row.chapter_id);
          }
          bundle.sections = remaining;
          for (const chId of affectedChapterIds) {
            recomputeChapterAndVolumeWordCount(bundle, chId);
          }
          bundle.story.updated_at = now;
          bundle.stats = computeStoryStats(bundle);
          movedAll.push(...moved);
          writeStoryMetadata(sid, bundle);
          writeStoryStats(sid, bundle.stats);
          rollbackList.push({ sid, bundle: backup, contents: moved.map((m) => m.content) });
        });
      }
      if (movedAll.length === 0) return;
      await withStoryWriteLock(targetStoryId, () => {
        const bundle = readStoryMetadata(targetStoryId);
        if (!bundle) throw new Error(`target story missing: ${targetStoryId}`);
        for (const m of movedAll) {
          bundle.sections.push({
            ...m.row,
            chapter_id: targetChapterId,
            order_index: orderMap[m.row.id] ?? m.row.order_index,
            updated_at: now,
            content: null,
            bbcode: null,
          });
        }
        recomputeChapterAndVolumeWordCount(bundle, targetChapterId);
        bundle.story.updated_at = now;
        bundle.stats = computeStoryStats(bundle);
        writeStoryMetadata(targetStoryId, bundle, {
          sectionContents: movedAll.map((m) => ({ ...m.content, updated_at: now })),
        });
        writeStoryStats(targetStoryId, bundle.stats);
      });
    } catch (e) {
      console.error('[db-main] moveSections 失败，回滚已移除的源作品节:', e);
      for (const item of rollbackList) {
        await withStoryWriteLock(item.sid, () => {
          try {
            writeStoryMetadata(item.sid, item.bundle, { sectionContents: item.contents });
            writeStoryStats(item.sid, item.bundle.stats);
          } catch (rollbackError) {
            console.error(`[db-main] moveSections 回滚源作品失败: ${item.sid}`, rollbackError);
          }
        });
      }
      throw e;
    }
    return;
  }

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
