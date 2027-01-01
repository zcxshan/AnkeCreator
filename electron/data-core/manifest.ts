// electron/data-core/manifest.ts
import * as fs from 'node:fs'
import * as path from 'node:path'
import { readJsonWithBak, writeRawJsonAtomic } from './atomicJson'
import { STORY_MANIFEST_FILE } from './storyPaths'

export type StoryEntityName =
  | 'story'
  | 'volumes'
  | 'chapters'
  | 'world'
  | 'characters'
  | 'dice'

export interface ManifestEntry {
  path: string
  generation: number
  count?: number
}

export interface StoryManifest {
  schemaVersion: 2
  generation: number
  updatedAt: string
  files: Record<StoryEntityName, ManifestEntry>
  sections: Record<string, ManifestEntry>
}

function manifestPath(storyRoot: string): string {
  return path.join(storyRoot, STORY_MANIFEST_FILE)
}

function isValidManifest(raw: unknown): raw is StoryManifest {
  if (!raw || typeof raw !== 'object') return false
  const m = raw as Partial<StoryManifest>
  return (
    m.schemaVersion === 2 &&
    typeof m.generation === 'number' &&
    !!m.files &&
    typeof m.files === 'object' &&
    !!m.sections &&
    typeof m.sections === 'object'
  )
}

function readManifestFile(file: string): StoryManifest | null {
  try {
    if (!fs.existsSync(file)) return null
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8')) as unknown
    return isValidManifest(raw) ? raw : null
  } catch {
    return null
  }
}

export function readStoryManifest(storyRoot: string): StoryManifest | null {
  const file = manifestPath(storyRoot)
  const main = readManifestFile(file)
  if (main) return main
  const bak = readManifestFile(`${file}.bak`)
  if (bak) {
    // 主 manifest 损坏/丢失时先用 .bak 恢复，保证后续读取能继续
    try {
      writeRawJsonAtomic(file, bak)
    } catch {
      /* 恢复失败仍可返回 .bak 内容 */
    }
    return bak
  }
  return null
}

export function writeStoryManifest(storyRoot: string, manifest: StoryManifest): void {
  const file = manifestPath(storyRoot)
  // 仅当旧 manifest 合法时才更新 .bak，避免损坏内容覆盖可用备份
  const existing = readManifestFile(file)
  if (existing) {
    try {
      fs.copyFileSync(file, `${file}.bak`)
    } catch {
      /* 备份失败不阻塞主写入 */
    }
  }
  writeRawJsonAtomic(file, manifest)
}

export function readEntityFromManifest<T>(
  storyRoot: string,
  manifest: StoryManifest,
  name: StoryEntityName,
): T | null {
  const entry = manifest.files[name]
  if (!entry) return null
  return readJsonWithBak<T>(path.join(storyRoot, entry.path), entry.generation).value
}

export function readSectionFromManifest<T>(
  storyRoot: string,
  manifest: StoryManifest,
  sectionId: string,
): T | null {
  const entry = manifest.sections[sectionId]
  if (!entry) return null
  return readJsonWithBak<T>(path.join(storyRoot, entry.path), entry.generation).value
}
