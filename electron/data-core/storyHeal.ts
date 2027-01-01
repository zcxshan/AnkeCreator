// electron/data-core/storyHeal.ts
// per-story 目录的崩溃自愈：
// - 多文件写入前落下 .write-dirty 标记，全部完成并写好 manifest 后清除
// - 下次读取发现 dirty 标记或 manifest 缺失时，扫描各实体/节文件的有效信封，
//   保留合法最高代际并回写 manifest，避免崩溃后静默退回旧版本数据
import * as fs from 'node:fs'
import * as path from 'node:path'
import { readJsonWithBakAny } from './atomicJson'
import {
  readStoryManifest,
  writeStoryManifest,
  type StoryEntityName,
  type StoryManifest,
} from './manifest'
import { STORY_MANIFEST_FILE, STORY_SECTIONS_DIR, assertSafeStoryId } from './storyPaths'

export const STORY_DIRTY_FILE = '.write-dirty'

const ENTITY_FILES: Array<[StoryEntityName, string]> = [
  ['story', 'story.json'],
  ['volumes', 'volumes.json'],
  ['chapters', 'chapters.json'],
  ['world', 'world.json'],
  ['characters', 'characters.json'],
  ['dice', 'dice.json'],
]

export interface HealStoryResult {
  manifest: StoryManifest | null
  changed: boolean
  rebuilt: boolean
  adoptedEntities: StoryEntityName[]
  changedSections: string[]
}

export function markStoryDirty(storyRoot: string, reason = 'write'): void {
  try {
    fs.mkdirSync(storyRoot, { recursive: true })
    fs.writeFileSync(
      path.join(storyRoot, STORY_DIRTY_FILE),
      JSON.stringify({ reason, at: new Date().toISOString() }),
      'utf-8',
    )
  } catch {
    /* 标记失败不影响主流程，只是少了这层崩溃提示 */
  }
}

export function clearStoryDirty(storyRoot: string): void {
  try {
    fs.rmSync(path.join(storyRoot, STORY_DIRTY_FILE), { force: true })
  } catch {
    /* noop */
  }
}

export function isStoryDirty(storyRoot: string): boolean {
  return fs.existsSync(path.join(storyRoot, STORY_DIRTY_FILE))
}

/** 是否需要自愈：存在未完成写入标记，或 manifest 主/备均不可读 */
export function storyNeedsHeal(storyRoot: string): boolean {
  if (!fs.existsSync(storyRoot)) return false
  if (isStoryDirty(storyRoot)) return true
  const manifestFile = path.join(storyRoot, STORY_MANIFEST_FILE)
  if (!fs.existsSync(manifestFile)) return true
  return readStoryManifest(storyRoot) === null
}

/**
 * 扫描并修复指定作品目录的 manifest。
 * 不读取节正文内容以外的语义数据，仅保留最高合法代际；不会删除用户数据文件。
 */
export function healStoryDirectoryAt(storyRoot: string): HealStoryResult {
  if (!fs.existsSync(storyRoot) || !fs.statSync(storyRoot).isDirectory()) {
    return {
      manifest: null,
      changed: false,
      rebuilt: false,
      adoptedEntities: [],
      changedSections: [],
    }
  }
  const oldManifest = readStoryManifest(storyRoot)
  const manifest: StoryManifest = oldManifest
    ? {
        ...oldManifest,
        files: { ...oldManifest.files },
        sections: { ...oldManifest.sections },
      }
    : {
        schemaVersion: 2,
        generation: 0,
        updatedAt: new Date().toISOString(),
        files: {} as StoryManifest['files'],
        sections: {},
      }

  let changed = !oldManifest
  const rebuilt = !oldManifest
  const adoptedEntities: StoryEntityName[] = []
  const changedSections: string[] = []
  const entityData: Partial<Record<StoryEntityName, unknown>> = {}

  for (const [name, fileName] of ENTITY_FILES) {
    const file = path.join(storyRoot, fileName)
    const candidate = readJsonWithBakAny(file)
    if (candidate.value === null || candidate.generation === null) continue
    entityData[name] = candidate.value
    const prev = manifest.files[name]
    if (!prev || prev.generation !== candidate.generation || prev.path !== fileName) {
      manifest.files[name] = {
        path: fileName,
        generation: candidate.generation,
        count: Array.isArray(candidate.value) ? candidate.value.length : undefined,
      }
      changed = true
      if (oldManifest) adoptedEntities.push(name)
    }
  }

  const chaptersData = entityData.chapters as
    | { sections?: Array<{ id?: unknown }> }
    | undefined
  const chapterSectionIds =
    chaptersData && Array.isArray(chaptersData.sections)
      ? new Set(
          chaptersData.sections
            .map((row) => (row && typeof row.id === 'string' ? row.id : ''))
            .filter(Boolean),
        )
      : null

  const sectionIds = new Set<string>(Object.keys(manifest.sections))
  if (chapterSectionIds) {
    for (const id of chapterSectionIds) sectionIds.add(id)
  }
  for (const id of sectionIds) {
    let safeId = ''
    try {
      safeId = assertSafeStoryId(id)
    } catch {
      continue
    }
    const file = path.join(storyRoot, STORY_SECTIONS_DIR, `${safeId}.json`)
    const candidate = readJsonWithBakAny<{ word_count?: number; updated_at?: string }>(file)
    if (candidate.value === null || candidate.generation === null) continue
    const relative = `sections/${safeId}.json`
    const prev = manifest.sections[safeId]
    if (!prev || prev.generation !== candidate.generation || prev.path !== relative) {
      manifest.sections[safeId] = {
        path: relative,
        generation: candidate.generation,
      }
      changed = true
      if (prev && prev.generation !== candidate.generation) {
        changedSections.push(safeId)
      } else if (!prev && chapterSectionIds?.has(safeId)) {
        // manifest 丢失了节条目但章节元数据仍引用它：补回并让上层校准字数
        changedSections.push(safeId)
      }
    }
  }

  const hasAnyEntity = Object.keys(manifest.files).length > 0
  if (!hasAnyEntity) {
    return {
      manifest: null,
      changed: false,
      rebuilt,
      adoptedEntities: [],
      changedSections: [],
    }
  }

  if (changed) {
    manifest.generation = (oldManifest?.generation ?? 0) + 1
    manifest.updatedAt = new Date().toISOString()
    writeStoryManifest(storyRoot, manifest)
  }

  return {
    manifest,
    changed,
    rebuilt,
    adoptedEntities,
    changedSections,
  }
}
