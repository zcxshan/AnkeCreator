// ============================================================
// 路径决策中心（Electron 主进程）
//
// 用途：统一决定数据存储位置，避免在多个文件里重复
//       `app.isPackaged` 判断和路径拼接。
//
// 决策规则：
//   - 打包模式（app.isPackaged === true）：<安装路径>/data/
//     安装路径 = path.dirname(process.execPath)
//   - dev 模式（npm run dev，未打包）：<项目根>/data/
//     与打包模式一致，数据统一在项目/安装路径下的 data/ 目录
//
// v3.2+ 扁平化（#9）：所有数据统一在 <安装路径>/data/ 下，不再有 data/data/ 嵌套
//   - <installDir>/data/                     ← getDataDir()（也是 getDataRoot()）
//   - <installDir>/data/stories/             ← per-story JSON 文件
//   - <installDir>/data/stories/__trash/     ← 软删除的作品
//   - <installDir>/data/templates/           ← 跨作品共享模板
//   - <installDir>/data/images/              ← 本地保存的图片
//   - <installDir>/data/sounds/              ← 用户上传的骰子音效
//
// 一次性自动迁移（仅打包模式）：
//   首次启动打包版时，
//   1) 若 %APPDATA%\com.shanshian.ankecreator\ 存在旧数据，自动复制到 <安装路径>/data/
//   2) 若 <安装路径>/data/data/ 存在旧版本（v3.2 之前的嵌套结构），自动移动到 <安装路径>/data/
//      原位置作为备份保留，用户确认后可手动删除。
// ============================================================

import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'

let _dataRoot: string | null = null
let _dataRootFallback: boolean = false

/**
 * 用户自定义数据目录的配置文件。
 * 放在 %APPDATA%\com.shanshian.ankecreator\ 下（与数据目录位置无关），
 * 避免"数据目录内保存数据目录配置"的循环依赖。
 */
function getDataDirConfigPath(): string {
  return path.join(app.getPath('appData'), 'com.shanshian.ankecreator', 'data-dir.json')
}

/** 读取用户自定义数据目录；未配置或配置损坏时返回 null */
export function readConfiguredDataDir(): string | null {
  try {
    const file = getDataDirConfigPath()
    if (!fs.existsSync(file)) return null
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8'))
    const dir = typeof raw?.dataDir === 'string' ? raw.dataDir.trim() : ''
    return dir || null
  } catch (e) {
    console.warn('[paths] 读取自定义数据目录配置失败（使用默认位置）:', e)
    return null
  }
}

/** 写入用户自定义数据目录（原子替换，避免半写损坏） */
export function writeConfiguredDataDir(dir: string): void {
  const file = getDataDirConfigPath()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(
    tmp,
    JSON.stringify({ dataDir: path.resolve(dir), updatedAt: new Date().toISOString() }, null, 2),
    'utf-8',
  )
  fs.renameSync(tmp, file)
  console.log('[paths] 已记录自定义数据目录:', dir)
}

/** 清除自定义数据目录配置（下次启动回到默认位置） */
export function clearConfiguredDataDir(): void {
  try {
    fs.unlinkSync(getDataDirConfigPath())
  } catch {
    /* 配置不存在时忽略 */
  }
}

/**
 * 默认数据目录（不含用户自定义覆盖）。
 * - 打包模式：<安装路径>/data/；无写权限时回退 %APPDATA%\com.shanshian.ankecreator\data
 * - dev 模式：<项目根>/data/
 */
export function getDefaultDataDir(): string {
  if (app.isPackaged) {
    const installDataDir = path.join(path.dirname(process.execPath), 'data')
    if (isPathWritable(installDataDir)) return installDataDir
    return path.join(app.getPath('appData'), 'com.shanshian.ankecreator', 'data')
  }
  const appRoot = process.env.APP_ROOT || app.getAppPath()
  return path.join(appRoot, 'data')
}

