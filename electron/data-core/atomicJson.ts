// electron/data-core/atomicJson.ts
import * as fs from 'node:fs'
import * as path from 'node:path'

export interface JsonEnvelope<T> {
  schemaVersion: 2
  generation: number
  updatedAt: string
  data: T
}

export interface ReadWithBakResult<T> {
  value: T | null
  source: 'main' | 'bak' | 'missing'
}

export interface AnyGenerationReadResult<T> {
  value: T | null
  generation: number | null
  source: 'main' | 'bak' | 'missing'
}

function isValidEnvelope<T>(raw: unknown): raw is JsonEnvelope<T> {
  if (!raw || typeof raw !== 'object') return false
  const env = raw as Partial<JsonEnvelope<T>>
  return env.schemaVersion === 2 && typeof env.generation === 'number' && 'data' in env
}

function readEnvelopeFile<T>(filePath: string): JsonEnvelope<T> | null {
  try {
    if (!fs.existsSync(filePath)) return null
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as unknown
    return isValidEnvelope<T>(parsed) ? parsed : null
  } catch {
    return null
  }
}

function replaceAtomically(filePath: string, payload: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp-${process.pid}`
  fs.writeFileSync(tmp, payload, 'utf-8')
  const fd = fs.openSync(tmp, 'r+')
  try {
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, filePath)
}

export function writeJsonAtomic<T>(
  filePath: string,
  data: T,
  generation: number,
  now: Date = new Date(),
): void {
  const bak = `${filePath}.bak`
  // 只有当前主文件是合法信封时才更新 .bak；主文件已损坏时保留上一个可用备份，
  // 避免坏数据把 .bak 一起覆盖掉。
  if (fs.existsSync(filePath) && readEnvelopeFile<T>(filePath) !== null) {
    fs.copyFileSync(filePath, bak)
  }
  const envelope: JsonEnvelope<T> = {
    schemaVersion: 2,
    generation,
    updatedAt: now.toISOString(),
    data,
  }
  replaceAtomically(filePath, JSON.stringify(envelope))
}

export function writeRawJsonAtomic(filePath: string, data: unknown): void {
  replaceAtomically(filePath, JSON.stringify(data))
}

/** 读取任意代际中合法的最高代际信封（主文件与 .bak 中选最新有效者），用于崩溃自愈 */
export function readJsonWithBakAny<T>(filePath: string): AnyGenerationReadResult<T> {
  const main = readEnvelopeFile<T>(filePath)
  const bak = readEnvelopeFile<T>(`${filePath}.bak`)
  let chosen: { env: JsonEnvelope<T>; source: 'main' | 'bak' } | null = null
  if (main && bak) {
    chosen = bak.generation > main.generation ? { env: bak, source: 'bak' } : { env: main, source: 'main' }
  } else if (main) {
    chosen = { env: main, source: 'main' }
  } else if (bak) {
    chosen = { env: bak, source: 'bak' }
  }
  if (!chosen) return { value: null, generation: null, source: 'missing' }
  return {
    value: chosen.env.data,
    generation: chosen.env.generation,
    source: chosen.source,
  }
}

export function readJsonWithBak<T>(
  filePath: string,
  expectedGeneration?: number,
): ReadWithBakResult<T> {
  const bak = `${filePath}.bak`
  for (const [candidate, source] of [
    [filePath, 'main'],
    [bak, 'bak'],
  ] as const) {
    if (!fs.existsSync(candidate)) continue
    try {
      const env = JSON.parse(fs.readFileSync(candidate, 'utf-8')) as JsonEnvelope<T>
      if (env?.schemaVersion !== 2 || typeof env.generation !== 'number') continue
      if (expectedGeneration !== undefined && env.generation !== expectedGeneration) continue
      if (source === 'bak') {
        try {
          fs.copyFileSync(bak, filePath)
        } catch {
          // 恢复主文件失败不影响本次读取，下一次写入会重新生成 .bak
        }
      }
      return { value: env.data, source }
    } catch {
      // 当前候选损坏，继续尝试 .bak
    }
  }
  return { value: null, source: 'missing' }
}
