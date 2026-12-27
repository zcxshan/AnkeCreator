// ============================================================
// 节内容导出为图片（从 EditorPage 抽出）
// 策略（v3：默认只导出一张图）：
//  1) 单图高度 ≤ TARGET_CHUNK_HEIGHT：一次导出为一张图
//  2) 超过：先通过 confirmSplit 询问用户——「改为多张图全部导出」或「取消」
//     确认后才按顶层子节点拆分为多张（子节点本身过高时递归再拆）
//  3) 像素比按画布上限动态计算（最多 2x，最低 1x）
//  4) 每张图失败时自动降级到 1x 重试；仍失败才计入失败数
//  5) 跨域图片用占位图兜底，避免整张导出失败
// 只负责 DOM → PNG → 保存/分享，提示文案以结果对象返回，由页面统一 toast。
// ============================================================

import { toPng } from 'html-to-image';
import { isCapacitor } from './platform';

/** 单张图片的理想最大高度（CSS px）。超过则拆分，保证清晰度与画布不超限。 */
const TARGET_CHUNK_HEIGHT = 6000;
/** 浏览器/WebView 画布单边上限（通常 16384），留一点余量。 */
const MAX_CANVAS_DIM = 16000;
/** 单张图片最大像素比（2x 已足够清晰，再高只会拖慢导出） */
const MAX_PIXEL_RATIO = 2;
/** 离屏导出容器的标记属性（用于渲染时重置为正常文档流定位） */
const EXPORT_OFFSCREEN_ATTR = 'data-export-offscreen';
/** 仅用于提示文案：超过这个字数会提示"内容很多，将拆分为多张" */
const LARGE_CONTENT_CHARS = 20000;
/** 多张图片之间的下载间隔，避免浏览器拦截连续下载 */
const CHUNK_DOWNLOAD_INTERVAL = 200;

/** 跨域/加载失败图片的占位图（1x1 透明底 + 浅灰方块，转 PNG 时不会报错） */
const IMAGE_PLACEHOLDER =
  'data:image/svg+xml;charset=utf-8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#f1f1f1"/><text x="160" y="96" text-anchor="middle" font-size="14" fill="#999">图片未能加载</text></svg>',
  );

export interface SectionImageExportResult {
  type: 'success' | 'info' | 'error';
  message: string;
  duration?: number;
}

export interface SectionImageExportOptions {
  /** 节标题，用于生成文件名 */
  title: string;
  /** 导出进度回调（已完成的张数 / 总张数） */
  onProgress?: (done: number, total: number) => void;
  /**
   * 节内容过长、必须拆分为多张图片时询问用户：
   * 返回 true = 改为多张全部导出；false = 取消本次导出。
   */
  confirmSplit?: (info: { chunks: number; chars: number }) => boolean | Promise<boolean>;
}

/** 为空内容快速失败 */
function isEmptyHtml(el: HTMLElement): boolean {
  const html = el.innerHTML;
  return !html.trim() || html === '<br>';
}