/**
 * 数据根目录（#9：v3.2+ 扁平化）
 * - 若用户在设置页迁移过数据目录，优先使用配置中的路径
 * - 打包模式：<安装路径>/data/；无写权限时回退 %APPDATA%\com.shanshian.ankecreator\data
 * - dev 模式（未打包）：<项目根>/data/
 *
 * 回退策略：第一次调用时尝试检测路径是否可写，
 *   不可写时切换到 %APPDATA%，后续所有调用都走回退后的路径。
 */
export function getDataRoot(): string {
  if (_dataRoot) return _dataRoot
  // 冒烟/自动化测试可通过环境变量强制使用隔离数据目录
  const envDataDir = process.env.ANKE_DATA_DIR?.trim()
  if (envDataDir) {
    _dataRoot = path.resolve(envDataDir)
    try {
      if (!fs.existsSync(_dataRoot)) fs.mkdirSync(_dataRoot, { recursive: true })
    } catch (e) {
      console.error('[paths] 创建隔离数据目录失败:', e)
    }
    console.log('[paths] 数据目录：', _dataRoot, '(ANKE_DATA_DIR)')
    return _dataRoot
  }
  if (app.isPackaged) {
    const configured = readConfiguredDataDir()
    if (configured && isPathWritable(configured)) {
      _dataRoot = configured
      console.log('[paths] 数据目录：', _dataRoot, '(用户自定义)')
      return _dataRoot
    }
  }
  const defaultDir = getDefaultDataDir()
  if (app.isPackaged) {
    const installDataDir = path.join(path.dirname(process.execPath), 'data')
    _dataRootFallback = path.resolve(defaultDir) !== path.resolve(installDataDir)
    console.log('[paths] 数据目录：', defaultDir, _dataRootFallback ? '(回退 %APPDATA%)' : '(安装路径)')
  } else {
    console.log('[paths] 数据目录：', defaultDir, '(dev 模式)')
  }
  _dataRoot = defaultDir
  // 确保目录存在
  try {
    if (!fs.existsSync(_dataRoot)) {
      fs.mkdirSync(_dataRoot, { recursive: true })
    }
  } catch (e) {
    console.error('[paths] 创建数据目录失败:', e)
  }
  return _dataRoot
}

/**
 * 是否发生过回退（installDir 无写权限时回退到 %APPDATA%）
 * 用于在 main.ts 启动时给用户友好提示
 */
export function isDataRootFallback(): boolean {
  return _dataRootFallback
}

/**
 * 检测路径是否可写（不存在时尝试创建）
 */
function isPathWritable(p: string): boolean {
  try {
    if (!fs.existsSync(p)) {
      fs.mkdirSync(p, { recursive: true })
    }
    const probe = path.join(p, '.write-probe')
    fs.writeFileSync(probe, 'ok', 'utf-8')
    fs.unlinkSync(probe)
    return true
  } catch {
    return false
  }
}

/**
 * 数据目录（#9：v3.2+ 扁平化）。
 * 与 getDataRoot() 等价；保留函数名以避免破坏调用方。
 * 实际指向 <dataRoot>，即 <安装路径>/data/。
 */
export function getDataDir(): string {
  return getDataRoot()
}

/**
 * per-story 文件目录：<dataDir>/stories/
 */
export function getStoriesDir(): string {
  const dir = path.join(getDataDir(), 'stories')
  ensureDirWritable(dir)
  return dir
}

/**
 * 节正文侧车目录：<dataDir>/sections/
 *
 * 每个节一个 JSON 文件（<sectionId>.json），只存 content / bbcode / word_count。
 * 作品 bundle（stories/<storyId>.json）只保留元数据，避免每次自动保存都重写整份作品。
 */
export function getSectionsDir(): string {
  const dir = path.join(getDataDir(), 'sections')
  ensureDirWritable(dir)
  return dir
}

