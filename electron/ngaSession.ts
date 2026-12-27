// ============================================================
// NGA 登录与回帖 IPC
//
// - nga:login     打开内嵌 NGA 登录窗口，登录成功后把 Cookie 字符串返回渲染层
// - nga:logout    清空内嵌登录窗口的会话数据
// - nga:reply     用当前 Cookie 在指定主题帖下回复（BBCode 正文）
// - nga:link:get  读取作品与 NGA 帖子的关联（<story>/nga.json）
// - nga:link:save 保存作品与 NGA 帖子的关联
//
// 登录窗使用独立持久化分区 persist:nga-login，与主窗口隔离；
// Cookie 只回传一次，由渲染层存入设置（与手动粘贴 Cookie 的旧路径兼容）。
// ============================================================

import { BrowserWindow, ipcMain, session } from 'electron'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { getDataDir } from './paths'
import { getStoryDir, assertSafeStoryId } from './data-core/storyPaths'
import { writeJsonAtomic, readJsonWithBak } from './data-core/atomicJson'
import { buildReplyBody, extractThreadIdentity, interpretReplyResponse } from './data-core/ngaReply'
import { buildNgaImageUrl, extractNgaAuthToken, parseNgaAttachmentResponse, parseNgaJsonAttachmentResponse } from './data-core/ngaUpload'

const NGA_LOGIN_PARTITION = 'persist:nga-login'
const NGA_LOGIN_URL = 'https://bbs.nga.cn/'
const DEFAULT_BASE_URL = 'https://bbs.nga.cn'
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

export interface NgaLoginResult {
  ok: boolean
  cookie?: string
  uid?: string
  error?: string
  cancelled?: boolean
}

export interface NgaReplyResult {
  ok: boolean
  pid?: string
  error?: string
}

export interface NgaUploadImageResult {
  ok: boolean
  /** NGA 站内图片地址（https://img.nga.cn/attachments/mon_...）
   *  注意：只有随帖子发布后该地址才可访问 */
  url?: string
  /** 附件标识（aid~xxx），发帖时必须随 attachments 字段提交 */
  attachment?: string
  /** 附件校验码（32 位十六进制） */
  checkCode?: string
  /** 站内图片路径 mon_YYYYMM/DD/xxx.jpg */
  imagePath?: string
  error?: string
}

/** 校验回帖域名，避免把 Cookie 发送到任意站点 */
function normalizeBaseUrl(raw?: string): string | null {
  if (!raw) return DEFAULT_BASE_URL
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:') return null
    const host = url.hostname.toLowerCase()
    const allowed = ['nga.cn', 'ngabbs.com', 'nga.178.com', 'nga.com']
    if (!allowed.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))) {
      return null
    }
    return url.origin
  } catch {
    return null
  }
}

function buildHeaders(baseUrl: string, cookie?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': USER_AGENT,
    Accept:
      'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    Referer: `${baseUrl}/`,
  }
  if (cookie?.trim()) headers.Cookie = cookie.trim()
  return headers
}

/** NGA 经典页面多为 GBK，按响应 charset 解码，避免错误提示乱码 */
async function readResponseText(res: Response): Promise<string> {
  const contentType = res.headers.get('content-type') || ''
  const charset = contentType.match(/charset=([a-zA-Z0-9_-]+)/i)?.[1]?.toLowerCase()
  const buffer = await res.arrayBuffer()
  const decodeUtf8 = () => new TextDecoder('utf-8').decode(buffer)
  const label = charset && charset !== 'utf-8' ? charset : 'gbk'
  try {
    return new TextDecoder(label).decode(buffer)
  } catch {
    return decodeUtf8()
  }
}

function storyNgaPath(storyId: string): string {
  return path.join(getStoryDir(getDataDir(), assertSafeStoryId(storyId)), 'nga.json')
}

// ------------------------------------------------------------
// NGA 站内图片上传（附件直传）
// 解析与 URL 拼接逻辑在 ./data-core/ngaUpload.ts（纯函数，可单测）
// ------------------------------------------------------------
const NGA_IMAGE_HOSTS = ['https://img8.nga.cn', 'https://img.nga.cn']
/** 默认上传到安科版（tid=48119302 所在版块） */
const DEFAULT_UPLOAD_FID = '784'

