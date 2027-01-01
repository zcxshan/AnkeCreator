// 阶段 1：数据安全与性能回归测试
// - 元数据操作走 per-story 实体快路径，不读取节正文
// - 崩溃后保留合法最高代际并校准字数统计
// - manifest 丢失可从实体/节文件重建
// - 回收站目录移动 / 恢复后正文完整
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const fsProbe = vi.hoisted(() => ({ sectionDirPrefix: '', sectionReads: 0 }))

async function wrapFs<T extends typeof import('node:fs')>(actual: T): Promise<any> {
  const wrapped = {
    ...actual,
    readFileSync: (file: fs.PathOrFileDescriptor, ...rest: any[]) => {
      if (
        fsProbe.sectionDirPrefix &&
        typeof file === 'string' &&
        file.startsWith(fsProbe.sectionDirPrefix)
      ) {
        fsProbe.sectionReads++
      }
      return (actual.readFileSync as any)(file, ...rest)
    },
  }
  return { ...wrapped, default: wrapped }
}

vi.mock('node:fs', async (importOriginal) => wrapFs(await importOriginal<typeof import('node:fs')>()))
vi.mock('fs', async (importOriginal) => wrapFs(await importOriginal<typeof import('node:fs')>()))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => os.tmpdir(),
    getAppPath: () => process.env.APP_ROOT || process.cwd(),
    getName: () => 'test-app',
  },
  ipcMain: { handle: () => {} },
}))

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anke-stage1-'))
process.env.APP_ROOT = tmpDir
const dataDir = path.join(tmpDir, 'data')

import * as db from '../db-main'
import { getStoryDir } from '../data-core/storyPaths'
import { writeStorageLayout } from '../data-core/storageLayout'
import { readStoryManifest } from '../data-core/manifest'
import { writeJsonAtomic } from '../data-core/atomicJson'
import { STORY_DIRTY_FILE } from '../data-core/storyHeal'

beforeEach(() => {
  fsProbe.sectionDirPrefix = ''
  fsProbe.sectionReads = 0
  fs.rmSync(path.join(dataDir, 'stories'), { recursive: true, force: true })
  writeStorageLayout(dataDir, 'perStory')
})

async function createLargeStory(sectionCount: number) {
  const story = db.createStory({ title: '大作品' })
  const volume = await db.createVolume({ story_id: story.id, title: '第一卷' })
  const chapter = await db.createChapter({
    story_id: story.id,
    volume_id: volume.id,
    title: '第一章',
  })
  const rows = Array.from({ length: sectionCount }, (_, i) => ({
    chapter_id: chapter.id,
    title: `第${i + 1}节`,
    content: `<p>第${i + 1}节正文${'字'.repeat(80)}</p>`,
    order_index: i,
  }))
  const created = await db.bulkCreateSections(rows)
  return { story, volume, chapter, sectionIds: created.map((r) => r.id) }
}

describe('per-story 元数据快路径', () => {
  it('列表/人物/章节/节排序等元数据操作不读取任何节正文文件', async () => {
    const { story, volume, chapter, sectionIds } = await createLargeStory(60)
    const sectionDir = path.join(getStoryDir(dataDir, story.id), 'sections')
    fsProbe.sectionDirPrefix = sectionDir + path.sep
    fsProbe.sectionReads = 0

    expect(db.listStories().some((s) => s.id === story.id)).toBe(true)
    expect(db.getStory(story.id)?.title).toBe('大作品')
    await db.updateStory(story.id, { title: '改名作品' })
    expect(db.listCharacters(story.id)).toHaveLength(0)
    await db.createCharacter({ story_id: story.id, name: '角色甲' })
    await db.createChapter({ story_id: story.id, volume_id: volume.id, title: '第二章' })
    const metas = db.listSectionMetadata(chapter.id)
    expect(metas).toHaveLength(60)
    await db.updateSection(sectionIds[0], { title: '只改标题' })
    await db.reorderSections(chapter.id, sectionIds.slice().reverse())
    expect(fsProbe.sectionReads).toBe(0)

    // 完整读取（导出/阅读）仍然能拿到全部正文
    fsProbe.sectionDirPrefix = ''
    const full = db.getStoryWithAll(story.id)
    expect(full.sections).toHaveLength(60)
    expect(full.sections[0].content).toContain('正文')
  })
})

