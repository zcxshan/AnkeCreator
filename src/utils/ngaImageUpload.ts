// ============================================================
// NGA 站内图床上传（渲染层入口）
//
// - 仅桌面端可用：CORS 限制下浏览器 / Android WebView 无法直接请求 NGA 附件接口，
//   桌面端通过主进程 IPC（携带设置里的 NGA Cookie）完成上传
// - 未登录（设置中无 NGA Cookie）时直接返回可读错误，由调用方提示
// - 成功返回 https://img.nga.cn/attachments/mon_... 形式的站内图片地址
// - 支持按 NGA 页面的「默认转 webp / 保持原格式」选项在上传前本地转码
// ============================================================

import {
  useSettingStore,
  DEFAULT_NGA_UPLOAD_THREAD_URL,
  NGA_UPLOAD_INTERVAL_MIN_SEC,
  NGA_UPLOAD_INTERVAL_MAX_SEC,
  NGA_UPLOAD_INTERVAL_DEFAULT_SEC,
  clampNgaUploadIntervalSec,
} from '../store/settingStore';

export {
  DEFAULT_NGA_UPLOAD_THREAD_URL,
  NGA_UPLOAD_INTERVAL_MIN_SEC,
  NGA_UPLOAD_INTERVAL_MAX_SEC,
  NGA_UPLOAD_INTERVAL_DEFAULT_SEC,
  clampNgaUploadIntervalSec,
};

/** 默认上传到安科版（与收集安价常用版块一致） */
export const NGA_UPLOAD_DEFAULT_FID = '784';

/** 默认间隔（毫秒），实际等待时间读取设置中的 ngaUploadIntervalSec */
export const NGA_UPLOAD_MIN_INTERVAL_MS = NGA_UPLOAD_INTERVAL_DEFAULT_SEC * 1000;

export interface NgaImageUploadResult {
  ok: boolean
  url?: string
  /** 附件标识：随帖子发布时提交，图片才会真正可访问 */
  attachment?: string
  /** 附件校验码（32 位十六进制） */
  checkCode?: string
  /** 站内图片路径 mon_YYYYMM/DD/xxx.jpg */
  imagePath?: string
  error?: string
}

export interface NgaUploadedImage {
  fileName: string
  attachment: string
  checkCode: string
  imagePath: string
}

export interface NgaUploadOptions {
  /** 目标版块 ID；不传则从设置里的帖子 URL 解析 */
  fid?: string
  /** 目标主题 tid；提供时从回复页获取上传凭证 */
  tid?: string
  /** 是否加水印（默认跟随设置，false = 默认无水印） */
  watermark?: boolean
  /** 是否在上传前转 webp（默认跟随设置，true = 默认转 webp） */
  convertWebp?: boolean
}

/** 当前是否已配置 NGA 登录态 */
export function hasNgaLogin(): boolean {
  return !!useSettingStore.getState().ngaCookies?.trim();
}

/**
 * 从帖子 URL 中解析主题 tid。
 * 解析不到时返回空字符串。
 */
export function parseNgaThreadTid(threadUrl: string): string {
  const s = (threadUrl || '').trim()
  const m = s.match(/[?&]tid=(\d+)/i)
  return m ? m[1] : ''
}

/**
 * 从帖子 URL 中解析上传版块 fid（_ff=784 / fid=784）。
 * 解析不到时返回空字符串（由主进程从回复页自动识别）。
 */
export function parseNgaThreadFid(
  threadUrl: string,
  fallback: string = '',
): string {
  const s = (threadUrl || '').trim()
  const m = s.match(/[?&]_ff=(-?\d+)/i) || s.match(/[?&]fid=(-?\d+)/i)
  return m ? m[1] : fallback
}

export function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fileToBase64(file: File | Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result || '');
      const idx = s.indexOf('base64,');
      resolve(idx >= 0 ? s.slice(idx + 7) : s);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** 把图片文件转成 webp（已在 webp 或环境不支持时返回原文件） */
export async function convertImageToWebp(
  file: File,
  quality = 0.9,
): Promise<File> {
  if (file.type === 'image/webp') return file;
  if (typeof document === 'undefined' || typeof createImageBitmap === 'undefined') {
    return file;
  }
  try {
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close?.();
      return file;
    }
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close?.();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/webp', quality),
    );
    if (!blob) return file;
    const base = file.name.replace(/\.[^./\\]+$/, '') || 'image';
    return new File([blob], `${base}.webp`, { type: 'image/webp' });
  } catch {
    return file;
  }
}

/**
 * 把资源库里的 local:// 图片读成 File（桌面端走 IPC 读盘）。
 * 读取失败返回 null。
 */