/**
 * 玩转盘数据文件：<dataDir>/wheels.json
 *
 * 全局单文件存储所有转盘方案和抽取历史（方案数量少，无需 per-file）
 * 包含 schemes 数组 + history 数组（最近 100 条抽取历史）
 */
export function getWheelsFile(): string {
  // 确保父目录存在且可写
  ensureDirWritable(getDataDir())
  return path.join(getDataDir(), 'wheels.json')
}

/**
 * 软删除作品目录：<dataDir>/stories/__trash/
 */
export function getTrashDir(): string {
  const dir = path.join(getStoriesDir(), '__trash')
  ensureDirWritable(dir)
  return dir
}

/**
 * 模板目录：<dataDir>/templates/
 */
export function getTemplatesDir(): string {
  const dir = path.join(getDataDir(), 'templates')
  ensureDirWritable(dir)
  return dir
}

/**
 * 本地图片目录：<dataDir>/images/
 * （自动创建目录 + 写入权限预检）
 */
export function getImagesDir(): string {
  const dir = path.join(getDataDir(), 'images')
  ensureDirWritable(dir)
  return dir
}

/**
 * 骰子音效目录
 * - 打包模式：<app.asar>/dist/sounds/（Vite 把 public/ 内容拷到 dist/）
 * - dev 模式：<projectRoot>/public/sounds/
 *
 * 音效为项目内置资源（用户提前放入 public/sounds/），只读扫描，不需要写入。
 */
export function getSoundsDir(): string {
  if (app.isPackaged) {
    // __dirname = <app.asar>/dist-electron/
    // Vite 构建把 public/sounds/ 拷贝到 dist/sounds/
    return path.join(__dirname, '..', 'dist', 'sounds')
  }
  return path.join(process.cwd(), 'public', 'sounds')
}

/**
 * 用户自定义骰子音效目录（可写）。
 * #9：与 images/ 同样在 data/ 目录下。
 */
export function getUserSoundsDir(): string {
  const dir = path.join(getDataDir(), 'sounds')
  ensureDirWritable(dir)
  return dir
}

/**
 * 写入权限预检：确保目录存在且可写
 * 失败时抛带可读提示的 Error（外层 try/catch 可弹错误框）
 */
function ensureDirWritable(dir: string): void {
  if (!fs.existsSync(dir)) {
    try {
      fs.mkdirSync(dir, { recursive: true })
    } catch (e) {
      throw new Error(
        `无法创建数据目录：${dir}\n` +
          `原因：${(e as any)?.message || e}\n\n` +
          `如安装路径无写权限，请重新安装到「文档」「D盘」等有写权限的位置。`,
      )
    }
  }
  // 写权限测试（用临时 .write-probe 文件）
  try {
    const probe = path.join(dir, '.write-probe')
    fs.writeFileSync(probe, 'ok', 'utf-8')
    fs.unlinkSync(probe)
  } catch (e) {
    throw new Error(
      `数据目录无写权限：${dir}\n` +
        `原因：${(e as any)?.message || e}\n\n` +
        `请检查目录权限或重新安装到有写权限的位置。`,
    )
  }
}

/**
 * 一次性自动迁移：打包模式下，把 %APPDATA%\com.shanshian.ankecreator\ 下的
 * data + images + sounds 复制到 <安装路径>/data/ 下。
 *
 * 触发条件（必须同时满足）：
 *   1. app.isPackaged（仅打包模式迁移，dev 模式不迁移）
 *   2. 新位置 <installPath>/data/ 下 stories 目录为空
 *   3. 旧位置 %APPDATA%\com.shanshian.ankecreator\ 存在数据
 */
/**
 * v31 入口：检查并迁移旧数据到新位置
 * - 调用 migrateFromAppData()  从 %APPDATA% 迁移
 * - 调用 migrateFromRegistry() 从注册表记录的旧版安装位置迁移
 * 每个子函数都自带幂等性（标记文件防重复迁移）
 */
