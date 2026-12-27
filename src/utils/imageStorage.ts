// ============================================================
// 图片存储统一入口（Electron / Capacitor / Web 三端）
// - saveBase64Image(): base64 → 可持久化的 URL（绝不返回 base64）
// - toDisplaySrc(): 把已存储的 URL 转成当前平台可直接渲染的 src
// ============================================================

import { isCapacitor } from './platform';
import { Capacitor } from '@capacitor/core';

/**
 * 同步版：把 HTML 里 img 的 file:// 地址换成 Capacitor 可访问地址。
 * 用于阅读页等直接 dangerouslySetInnerHTML 渲染的场景（不能等异步）。
 */
export function rewriteImageSourcesSync(html: string): string {
  if (!html || !isCapacitor || !html.includes('file://')) return html;
  try {
    return html.replace(
      /(<img\b[^>]*\bsrc=")(file:\/\/[^"]+)(")/gi,
      (_m, pre: string, src: string, post: string) => pre + Capacitor.convertFileSrc(src) + post,
    );
  } catch {
    return html;
  }
}

/** mimeType → 扩展名 */
export function extFromMime(mime: string): string {
  const m = (mime || '').toLowerCase();
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg';
  if (m.includes('gif')) return 'gif';
  if (m.includes('webp')) return 'webp';
  if (m.includes('svg')) return 'svg';
  if (m.includes('bmp')) return 'bmp';
  return 'png';
}

function sanitizeName(name: string): string {
  const cleaned = (name || 'image')
    .replace(/[\\/:*?"<>|\r\n\t]/g, '_')
    .replace(/\s+/g, '_')
    .trim();
  return cleaned.slice(0, 80) || 'image';
}

/**
 * 把 base64 图片保存成正式存储，返回可引用的 URL。
 * - Electron：主进程写入 userData/images，返回 local://
 * - Capacitor：Filesystem 写入 Documents/images，返回 file:// 绝对路径
 * - 浏览器：返回 null（调用方需自行提示）
 */
export async function saveBase64Image(
  base64: string,
  mimeType: string,
  filenameHint: string,
): Promise<string | null> {
  const pure = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  if (!pure) return null;
  const ext = extFromMime(mimeType);
  const baseName = sanitizeName(filenameHint).replace(/\.[a-z0-9]+$/i, '');
  const filename = `${baseName}.${ext}`;

  // Electron
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (api?.saveImageLocal) {
    try {
      const res = await api.saveImageLocal({
        buffer: pure,
        filename,
        mimeType: mimeType || `image/${ext}`,
      });
      if (res?.ok && res.url) return res.url;
    } catch {
      // 落到下面的 Cap/Web 分支
    }
    return null;
  }

  // Capacitor
  if (isCapacitor) {
    try {
      const { Filesystem, Directory } = await import('@capacitor/filesystem');
      const path = `images/${Date.now()}_${filename}`;
      // 用 Directory.Data（应用私有目录）：Android 11+ 无需任何存储权限，写入必定成功
      const written = await Filesystem.writeFile({
        path,
        data: pure,
        directory: Directory.Data,
        recursive: true,
      });
      // 返回 file:// 绝对路径；渲染前用 toDisplaySrc() 转换
      return written.uri || null;
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * 把存储中的图片地址转成当前平台可直接渲染的 src。
 * - Web / Electron：原样返回
 * - Capacitor：file:// 与 local:// 通过 convertFileSrc 映射到本地 WebView 可访问地址
 */
export async function toDisplaySrc(src: string): Promise<string> {
  if (!src) return src;
  if (!isCapacitor) return src;
  if (/^(https?:|data:|blob:)/i.test(src)) return src;

  try {
    const { Capacitor } = await import('@capacitor/core');
    if (src.startsWith('file://')) return Capacitor.convertFileSrc(src);
    if (src.startsWith('local://')) {
      const rel = src.replace(/^local:\/\/\/?/, '');
      const { Filesystem, Directory } = await import('@capacitor/filesystem');
      const uri = await Filesystem.getUri({ path: `images/${rel}`, directory: Directory.Data });
      return Capacitor.convertFileSrc(uri.uri);
    }
  } catch {
    return src;
  }
  return src;
}
