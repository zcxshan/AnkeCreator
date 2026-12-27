// ============================================================
// NGA 站内图床上传：纯解析 / URL 拼接逻辑
//
// 无 Electron 依赖，便于单元测试。
// 上传流程（网页版同样流程）：
//   1) GET /post.php?action=new&fid=<fid> 取 __U.auth
//   2) POST <imgHost>/attach.php?__lib=upload&__act=attach 上传附件
//   3) 从响应中解析 mon_YYYYMM/DD/xxx.jpg 形式的站内图片路径
// ============================================================

/** 从发帖页 __U 对象中提取 auth 上传凭证 */
export function extractNgaAuthToken(html: string): string | null {
  const m = html.match(/"auth"\s*:\s*"([^"]+)"/)
  return m ? m[1] : null
}

/** 从上传响应中解析站内图片路径（去掉 ./ 前缀） */
export function extractNgaImagePath(text: string): string | null {
  const m = text.match(
    /(?:\.\/)?(mon_\d+\/\d+\/[A-Za-z0-9_-]+\.(?:jpg|jpeg|png|gif|webp))/i,
  )
  return m ? m[1] : null
}

export interface NgaAttachmentInfo {
  /** 附件标识，形如 aid~xxxx */
  attachment: string
  /** 32 位十六进制校验码 */
  checkCode: string
  /** 站内图片路径 mon_YYYYMM/DD/xxx.jpg */
  imagePath: string
}

/**
 * 解析 attach.php 的上传响应。
 *
 * NGA 返回形如：
 *   document.getElementById('vtfevgtrfeg0').src='./mon_202612/16/xxx.jpg?aid~xxx$<32hex>$'
 * 其中 `$` 分隔的参数依次为：附件标识、校验码、图片路径。
 * 只有把 attachment/checkCode 随帖子一起提交，图片才会真正可访问。
 */
export function parseNgaAttachmentResponse(text: string): NgaAttachmentInfo | null {
  let attachment = ''
  let checkCode = ''
  let imagePath = ''

  const jsMatch = text.match(
    /document\.getElementById\('vtfevgtrfeg\d+'\)\.src\s*=\s*([^;]+)/,
  )
  if (jsMatch) {
    const queryIdx = jsMatch[1].indexOf('?')
    if (queryIdx >= 0) {
      const param = jsMatch[1].slice(queryIdx + 1).split("'")[0]
      const parts = param.split('$')
      parts.forEach((part) => {
        const value = part.trim()
        if (!attachment && /^aid~/.test(value)) attachment = value
        else if (!checkCode && /^[0-9a-f]{32}$/i.test(value)) checkCode = value
        else if (!imagePath && /^\.?\/?mon_\d+\/\d+\//i.test(value)) {
          imagePath = value.replace(/^\.?\//, '')
        }
      })
    }
  }

  if (!attachment) {
    const aid = text.match(/(aid~[^\s'"$]+)/)
    attachment = aid ? aid[1] : ''
  }
  if (!checkCode) {
    const hex = text.match(/([0-9a-f]{32})/i)
    checkCode = hex ? hex[1] : ''
  }
  if (!imagePath) imagePath = extractNgaImagePath(text) ?? ''

  if (!attachment || !checkCode || !imagePath) return null
  return { attachment, checkCode, imagePath }
}

/**
 * 解析 attach.php 在 `lite=js` 下返回的 JS 对象字面量（实测格式）：
 *
 *   {data:{attachments:'fid~784~watermark~~aid~lsQ4-1hpq~ext~webp~...~thumb~24',
 *          attachments_check:'e481cb2d37780f74c6789f3202cdeb57',
 *          url:'mon_202612/17/lsQ4-1hpqK7ToS50-50.webp', ...}}
 *
 * attachments 必须**原样**回传给 post.php（含 `fid~<fid>~watermark~~` 前缀），
 * 只截取 `aid~...` 段或另取校验码都会触发 NGA 的 attach checksum error。
 */
export function parseNgaJsonAttachmentResponse(text: string): NgaAttachmentInfo | null {
  const pick = (key: string): string => {
    const m = text.match(new RegExp(`${key}\\s*:\\s*'([^']*)'`))
    return m ? m[1] : ''
  }
  const attachment = pick('attachments')
  const checkCode = pick('attachments_check')
  const imagePath = pick('url').replace(/^\.?\//, '')
  if (!attachment || !checkCode || !imagePath) return null
  return { attachment, checkCode, imagePath }
}

/** 拼接 NGA 图片 CDN 地址 */
export function buildNgaImageUrl(imagePath: string): string {
  const normalized = imagePath.replace(/^\.?\//, '')
  return `https://img.nga.cn/attachments/${normalized}`
}