/** 文件名清洗：去掉 Windows / Android 非法字符 */
function sanitizeFilename(name: string): string {
  const cleaned = (name || '当前节')
    .replace(/[\\/:*?"<>|\r\n\t]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, 60) || '当前节';
}

/** 根据内容尺寸计算安全的像素比（1x ~ 2x） */
function computePixelRatio(width: number, height: number): number {
  if (width <= 0 || height <= 0) return MAX_PIXEL_RATIO;
  const byWidth = MAX_CANVAS_DIM / width;
  const byHeight = MAX_CANVAS_DIM / height;
  const ratio = Math.min(MAX_PIXEL_RATIO, byWidth, byHeight);
  return Math.max(1, Math.floor(ratio * 100) / 100);
}

/** 从任意异常中提取可读信息：html-to-image 在图片/SVG 加载失败时会 reject 一个 Event 对象 */
function errorText(err: unknown): string {
  if (typeof Event !== 'undefined' && err instanceof Event) {
    return `图片或样式渲染中断（${err.type || 'event'} 事件）`;
  }
  if (err && typeof err === 'object') {
    const anyErr = err as { message?: string; type?: string };
    if (typeof anyErr.message === 'string' && anyErr.message) return anyErr.message;
    if (typeof anyErr.type === 'string') return `图片或样式渲染中断（${anyErr.type} 事件）`;
  }
  const raw = String(err ?? '');
  if (raw === '[object Event]' || raw === '[object Object]') return '图片或样式渲染中断';
  return raw;
}

function classifyError(err: unknown, ctx?: { totalChars?: number }): string {
  const msg = errorText(err);
  const lower = msg.toLowerCase();
  // 1. Canvas 尺寸超限
  if (
    (lower.includes('canvas') &&
      (lower.includes('size') || lower.includes('limit') || lower.includes('exceed'))) ||
    lower.includes('maximum') ||
    lower.includes('too large')
  ) {
    return '导出失败：画布尺寸超限\n\n内容过长导致画布超过浏览器上限（通常 16384 像素）。\n\n建议：\n1) 把这一节拆分成多个小节\n2) 减少超大尺寸图片（>2000px 宽）\n3) 移除复杂样式（如 backdrop-filter）';
  }
  // 2. 跨域 / CORS 图片加载失败
  if (lower.includes('tainted') || lower.includes('cross-origin') || lower.includes('cors')) {
    return '导出失败：图片跨域加载失败\n\n编辑器中包含跨域图片，被浏览器安全策略阻止。\n\n请：\n1) 把图片下载到本地后重新插入\n2) 或使用同源图片';
  }
  // 3. 不支持的颜色函数（oklch/lab）
  if (lower.includes('oklch') || lower.includes('oklab') || lower.includes('color(')) {
    return '导出失败：样式不兼容\n\n检测到不兼容的颜色函数（如 oklch / lab）。\n\n建议：把颜色改为传统 #hex 或 rgb() 格式';
  }
  // 4. 节点过多 / 内存不足
  if (lower.includes('node') || lower.includes('too many') || lower.includes('memory')) {
    return '导出失败：内容过大\n\nDOM 节点过多或内存不足。\n\n建议：\n1) 把这一节拆分成多个小节\n2) 减少嵌入的骰子卡 / 图片块\n3) 删除过时的隐藏内容';
  }
  // 5. 字体加载失败
  if (lower.includes('font') || lower.includes('typeface')) {
    return '导出失败：字体加载失败\n\n自定义字体未加载完。\n\n建议：等待字体加载完成后再试一次';
  }
  // 6. CSP / 安全策略
  if (lower.includes('unsafe') || lower.includes('security') || lower.includes('unsafe-eval')) {
    return '导出失败：样式触发安全策略\n\n包含 unsafe-eval 或其他被 CSP 拦截的样式。';
  }
  // 7. SVG / XML 转换失败
  if (lower.includes('svg') || lower.includes('xml')) {
    return '导出失败：SVG 转换失败\n\n包含复杂的 SVG 内容无法转为 PNG。';
  }
  // 8. 通用失败
  if (msg) {
    return `导出失败：${msg}\n\n可能原因：\n1) 复杂样式（filter / backdrop-filter）\n2) 跨域图片\n3) 内存不足\n\n建议：拆分节、简化样式、移除跨域图片后重试`;
  }
  return '导出失败：未知错误\n\n可能是样式不兼容或浏览器内存不足。\n\n建议：\n1) 把这一节拆分成多个小节\n2) 简化样式（去掉 filter、backdrop-filter）\n3) 移除跨域图片';
}

/** 创建 off-screen 容器（与原容器样式一致） */
function createOffscreenContainer(template: HTMLElement): HTMLElement {
  const div = document.createElement('div');
  const cs = getComputedStyle(template);
  div.style.cssText = `
    position: fixed;
    top: -99999px;
    left: -99999px;
    width: ${template.clientWidth}px;
    background: ${cs.backgroundColor};
    color: ${cs.color};
    font-family: ${cs.fontFamily};
    font-size: ${cs.fontSize};
    line-height: ${cs.lineHeight};
    padding: ${cs.padding};
    box-sizing: border-box;
  `;
  // 标记为导出用离屏容器：渲染时需重置 position/top/left，
  // 否则 html-to-image 会把 position:fixed + 负坐标一起克隆进 SVG，内容被画到画布外 → 全白图
  div.setAttribute(EXPORT_OFFSCREEN_ATTR, '1');
  document.body.appendChild(div);
  return div;
}

function measureHeight(node: HTMLElement): number {
  const rect = node.getBoundingClientRect();
  const cs = getComputedStyle(node);
  const margin = parseFloat(cs.marginTop || '0') + parseFloat(cs.marginBottom || '0');
  return rect.height + margin;
}

/**
 * 把节点拆成若干块，每块高度尽量不超过 maxHeight。
 * - 单个子节点过高时递归拆它的子节点（避免"一个大图整节导不出"）
 * - 实在无法再拆（如单张大图）则单独成块，由导出阶段降级像素比处理
 */
function splitNodeToFit(
  el: HTMLElement,
  maxHeight: number,
  depth = 0,
): HTMLElement[] {
  const children = Array.from(el.children) as HTMLElement[];
  if (children.length === 0) {
    return [wrapInContainer(el, el)];
  }

  const result: HTMLElement[] = [];
  let container: HTMLElement | null = null;
  let used = 0;

  const flush = () => {
    if (container && container.childElementCount > 0) result.push(container);
    container = null;
    used = 0;
  };

  for (const child of children) {
    const h = measureHeight(child);

    // 单个子节点就超过上限：先尝试把它自己的子节点拆开（限制递归深度）
    if (h > maxHeight && depth < 3 && child.children.length > 1) {
      flush();
      const subChunks = splitNodeToFit(child, maxHeight, depth + 1);
      result.push(...subChunks);
      continue;
    }

    if (used + h > maxHeight && container && container.childElementCount > 0) {
      flush();
    }
    if (!container) container = createOffscreenContainer(el);
    container.appendChild(child.cloneNode(true));
    used += h;
  }
  flush();

  // 没有任何子节点被装进容器（极端情况）时，整块导出
  return result.length > 0 ? result : [wrapInContainer(el, el)];
}

/** 用 off-screen 容器包裹单个节点（用于无法拆分的超高节点） */
function wrapInContainer(template: HTMLElement, node: HTMLElement): HTMLElement {
  const container = createOffscreenContainer(template);
  container.appendChild(node.cloneNode(true));
  return container;
}

interface ExportImageBridge {
  readAsDataUrl?: (url: string) => Promise<{ ok: boolean; dataUrl?: string; error?: string }>;
  fetchImageAsDataUrl?: (url: string) => Promise<{ ok: boolean; dataUrl?: string; error?: string }>;
}

function getExportImageBridge(): ExportImageBridge {
  return ((window as unknown as { electronAPI?: ExportImageBridge }).electronAPI ?? {}) as ExportImageBridge;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
    reader.readAsDataURL(blob);
  });
}