/** 打开内嵌 NGA 登录窗口，等待 ngaPassportUid/Cid 出现 */
async function loginWithWindow(parent: BrowserWindow | null): Promise<NgaLoginResult> {
  const loginSession = session.fromPartition(NGA_LOGIN_PARTITION)
  const win = new BrowserWindow({
    width: 940,
    height: 760,
    title: '登录 NGA',
    parent: parent ?? undefined,
    modal: !!parent,
    autoHideMenuBar: true,
    webPreferences: {
      partition: NGA_LOGIN_PARTITION,
      nodeIntegration: false,
      contextIsolation: true,
    },
  })
  win.removeMenu()

  return await new Promise<NgaLoginResult>((resolve) => {
    let settled = false
    let timer: NodeJS.Timeout | null = null

    const finish = (result: NgaLoginResult) => {
      if (settled) return
      settled = true
      if (timer) clearInterval(timer)
      resolve(result)
      if (!win.isDestroyed()) win.close()
    }

    const checkCookies = async () => {
      try {
        const cookies = await loginSession.cookies.get({ url: NGA_LOGIN_URL })
        const uid = cookies.find((c) => c.name === 'ngaPassportUid')?.value
        const cid = cookies.find((c) => c.name === 'ngaPassportCid')?.value
        if (!uid || !cid) return
        const cookie = cookies.map((c) => `${c.name}=${c.value}`).join('; ')
        finish({ ok: true, cookie, uid })
      } catch (e) {
        finish({ ok: false, error: `读取登录 Cookie 失败：${(e as Error).message}` })
      }
    }

    win.webContents.on('did-navigate', () => void checkCookies())
    win.webContents.on('did-finish-load', () => void checkCookies())
    timer = setInterval(() => void checkCookies(), 1200)

    win.on('closed', () => {
      if (!settled) finish({ ok: false, cancelled: true })
    })

    setTimeout(() => finish({ ok: false, error: '登录超时，请重试' }), 5 * 60 * 1000)

    void win.loadURL(NGA_LOGIN_URL)
  })
}