export async function readLocalImageFile(
  localUrl: string,
  filename: string,
): Promise<File | null> {
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (!api?.readAsDataUrl) return null;
  try {
    const res = await api.readAsDataUrl(localUrl);
    if (!res?.ok || !res.dataUrl) return null;
    const blob = await (await fetch(res.dataUrl)).blob();
    const mime = blob.type || 'image/png';
    const extFromUrl = localUrl.split('.').pop() || '';
    const name = /\.[^./\\]+$/.test(filename)
      ? filename
      : `${filename}.${extFromUrl || (mime.split('/')[1] || 'png')}`;
    return new File([blob], name, { type: mime });
  } catch {
    return null;
  }
}

/**
 * 把本地图片上传到 NGA 站内图床。
 * 注意：返回的 URL 只有随帖子发布后才可访问，需再调用 publishImagesToThread。
 * @param file 本地图片文件
 * @param opts fid / tid / 水印 / webp 选项
 */
export async function uploadImageToNga(
  file: File,
  opts: NgaUploadOptions = {},
): Promise<NgaImageUploadResult> {
  const state = useSettingStore.getState();
  const cookie = state.ngaCookies?.trim();
  if (!cookie) {
    return { ok: false, error: '未登录 NGA：请先到「设置 → NGA 登录态」完成登录' };
  }
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (!api?.ngaUploadImage) {
    return { ok: false, error: 'NGA 图床上传仅支持桌面版；安卓端可先用「本地上传」保存到设备' };
  }
  const threadUrl = state.ngaUploadThreadUrl;
  const tid = opts.tid || parseNgaThreadTid(threadUrl);
  const fid = opts.fid ?? parseNgaThreadFid(threadUrl);
  const watermark = opts.watermark ?? state.ngaUploadWatermark;
  const convertWebp = opts.convertWebp ?? state.ngaUploadConvertWebp;
  try {
    const target = convertWebp ? await convertImageToWebp(file) : file;
    const buffer = await fileToBase64(target);
    const res = await api.ngaUploadImage({
      cookie,
      fid: fid || undefined,
      tid: tid || undefined,
      fileName: target.name || `image_${Date.now()}.png`,
      mimeType: target.type || 'image/png',
      buffer,
      watermark,
    });
    if (res?.ok && res.attachment && res.checkCode && res.imagePath) {
      return {
        ok: true,
        url: res.url,
        attachment: res.attachment,
        checkCode: res.checkCode,
        imagePath: res.imagePath,
      };
    }
    return { ok: false, error: res?.error || 'NGA 上传失败' };
  } catch (e) {
    return { ok: false, error: (e as Error)?.message || 'NGA 上传失败' };
  }
}

export interface PublishImagesResult {
  ok: boolean
  pid?: string
  error?: string
}

/**
 * 构造图床回复正文。
 * 格式（用户在帖子里直接可读、可复制）：
 *   以下是上传的图片：
 *   图片名称:https://img.nga.cn/attachments/mon_.../xxx.webp
 * （每对「名称:url」后仅换行，不加逗号）
 */
export function buildImageReplyContent(
  images: Array<{ fileName: string; imagePath: string; url?: string }>,
): string {
  const lines = ['以下是上传的图片：']
  for (const img of images) {
    const url =
      img.url ||
      `https://img.nga.cn/attachments/${img.imagePath.replace(/^\.?\//, '')}`
    lines.push(`${img.fileName || '未命名'}:${url}`)
  }
  return lines.join('\n')
}

/**
 * 把已上传的附件以一条回复的形式发布到图床帖子。
 * NGA 的附件只有在帖子发布后才会生成可访问的图片链接。
 */
export async function publishImagesToThread(
  images: NgaUploadedImage[],
  opts: { threadUrl?: string; extraText?: string } = {},
): Promise<PublishImagesResult> {
  const state = useSettingStore.getState();
  const cookie = state.ngaCookies?.trim();
  if (!cookie) {
    return { ok: false, error: '未登录 NGA：请先到「设置 → NGA 登录态」完成登录' };
  }
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (!api?.ngaReply) {
    return { ok: false, error: 'NGA 图床上传仅支持桌面版' };
  }
  const threadUrl = opts.threadUrl || state.ngaUploadThreadUrl;
  const tid = parseNgaThreadTid(threadUrl);
  if (!tid) {
    return { ok: false, error: '图床帖子链接无效：缺少 tid，请在 NGA 图床面板更换帖子链接' };
  }
  if (images.length === 0) {
    return { ok: false, error: '没有可发布的图片' };
  }
  const fid = parseNgaThreadFid(threadUrl);
  const content = buildImageReplyContent(images);
  const lines = opts.extraText?.trim() ? [content, opts.extraText.trim()] : [content];
  try {
    const res = await api.ngaReply({
      tid,
      fid: fid || undefined,
      content: lines.join('\n'),
      cookie,
      attachments: images.map((img) => ({
        attachment: img.attachment,
        checkCode: img.checkCode,
      })),
    });
    if (res?.ok) return { ok: true, pid: res.pid };
    return { ok: false, error: res?.error || '发布图片回复失败' };
  } catch (e) {
    return { ok: false, error: (e as Error)?.message || '发布图片回复失败' };
  }
}