/**
 * 把任意图片地址转为 data URL（供 html-to-image 内联，避免它 fetch 失败后 reject Event）：
 * - data: 直接返回
 * - local:// → 主进程 readAsDataUrl
 * - http(s) → 优先主进程代理（带 Referer/UA，绕开跨域与 NGA 防盗链），再试渲染层 fetch
 * - 任何失败 / 返回的不是图片（如被拦截返回 HTML）→ 统一回落占位图
 */
async function resolveImageForExport(src: string): Promise<string> {
  const raw = (src || '').trim();
  if (!raw) return IMAGE_PLACEHOLDER;
  if (/^data:image\//i.test(raw)) return raw;

  const bridge = getExportImageBridge();

  if (raw.startsWith('local://')) {
    try {
      const res = await bridge.readAsDataUrl?.(raw);
      if (res?.ok && res.dataUrl) return res.dataUrl;
    } catch {
      // 读取失败回落占位图
    }
    return IMAGE_PLACEHOLDER;
  }

  if (/^https?:\/\//i.test(raw)) {
    // 1) Electron 主进程代理：不受渲染层 CORS 限制，可携带 NGA Referer，并校验响应确实是图片
    try {
      const res = await bridge.fetchImageAsDataUrl?.(raw);
      if (res?.ok && res.dataUrl) return res.dataUrl;
    } catch {
      // 继续尝试渲染层 fetch
    }
    // 2) 渲染层 fetch：仅对允许 CORS 的图床有效；非图片响应直接丢弃
    try {
      const res = await fetch(raw, { credentials: 'omit', mode: 'cors' });
      if (res.ok) {
        const blob = await res.blob();
        if (blob.size > 0 && /^image\//i.test(blob.type)) {
          return await blobToDataUrl(blob);
        }
      }
    } catch {
      // 跨域或网络失败：回落占位图
    }
    return IMAGE_PLACEHOLDER;
  }

  if (raw.startsWith('blob:')) {
    try {
      const res = await fetch(raw);
      const blob = await res.blob();
      if (blob.size > 0 && /^image\//i.test(blob.type)) return await blobToDataUrl(blob);
    } catch {
      // 忽略
    }
    return IMAGE_PLACEHOLDER;
  }

  return IMAGE_PLACEHOLDER;
}

/** 等待图片解码完成（带超时，避免个别坏图卡住整次导出） */
function waitImageReady(img: HTMLImageElement, timeoutMs = 3000): Promise<void> {
  if (img.complete && img.naturalWidth > 0) {
    return img.decode ? img.decode().catch(() => undefined) : Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      img.removeEventListener('load', done);
      img.removeEventListener('error', done);
      resolve();
    };
    const timer = window.setTimeout(done, timeoutMs);
    img.addEventListener('load', done);
    img.addEventListener('error', done);
  });
}