export function migrateFromUserDataIfNeeded(): void {
  console.log('[paths] 检查是否需要迁移...')
  if (!app.isPackaged) {
    console.log('[paths] dev 模式，跳过迁移')
    return
  }

  try {
    migrateFromAppData()
  } catch (e) {
    console.error('[paths] migrateFromAppData 异常（继续）:', e)
  }

  try {
    migrateFromRegistry()
  } catch (e) {
    console.error('[paths] migrateFromRegistry 异常（继续）:', e)
  }
}

/**
 * v3.2 引入：把 %APPDATA%\<appId>\ 下的旧 data/images/sounds 迁移到 <installDir>/data/
 * v31 重命名（保留行为）：函数名从 migrateFromUserDataIfNeeded 改为 migrateFromAppData
 * 触发条件（仅打包模式）：
 */
function migrateFromAppData(): void {
  const newDataDir = getDataDir() // #9 扁平化后就是 <installDir>/data/
  const migrationFlag = path.join(newDataDir, '.migrated-from-appdata')

  // 已迁移过（标记文件存在）→ 跳过
  if (fs.existsSync(migrationFlag)) {
    console.log('[paths] 已迁移过 userData，跳过')
    return
  }

  // 新位置已有 per-story 数据 → 不覆盖
  try {
    if (
      fs.existsSync(newDataDir) &&
      fs.existsSync(path.join(newDataDir, 'stories')) &&
      fs.readdirSync(path.join(newDataDir, 'stories')).filter((f) => f.endsWith('.json')).length > 0
    ) {
      console.log('[paths] 新位置已有 per-story 数据，跳过迁移:', newDataDir)
      return
    }
  } catch {
    /* 目录读取失败则继续尝试迁移 */
  }

  // 计算旧位置：%APPDATA%\<appId>\
  const oldRoot = path.join(app.getPath('appData'), 'com.shanshian.ankecreator')
  const oldDataDirNew = path.join(oldRoot, 'data')
  const oldDataDirLegacy = path.join(oldRoot, 'AnkeCreatorData')
  const oldImagesDir = path.join(oldRoot, 'images')
  const oldSoundsDir = path.join(oldRoot, 'sounds')

  const oldDataDir = fs.existsSync(oldDataDirNew) ? oldDataDirNew : (fs.existsSync(oldDataDirLegacy) ? oldDataDirLegacy : null)

  if (!oldDataDir && !fs.existsSync(oldImagesDir) && !fs.existsSync(oldSoundsDir)) {
    console.log('[paths] 旧位置无数据，无需迁移')
    return
  }

  const startMs = Date.now()
  try {
    console.log('[paths] 开始复制 userData → <installDir>/data/')

    // 确保新位置父目录存在
    if (!fs.existsSync(newDataDir)) {
      fs.mkdirSync(newDataDir, { recursive: true })
    }

    // 递归复制 data（可能不存在）
    if (oldDataDir) {
      console.log('[paths] 复制:', oldDataDir, '→', newDataDir)
      fs.cpSync(oldDataDir, newDataDir, { recursive: true })
    }
    if (fs.existsSync(oldImagesDir)) {
      const newImagesDir = getImagesDir()
      console.log('[paths] 复制 images:', oldImagesDir, '→', newImagesDir)
      fs.cpSync(oldImagesDir, newImagesDir, { recursive: true })
    }
    if (fs.existsSync(oldSoundsDir)) {
      const newSoundsDir = getUserSoundsDir()
      console.log('[paths] 复制 sounds:', oldSoundsDir, '→', newSoundsDir)
      fs.cpSync(oldSoundsDir, newSoundsDir, { recursive: true })
    }

    // 写标记
    fs.writeFileSync(
      migrationFlag,
      JSON.stringify(
        {
          migratedAt: new Date().toISOString(),
          from: oldRoot,
          to: newDataDir,
          oldDataDir,
          oldImagesDir,
          oldSoundsDir,
          note: '删除此文件可重新触发迁移检查',
        },
        null,
        2,
      ),
      'utf-8',
    )

    const elapsed = Date.now() - startMs
    console.log(`[paths] userData 迁移完成，耗时 ${elapsed}ms`)
    console.log(`[paths] 迁移标记: ${migrationFlag}`)
    console.log('[paths] 旧数据保留在原位置作为备份，可在确认新位置正常后手动删除')
  } catch (e) {
    console.error('[paths] 复制失败（不写标记，下次启动重试）:', e)
  }
}