describe('per-story 崩溃自愈', () => {
  it('节文件代际前进但 manifest/章节元数据未更新时，保留最新正文并校准字数', async () => {
    const story = db.createStory({ title: '崩溃自愈' })
    const volume = await db.createVolume({ story_id: story.id, title: '第一卷' })
    const chapter = await db.createChapter({
      story_id: story.id,
      volume_id: volume.id,
      title: '第一章',
    })
    const section = await db.createSection({
      chapter_id: chapter.id,
      title: '第1节',
      content: '<p>旧</p>',
    })
    const dir = getStoryDir(dataDir, story.id)
    const manifestBefore = readStoryManifest(dir)!
    const oldGen = manifestBefore.sections[section.id].generation
    const secPath = path.join(dir, 'sections', `${section.id}.json`)

    // 模拟：新正文已原子写入节文件，但 manifest / chapters.json 尚未更新就崩溃
    const newContent = '<p>最新内容</p>'
    writeJsonAtomic(
      secPath,
      {
        id: section.id,
        content: newContent,
        bbcode: null,
        word_count: 4,
        updated_at: new Date().toISOString(),
      },
      oldGen + 1,
    )
    fs.writeFileSync(
      path.join(dir, STORY_DIRTY_FILE),
      JSON.stringify({ reason: 'simulated-crash' }),
      'utf-8',
    )

    expect(db.getSectionContent(section.id)).toBe(newContent)
    const full = db.getStoryWithAll(story.id)
    const healedSection = full.sections.find((s: any) => s.id === section.id)
    expect(healedSection.word_count).toBe(4)
    expect(full.chapters.find((c: any) => c.id === chapter.id).word_count).toBe(4)
    expect((db.getStory(story.id) as any).stats.word_count).toBe(4)
    expect(fs.existsSync(path.join(dir, STORY_DIRTY_FILE))).toBe(false)
    expect(readStoryManifest(dir)!.sections[section.id].generation).toBe(oldGen + 1)
  })

  it('manifest 丢失时从实体与节文件重建，正文不丢失', async () => {
    const story = db.createStory({ title: '重建 manifest' })
    const volume = await db.createVolume({ story_id: story.id, title: '第一卷' })
    const chapter = await db.createChapter({
      story_id: story.id,
      volume_id: volume.id,
      title: '第一章',
    })
    const section = await db.createSection({
      chapter_id: chapter.id,
      title: '第1节',
      content: '<p>不能丢的正文</p>',
    })
    const dir = getStoryDir(dataDir, story.id)
    fs.rmSync(path.join(dir, 'manifest.json'), { force: true })
    fs.rmSync(path.join(dir, 'manifest.json.bak'), { force: true })

    expect(db.getStory(story.id)?.title).toBe('重建 manifest')
    expect(db.getSectionContent(section.id)).toBe('<p>不能丢的正文</p>')
    expect(fs.existsSync(path.join(dir, 'manifest.json'))).toBe(true)
  })

  it('实体主文件损坏时回退到上一个合法备份，不返回空作品', async () => {
    const story = db.createStory({ title: '旧标题' })
    await db.updateStory(story.id, { title: '新标题' })
    const dir = getStoryDir(dataDir, story.id)
    fs.writeFileSync(path.join(dir, 'story.json'), '{broken json', 'utf-8')

    const recovered = db.getStory(story.id)
    expect(recovered).toBeTruthy()
    expect(recovered?.title).toBe('旧标题')
  })
})

describe('软删除与恢复（目录移动）', () => {
  it('软删除移动整个作品目录，恢复后目录与节正文保持完整', async () => {
    const story = db.createStory({ title: '回收站测试' })
    const volume = await db.createVolume({ story_id: story.id, title: '第一卷' })
    const chapter = await db.createChapter({
      story_id: story.id,
      volume_id: volume.id,
      title: '第一章',
    })
    const section = await db.createSection({
      chapter_id: chapter.id,
      title: '第1节',
      content: '<p>回收站里也要完整</p>',
    })
    const dir = getStoryDir(dataDir, story.id)
    const trashDir = path.join(dataDir, 'stories', '__trash', story.id)

    db.softDeleteStory(story.id)
    expect(fs.existsSync(dir)).toBe(false)
    expect(fs.existsSync(trashDir)).toBe(true)
    expect(db.listStories().some((s) => s.id === story.id)).toBe(false)
    expect(db.listTrashedStories().some((s) => s.id === story.id)).toBe(true)

    db.restoreStory(story.id)
    expect(fs.existsSync(dir)).toBe(true)
    expect(fs.existsSync(trashDir)).toBe(false)
    expect(db.getStory(story.id)?.title).toBe('回收站测试')
    expect(db.getSectionContent(section.id)).toBe('<p>回收站里也要完整</p>')
    expect(db.listTrashedStories().some((s) => s.id === story.id)).toBe(false)

    db.softDeleteStory(story.id)
    db.permanentlyDeleteStory(story.id)
    expect(fs.existsSync(trashDir)).toBe(false)
  })
})