/**
 * 导出前把节点内所有 <img> 临时替换为 data URL（失败图替换为占位图），
 * 导出结束后恢复原属性。这样 html-to-image 不再对图片做网络 fetch，
 * 从根源上消除「图片被防盗链/返回 HTML → 解码失败 → reject Event」的问题。
 */
async function withEmbeddedImages<T>(
  node: HTMLElement,
  cache: Map<string, Promise<string>>,
  fn: () => Promise<T>,
): Promise<T> {
  const imgs = Array.from(node.querySelectorAll('img'));
  const restores: Array<{ img: HTMLImageElement; src: string | null; srcset: string | null }> = [];
  try {
    const uniqueSrcs = Array.from(
      new Set(
        imgs
          .map((img) => img.getAttribute('src') || '')
          .filter((s) => s && !/^data:image\//i.test(s)),
      ),
    );
    await Promise.all(
      uniqueSrcs.map((src) => {
        if (!cache.has(src)) cache.set(src, resolveImageForExport(src));
        return cache.get(src)!;
      }),
    );
    for (const img of imgs) {
      const src = img.getAttribute('src') || '';
      const resolved = /^data:image\//i.test(src)
        ? src
        : (await cache.get(src)!) || IMAGE_PLACEHOLDER;
      restores.push({ img, src: img.getAttribute('src'), srcset: img.getAttribute('srcset') });
      img.removeAttribute('srcset');
      img.setAttribute('loading', 'eager');
      if (resolved !== src) img.setAttribute('src', resolved);
      if (resolved === IMAGE_PLACEHOLDER) {
        img.style.opacity = '1';
      }
    }
    await Promise.all(imgs.map((img) => waitImageReady(img)));
    return await fn();
  } finally {
    for (const r of restores) {
      if (r.src == null) r.img.removeAttribute('src');
      else r.img.setAttribute('src', r.src);
      if (r.srcset == null) r.img.removeAttribute('srcset');
      else r.img.setAttribute('srcset', r.srcset);
    }
  }
}

/** 渲染单个块（失败自动降级到 1x 重试一次） */
async function renderChunk(
  node: HTMLElement,
  cache: Map<string, Promise<string>> = new Map(),
): Promise<string> {
  const width = node.clientWidth || node.scrollWidth || 800;
  const height = node.scrollHeight || node.clientHeight || 600;
  const ratio = computePixelRatio(width, height);
  const background =
    getComputedStyle(node).backgroundColor && getComputedStyle(node).backgroundColor !== 'rgba(0, 0, 0, 0)'
      ? getComputedStyle(node).backgroundColor
      : '#ffffff';

  // 离屏容器靠 position:fixed + 负坐标藏在屏幕外；克隆进 SVG 前必须重置回正常定位，
  // 否则整个块会被渲染在画布可视区域之外，导出的 PNG 是一张纯白图
  const isOffscreenContainer = node.hasAttribute(EXPORT_OFFSCREEN_ATTR);

  const options = {
    backgroundColor: background,
    pixelRatio: ratio,
    skipAutoScale: true,
    ...(isOffscreenContainer
      ? { style: { position: 'static', top: '0', left: '0' } as Partial<CSSStyleDeclaration> }
      : {}),
    // 不解析/内嵌网页字体：本应用只用系统字体，跳过可减少样式表抓取失败面
    skipFonts: true,
    cacheBust: false,
    imagePlaceholder: IMAGE_PLACEHOLDER,
    fetchRequestInit: { credentials: 'omit' as RequestCredentials },
    // 兜底：若仍有图片在克隆后加载失败，不 reject Event，改回占位图继续导出
    onImageErrorHandler: (event: Event | string) => {
      const target = (typeof event === 'string' ? null : event?.target) as HTMLImageElement | null;
      if (target && target.tagName === 'IMG') target.src = IMAGE_PLACEHOLDER;
    },
    // 导出图片不包含编辑器交互态装饰（拖拽手柄、删除按钮、加载失败提示条）
    filter: (domNode: HTMLElement) => {
      if (!domNode || typeof domNode.getAttribute !== 'function') return true;
      const role = domNode.getAttribute('data-role');
      if (role === 'image-handle' || role === 'image-delete' || role === 'image-source-badge') return false;
      const cls = domNode.className;
      if (typeof cls === 'string' && cls.includes('img-error-hint')) return false;
      return true;
    },
  };

  return withEmbeddedImages(node, cache, async () => {
    try {
      return await toPng(node, options);
    } catch (e) {
      if (ratio > 1) {
        // 降级重试：低像素比通常能避开画布/内存上限
        return await toPng(node, { ...options, pixelRatio: 1 });
      }
      throw e;
    }
  });
}

/** 保存/分享图片：桌面端走下载；Android 写入缓存后调起系统分享 */
async function saveImage(dataUrl: string, filename: string): Promise<void> {
  if (isCapacitor) {
    try {
      const { Filesystem, Directory } = await import('@capacitor/filesystem');
      const { Share } = await import('@capacitor/share');
      const base64 = dataUrl.includes(',') ? dataUrl.slice(dataUrl.indexOf(',') + 1) : dataUrl;
      const written = await Filesystem.writeFile({
        path: filename,
        data: base64,
        directory: Directory.Cache,
      });
      await Share.share({ title: filename, url: written.uri, dialogTitle: '保存或分享图片' });
      return;
    } catch {
      // 插件不可用或用户取消：回退到浏览器下载逻辑
    }
  }
  const link = document.createElement('a');
  link.download = filename;
  link.href = dataUrl;
  link.click();
}

/**
 * 将编辑器节点导出为一张或多张 PNG。
 * 调用方负责设置/清除「导出中」UI 状态。
 */
export async function exportSectionAsImages(
  el: HTMLElement,
  opts: SectionImageExportOptions,
): Promise<SectionImageExportResult> {
  if (isEmptyHtml(el)) {
    return { type: 'info', message: '当前节没有内容可导出' };
  }

  const title = sanitizeFilename(opts.title);
  const totalChars = (el.textContent || '').length;

  // 临时移除 zoom（避免用户缩放影响清晰度），finally 恢复
  const originalZoom = el.style.zoom;
  el.style.zoom = '1';

  // 图片地址 → data URL 的解析缓存（多张分片共享，避免重复读取/代理下载）
  const imageCache = new Map<string, Promise<string>>();

  try {
    const totalHeight = el.scrollHeight;

    // ---- 短内容：一次导出 ----
    if (totalHeight <= TARGET_CHUNK_HEIGHT) {
      const dataUrl = await renderChunk(el, imageCache);
      await saveImage(dataUrl, `${title}.png`);
      return {
        type: 'success',
        message:
          totalChars > LARGE_CONTENT_CHARS
            ? `已导出为图片（${totalChars} 字）`
            : '已导出为图片',
      };
    }

    // ---- 内容过长：默认不自动拆分，先询问用户是否改为多张导出 ----
    const chunks = splitNodeToFit(el, TARGET_CHUNK_HEIGHT);
    if (chunks.length === 0) {
      return { type: 'error', message: '无法拆分内容，请尝试缩短这一节后重试' };
    }

    if (chunks.length > 1) {
      const confirmed = opts.confirmSplit
        ? await opts.confirmSplit({ chunks: chunks.length, chars: totalChars })
        : false;
      if (!confirmed) {
        for (const chunk of chunks) {
          try {
            chunk.remove();
          } catch {
            // 容器可能已被移除
          }
        }
        return { type: 'info', message: '已取消导出' };
      }
    }

    const total = chunks.length;
    opts.onProgress?.(0, total);

    let successCount = 0;
    let failCount = 0;
    let lastError: unknown = null;

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      try {
        const dataUrl = await renderChunk(chunk, imageCache);
        const filename =
          total > 1 ? `${title}-part${i + 1}-of-${total}.png` : `${title}.png`;
        await saveImage(dataUrl, filename);
        successCount++;
      } catch (chunkErr) {
        console.error(`[exportImage] 第 ${i + 1}/${total} 张失败:`, errorText(chunkErr), chunkErr);
        lastError = chunkErr;
        failCount++;
      } finally {
        try {
          chunk.remove();
        } catch {
          // 容器可能已被移除
        }
        opts.onProgress?.(i + 1, total);
      }
      if (i < chunks.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, CHUNK_DOWNLOAD_INTERVAL));
      }
    }

    if (successCount > 0 && failCount === 0) {
      return {
        type: 'success',
        message:
          total === 1
            ? '已导出为图片'
            : `已拆分为 ${total} 张图片导出完成（共 ${totalChars} 字）`,
      };
    }
    if (successCount > 0) {
      return {
        type: 'info',
        duration: 8000,
        message: `部分导出成功：${successCount}/${total} 张成功，${failCount} 张失败。\n可尝试缩短失败部分的内容或简化样式后重试。`,
      };
    }
    return {
      type: 'error',
      duration: 10000,
      message: classifyError(lastError, { totalChars }),
    };
  } catch (e) {
    console.error('[exportImage] 完整错误对象:', errorText(e), e);
    return {
      type: 'error',
      duration: 10000,
      message: classifyError(e, { totalChars }),
    };
  } finally {
    el.style.zoom = originalZoom;
  }
}