/** 注册 NGA 登录 / 回帖 / 作品关联相关 IPC */
export function registerNgaSessionIpc(): void {
  ipcMain.handle('nga:login', async (event) => {
    const parent = BrowserWindow.fromWebContents(event.sender)
    return await loginWithWindow(parent)
  })

  ipcMain.handle('nga:logout', async () => {
    await session.fromPartition(NGA_LOGIN_PARTITION).clearStorageData()
    return { ok: true }
  })

  ipcMain.handle(
    'nga:reply',
    async (
      _event,
      payload: {
        baseUrl?: string
        tid: string
        fid?: string
        content: string
        cookie?: string
        /** 已上传附件：随回复一起提交后图片才可访问 */
        attachments?: Array<{ attachment: string; checkCode: string }>
      },
    ): Promise<NgaReplyResult> => {
      const baseUrl = normalizeBaseUrl(payload?.baseUrl)
      if (!baseUrl) return { ok: false, error: '仅支持向 NGA 官方域名发送' }
      if (!payload?.tid?.trim()) return { ok: false, error: '缺少主题帖 tid' }
      if (!payload.content?.trim()) return { ok: false, error: '正文为空，未发送' }
      if (!payload.cookie?.trim()) return { ok: false, error: '未登录 NGA，请先登录' }

      try {
        const tid = encodeURIComponent(payload.tid)
        let fid = payload.fid?.trim()

        // 没有 fid 时从主题页提取（新版回复页的 __U 里也带 fid）
        if (!fid) {
          const pageRes = await fetch(`${baseUrl}/read.php?tid=${tid}`, {
            headers: buildHeaders(baseUrl, payload.cookie),
          })
          const pageHtml = await readResponseText(pageRes)
          if (pageRes.status === 403 || /需要登录|请先登录|您需要登录/.test(pageHtml)) {
            return { ok: false, error: 'NGA 登录态已失效，请重新登录后再发送' }
          }
          fid = extractThreadIdentity(pageHtml).fid
        }
        if (!fid) {
          return { ok: false, error: '无法识别 NGA 版块 ID（fid），请重新关联帖子链接后再发送' }
        }

        const replyReferer = `${baseUrl}/post.php?action=reply&tid=${tid}&fid=${encodeURIComponent(fid)}`
        const postRes = await fetch(`${baseUrl}/post.php`, {
          method: 'POST',
          redirect: 'manual',
          headers: {
            ...buildHeaders(baseUrl, payload.cookie),
            'Content-Type': 'application/x-www-form-urlencoded',
            Origin: baseUrl,
            Referer: replyReferer,
          },
          body: buildReplyBody({
            tid: payload.tid,
            fid,
            content: payload.content,
            attachments: payload.attachments,
          }),
        })
        const postHtml = await readResponseText(postRes)
        const result = interpretReplyResponse(
          postRes.status,
          postHtml,
          postRes.headers.get('location') ?? undefined,
        )
        // 诊断日志：回帖失败时记录状态与响应片段（不含 Cookie）
        if (!result.ok) {
          try {
            fs.appendFileSync(
              path.join(getDataDir(), 'nga-upload-debug.log'),
              `[${new Date().toISOString()}] reply status=${postRes.status} attachments=${payload.attachments?.length ?? 0} error=${result.error ?? ''}\n` +
                `---response---\n${postHtml.slice(0, 3000)}\n---\n`,
            )
          } catch {
            // 日志失败不影响返回
          }
        }
        return result
      } catch (e) {
        return { ok: false, error: `发送失败：${(e as Error).message}` }
      }
    },
  )

  // 上传本地图片到 NGA 站内图床，返回可用的图片 URL
  ipcMain.handle(
    'nga:uploadImage',
    async (
      _event,
      payload: {
        cookie?: string
        fid?: string
        /** 目标主题 tid；提供时从回复页获取 auth（与最终发帖动作一致） */
        tid?: string
        fileName?: string
        mimeType?: string
        buffer?: string
        /** 是否加水印；默认无水印 */
        watermark?: boolean
      },
    ): Promise<NgaUploadImageResult> => {
      if (!payload?.cookie?.trim()) return { ok: false, error: '未登录 NGA，请先登录后再上传' }
      if (!payload?.buffer) return { ok: false, error: '缺少图片数据' }

      const cookie = payload.cookie.trim()
      let fid = (payload.fid || DEFAULT_UPLOAD_FID).trim()
      const tid = payload.tid?.trim()
      const fileName = payload.fileName?.trim() || `image_${Date.now()}.png`
      const mimeType = payload.mimeType?.trim() || 'image/png'
      const baseUrl = DEFAULT_BASE_URL

      try {
        // 1) 取 auth 凭证：回帖上传必须用「回复页」的 auth（与页面内粘贴上传一致），
        //    拿不到再退回发帖页（对应「新建主题」上传）
        let auth = ''
        if (tid) {
          try {
            const replyRes = await fetch(
              `${baseUrl}/post.php?action=reply&tid=${encodeURIComponent(tid)}&fid=${encodeURIComponent(fid)}`,
              { headers: buildHeaders(baseUrl, cookie) },
            )
            const replyHtml = await readResponseText(replyRes)
            if (/需要登录|请先登录|您需要登录/.test(replyHtml)) {
              return { ok: false, error: 'NGA 登录态已失效，请重新登录后再试' }
            }
            const identity = extractThreadIdentity(replyHtml)
            if (identity.fid) fid = identity.fid
            // 优先用完整的大写/符号混合 auth，identity.auth 只兜底（其正则不含 - _ 等字符）
            auth = extractNgaAuthToken(replyHtml) || identity.auth || ''
          } catch {
            // 忽略，继续退回发帖页
          }
        }
        if (!auth) {
          const pageRes = await fetch(
            `${baseUrl}/post.php?action=new&fid=${encodeURIComponent(fid)}`,
            { headers: buildHeaders(baseUrl, cookie) },
          )
          const pageHtml = await readResponseText(pageRes)
          if (/需要登录|请先登录|您需要登录/.test(pageHtml)) {
            return { ok: false, error: 'NGA 登录态已失效，请重新登录后再试' }
          }
          auth = extractNgaAuthToken(pageHtml) || ''
        }
        if (!auth) {
          return { ok: false, error: '无法获取 NGA 上传凭证（auth），请确认已登录且对应版块可访问' }
        }

        // 2) 上传附件（主图床不可用时自动换备用域名重试一次）
        const bytes = new Uint8Array(Buffer.from(payload.buffer, 'base64'))
        let lastError = ''
        for (const host of NGA_IMAGE_HOSTS) {
          const form = new FormData()
          form.append('v2', '1')
          form.append('func', 'upload')
          form.append('fid', fid)
          form.append('auth', auth)
          form.append('attachment_file1_dscp', '')
          // 与网页版一致：文件名按 URL 编码后提交
          form.append('attachment_file1_url_utf8_name', encodeURIComponent(fileName))
          form.append('origin_domain', 'bbs.nga.cn')
          // 自动缩图（NGA 限制 4M，不压缩容易上传失败）
          form.append('attachment_file1_auto_size', '')
          // 水印位置：空 = 无水印；默认右下（NGA 最终仍会遵循账号上传设置）
          form.append('attachment_file1_watermark', payload.watermark ? 'br' : '')
          form.append('attachment_file1_img', '1')
          // 回复页上传会带缩略图参数，缺失时服务端可能不登记附件缩略信息
          form.append('attachment_file1_thumb', '1')
          form.append('noprefix', '')
          form.append('attachment_file1', new Blob([bytes], { type: mimeType }), fileName)

          const uploadRes = await fetch(`${host}/attach.php?__lib=upload&__act=attach&lite=js`, {
            method: 'POST',
            headers: {
              'User-Agent': USER_AGENT,
              Accept: '*/*',
              Referer: tid
                ? `${baseUrl}/post.php?action=reply&tid=${encodeURIComponent(tid)}&fid=${encodeURIComponent(fid)}`
                : `${baseUrl}/post.php?action=new&fid=${encodeURIComponent(fid)}`,
              Origin: baseUrl,
              Cookie: cookie,
            },
            body: form,
          })
          const text = await readResponseText(uploadRes)
          // lite=js 下返回 JS 对象（attachments / attachments_check / url 字段最完整），旧格式再兜底
          const jsonInfo = parseNgaJsonAttachmentResponse(text)
          const info = jsonInfo ?? parseNgaAttachmentResponse(text)
          // 诊断日志：记录解析结果（不包含 Cookie）
          try {
            const logLine =
              `[${new Date().toISOString()}] status=${uploadRes.status} parse=${info ? 'ok' : 'fail'}` +
              `${jsonInfo ? '(json)' : ''} host=${host}\n` +
              `attachment=${info?.attachment ?? ''} check=${info?.checkCode ?? ''} path=${info?.imagePath ?? ''}\n` +
              (info ? '' : `---response---\n${text.slice(0, 3000)}\n`) +
              '---\n'
            fs.appendFileSync(path.join(getDataDir(), 'nga-upload-debug.log'), logLine)
          } catch {
            // 日志失败不影响上传
          }
          if (uploadRes.ok && info) {
            return {
              ok: true,
              url: buildNgaImageUrl(info.imagePath),
              attachment: info.attachment,
              checkCode: info.checkCode,
              imagePath: info.imagePath,
            }
          }
          lastError = uploadRes.ok
            ? '未能解析 NGA 附件响应（缺少附件标识或校验码）'
            : `NGA 返回 HTTP ${uploadRes.status}`
          if (uploadRes.ok) {
            // 留下响应片段便于排查接口变更
            console.warn('[nga:uploadImage] 响应无法解析：', text.slice(0, 500))
          }
        }
        return { ok: false, error: lastError || 'NGA 图片上传失败' }
      } catch (e) {
        return { ok: false, error: `NGA 图片上传失败：${(e as Error).message}` }
      }
    },
  )

  ipcMain.handle('nga:link:get', async (_event, storyId: string) => {
    try {
      const file = storyNgaPath(storyId)
      if (!fs.existsSync(file)) return { ok: true, link: null }
      return { ok: true, link: readJsonWithBak(file).value }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  })

  ipcMain.handle('nga:link:save', async (_event, storyId: string, link: unknown) => {
    try {
      const file = storyNgaPath(storyId)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      writeJsonAtomic(file, link, 1)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  })
}