/**
 * v31 新增：从 Windows 注册表读旧版安装位置，复制 data 到 <installDir>/data/
 * 用于解决"升级到不同安装路径时数据丢失"问题
 * 触发条件：NSIS customInstall 阶段未复制成功（静默安装、NSIS 失败、用户没看提示等）
 * 触发场景：用户从 v3.2 升级到 v3.x 时，手动选了不同的安装路径
 */
function migrateFromRegistry(): void {
  if (process.platform !== 'win32') {
    // macOS / Linux 走 .app / 启动器，路径一致，不需要这个迁移
    return
  }

  const newDataDir = getDataDir()
  const migrationFlag = path.join(newDataDir, '.migrated-from-registry')

  // 已迁移过 → 跳过
  if (fs.existsSync(migrationFlag)) {
    console.log('[paths] 已迁移过 registry 旧位置，跳过')
    return
  }

  // 新位置已有 per-story 数据 → 跳过
  try {
    if (
      fs.existsSync(path.join(newDataDir, 'stories')) &&
      fs.readdirSync(path.join(newDataDir, 'stories')).filter((f) => f.endsWith('.json')).length > 0
    ) {
      console.log('[paths] 新位置已有数据，跳过 registry 迁移')
      fs.writeFileSync(
        migrationFlag,
        JSON.stringify({ skipped: true, at: new Date().toISOString() }),
        'utf-8',
      )
      return
    }
  } catch {
    /* 继续 */
  }

  // 从 Windows 注册表读旧版 InstallLocation
  // HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\<appId>\InstallLocation
  // 注意：安装/卸载时 NSIS 会写/删此键，所以这里读到的是「当前实际存在的注册表项」
  // 如果当前安装的新版刚好也写了这个键，那读到的就是新路径 → 无效，所以加 newDataDir 比较
  let oldInstallDir = ''
  try {
    const { execSync } = require('child_process')
    const appId = app.getName()
    const result = execSync(
      `reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${appId}" /v InstallLocation`,
      { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] },
    )
    const match = result.match(/InstallLocation\s+REG_SZ\s+(.+)/)
    if (match) oldInstallDir = match[1].trim()
  } catch (e) {
    console.log('[paths] 注册表无旧版记录或读取失败:', (e as Error).message?.split('\n')[0])
    return
  }

  if (!oldInstallDir) {
    console.log('[paths] 注册表无 InstallLocation，跳过')
    return
  }

  // 防御性：如果读到的就是新路径（升级后 NSIS 已写入新值），跳过
  if (path.resolve(oldInstallDir) === path.resolve(path.dirname(process.execPath))) {
    console.log('[paths] 注册表记录就是当前安装路径，跳过')
    return
  }

  if (!fs.existsSync(oldInstallDir)) {
    console.log('[paths] 注册表记录的旧版位置不存在:', oldInstallDir)
    return
  }

  const oldDataDir = path.join(oldInstallDir, 'data')
  if (!fs.existsSync(path.join(oldDataDir, 'stories'))) {
    console.log('[paths] 旧版位置无 data/stories，无需迁移:', oldDataDir)
    // 写标记，避免每次启动都读注册表
    fs.writeFileSync(
      migrationFlag,
      JSON.stringify({ skipped: true, at: new Date().toISOString(), reason: 'old-data-empty' }),
      'utf-8',
    )
    return
  }

  // 复制 data 目录
  try {
    const startMs = Date.now()
    console.log('[paths] 从注册表记录的旧版位置复制数据:', oldDataDir, '→', newDataDir)
    if (!fs.existsSync(newDataDir)) {
      fs.mkdirSync(newDataDir, { recursive: true })
    }
    fs.cpSync(oldDataDir, newDataDir, { recursive: true })

    fs.writeFileSync(
      migrationFlag,
      JSON.stringify(
        {
          migratedAt: new Date().toISOString(),
          from: oldDataDir,
          to: newDataDir,
          source: 'registry',
        },
        null,
        2,
      ),
      'utf-8',
    )

    const elapsed = Date.now() - startMs
    console.log(`[paths] registry 旧版数据迁移完成，耗时 ${elapsed}ms`)
    console.log('[paths] 旧位置保留作为备份')
  } catch (e) {
    console.error('[paths] registry 旧版数据迁移失败（不写标记，下次启动重试）:', e)
  }
}

/**
 * v3.2+ 数据扁平化迁移：把旧的 <installDir>/data/data/ 下的内容
 * 移动到 <installDir>/data/（即新位置），并删除空的 data/data/ 子目录。
 *
 * 触发条件（仅打包模式）：
 *   1. <installDir>/data/data/ 存在
 *   2. <installDir>/data/.migrated-data-flatten 标记文件不存在
 *   3. <installDir>/data/stories/ 下没有 per-story JSON（避免覆盖）
 *
 * 行为：
 *   - 把 <installDir>/data/data/* 整体合并到 <installDir>/data/
 *   - 合并完成后删除空的 data/data/
 *   - 写标记文件 <installDir>/data/.migrated-data-flatten
 *   - 失败时 console.error，下次启动重试
 */
export function migrateFlattenDataIfNeeded(): void {
  if (!app.isPackaged) return

  const newDataDir = getDataDir() // <installDir>/data/
  const oldNestedDir = path.join(newDataDir, 'data')
  const migrationFlag = path.join(newDataDir, '.migrated-data-flatten')

  if (fs.existsSync(migrationFlag)) return
  if (!fs.existsSync(oldNestedDir)) return

  // 安全检查：避免覆盖已有数据
  const storiesDir = path.join(newDataDir, 'stories')
  try {
    if (
      fs.existsSync(storiesDir) &&
      fs.readdirSync(storiesDir).filter((f) => f.endsWith('.json')).length > 0
    ) {
      console.log('[paths] 新位置已有 stories，跳过扁平化迁移')
      fs.writeFileSync(migrationFlag, JSON.stringify({ skipped: true, at: new Date().toISOString() }), 'utf-8')
      return
    }
  } catch {
    /* 继续尝试 */
  }

  console.log('[paths] 扁平化迁移开始:', oldNestedDir, '→', newDataDir)
  try {
    // 把 oldNestedDir 下的内容移动到 newDataDir
    const entries = fs.readdirSync(oldNestedDir, { withFileTypes: true })
    for (const entry of entries) {
      const from = path.join(oldNestedDir, entry.name)
      const to = path.join(newDataDir, entry.name)
      if (fs.existsSync(to)) {
        console.log('[paths] 已存在，跳过:', entry.name)
        continue
      }
      fs.cpSync(from, to, { recursive: true })
    }
    // 删除空 oldNestedDir
    try {
      fs.rmdirSync(oldNestedDir)
    } catch (e) {
      console.warn('[paths] 删除旧嵌套目录失败（可能是非空）:', e)
    }
    fs.writeFileSync(
      migrationFlag,
      JSON.stringify({ at: new Date().toISOString(), from: oldNestedDir, to: newDataDir }, null, 2),
      'utf-8',
    )
    console.log('[paths] 扁平化迁移完成')
  } catch (e) {
    console.error('[paths] 扁平化迁移失败（不写标记，下次启动重试）:', e)
  }
}
