// ============================================================
// 抓取平台适配层（Electron IPC / Android CapacitorHttp）
// ------------------------------------------------------------
// 收集安价 / 安科 / 骨碌碌原先只走 Electron 主进程 IPC，
// 安卓版（Capacitor）没有 Node fetch，这里用 CapacitorHttp 原生 HTTP
// （不走 WebView，因此不受 CORS 限制）在渲染进程内完成同样的抓取，
// 让三端共用同一份 alignItems / 进度事件 / 结果结构。
//
// 约定：
// - xxxAny()   ：有 IPC 走 IPC（桌面），否则走本机抓取（安卓）
// - onXxxProgress()：桌面订阅 IPC 进度，安卓订阅 window 自定义事件
// ============================================================

import { CapacitorHttp } from '@capacitor/core';
import { isCapacitor } from './platform';
import {
  parseThreadUrl,
  computePageRange,
  extractPostsFromHtml,
  filterAnjiaPosts,
  extractTotalPagesFromHtml,
  extractMaxFloorFromHtml,
  detectCharsetFromHtml,
  type CollectResult,
  type MatchMode,
} from './ngaCrawler';
import { proseMirrorToHtml } from './proseMirrorToHtml';

// ============================================================
// 事件名（安卓本机抓取 → UI）
// ============================================================

const EVT_NGA_PROGRESS = 'anke:nga-collect-progress';
const EVT_GULULU_PROGRESS = 'anke:gululu-collect-progress';

function emit(eventName: string, detail: unknown): void {
  try {
    window.dispatchEvent(new CustomEvent(eventName, { detail }));
  } catch {
    // ignore
  }
}

// ============================================================
// 通用 HTTP（CapacitorHttp）
// ============================================================

const UA_POOL = [
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Linux; Android 12; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
];

function randomUA(): string {
  return UA_POOL[Math.floor(Math.random() * UA_POOL.length)];
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function toBytes(data: unknown): Uint8Array {
  if (typeof data === 'string') return base64ToBytes(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return new TextEncoder().encode(String(data ?? ''));
}

interface RawHttpResponse {
  status: number;
  bytes: Uint8Array;
}

async function nativeGet(url: string, headers: Record<string, string>): Promise<RawHttpResponse> {
  const res = await CapacitorHttp.request({
    url,
    method: 'GET',
    headers,
    responseType: 'arraybuffer',
    connectTimeout: 20000,
    readTimeout: 20000,
  });
  return { status: res.status, bytes: toBytes(res.data) };
}

async function nativeGetJson(
  url: string,
  headers: Record<string, string>,
): Promise<{ status: number; json: any }> {
  const res = await CapacitorHttp.request({
    url,
    method: 'GET',
    headers,
    responseType: 'text',
    connectTimeout: 20000,
    readTimeout: 20000,
  });
  const text = typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? '');
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = { _raw: text.slice(0, 500) };
  }
  return { status: res.status, json };
}

async function nativePostJson(
  url: string,
  body: unknown,
  headers: Record<string, string>,
): Promise<{ status: number; json: any }> {
  const res = await CapacitorHttp.request({
    url,
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    data: body,
    responseType: 'text',
    connectTimeout: 20000,
    readTimeout: 20000,
  });
  const text = typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? '');
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = { _raw: text.slice(0, 500) };
  }
  return { status: res.status, json };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// ============================================================
// NGA
// ============================================================

export interface NgaCollectPayload {
  url: string;
  startFloor: number;
  endFloor: number;
  prefix: string;
  authorid?: string;
  matchMode?: string;
  cookies?: string;
  retryPages?: number[];
}

export interface NgaProgressPayload {
  taskId: number;
  current: number;
  total: number;
  phase: 'starting' | 'fetching' | 'parsing' | 'filtering' | 'done' | 'error' | 'cancelled' | 'paused';
  message: string;
  itemsFound?: number;
  failedPages?: number[];
  needsUserDecision?: boolean;
}

interface DeviceTaskState {
  cancelled: boolean;
  paused: boolean;
}

let deviceNgaTask: DeviceTaskState | null = null;
let deviceNgaTaskId = 0;

function buildNgaHeaders(baseUrl: string, cookies?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': randomUA(),
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    Referer: `${baseUrl}/`,
  };
  if (cookies && cookies.trim()) headers.Cookie = cookies.trim();
  return headers;
}

async function fetchNgaPageHtml(
  baseUrl: string,
  url: string,
  cookies?: string,
): Promise<string> {
  const res = await nativeGet(url, buildNgaHeaders(baseUrl, cookies));
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`HTTP ${res.status}`);
  }
  const charset = detectCharsetFromHtml(res.bytes);
  return new TextDecoder(charset).decode(res.bytes);
}

/** 安卓端本机抓取 NGA（与主进程行为对齐：分页限流、去重、失败页回传） */
async function collectNgaOnDevice(payload: NgaCollectPayload): Promise<CollectResult> {
  const parsed = parseThreadUrl(payload.url);
  if (!parsed) {
    return { ok: false, items: [], totalPages: 0, error: '无法解析 URL 中的 tid 参数，请检查链接格式' };
  }
  const { tid, baseUrl, authorid: urlAuthorid } = parsed;
  const targetAuthorid = urlAuthorid || payload.authorid;
  const matchMode = (payload.matchMode as MatchMode) || 'prefix';

  const state: DeviceTaskState = { cancelled: false, paused: false };
  deviceNgaTask = state;
  const taskId = ++deviceNgaTaskId;

  const send = (p: Omit<NgaProgressPayload, 'taskId'>) => emit(EVT_NGA_PROGRESS, { taskId, ...p });

  const isRetryMode = Array.isArray(payload.retryPages) && payload.retryPages.length > 0;
  const retrySet = isRetryMode ? new Set(payload.retryPages!) : null;
  const range = computePageRange(payload.startFloor, payload.endFloor);
  const startPage = isRetryMode ? Math.min(...payload.retryPages!) : range.startPage;
  const endPage = isRetryMode
    ? Math.max(...payload.retryPages!)
    : targetAuthorid
      ? range.endPage + 5
      : range.endPage;
  const totalPages = isRetryMode ? retrySet!.size : endPage - startPage + 1;

  const allPosts: ReturnType<typeof extractPostsFromHtml> = [];
  const failedPages: number[] = [];
  const seenFloors = new Set<number>();
  let fetched = 0;
  let consecutiveEmpty = 0;

  send({
    current: 0,
    total: totalPages,
    phase: 'starting',
    message: `准备抓取第 ${startPage}-${endPage} 页…`,
  });

  try {
    for (let page = startPage; page <= endPage; page++) {
      if (retrySet && !retrySet.has(page)) continue;
      if (state.cancelled) break;
      while (state.paused && !state.cancelled) {
        send({ current: fetched, total: totalPages, phase: 'paused', message: '已暂停，等待恢复…' });
        await sleep(400);
      }
      if (state.cancelled) break;

      const pageUrl = targetAuthorid
        ? `${baseUrl}/read.php?tid=${tid}&authorid=${targetAuthorid}&page=${page}`
        : `${baseUrl}/read.php?tid=${tid}&page=${page}`;

      send({
        current: fetched,
        total: totalPages,
        phase: 'fetching',
        message: `正在抓取第 ${page}/${endPage} 页…`,
        itemsFound: allPosts.length,
      });

      let postsOnPage: ReturnType<typeof extractPostsFromHtml> = [];
      let pageFailed = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (state.cancelled) break;
        try {
          const html = await fetchNgaPageHtml(baseUrl, pageUrl, payload.cookies);
          postsOnPage = extractPostsFromHtml(html);
          pageFailed = false;
          break;
        } catch (e) {
          if (attempt === 0) {
            await sleep(2000);
            continue;
          }
          failedPages.push(page);
          pageFailed = true;
          console.warn(`[mobileCrawler] 第 ${page} 页抓取失败：${(e as Error).message}`);
        }
      }
      if (state.cancelled) break;
      fetched++;

      if (!pageFailed) {
        const fresh = postsOnPage.filter((p) => !seenFloors.has(p.floor));
        for (const p of fresh) seenFloors.add(p.floor);
        if (fresh.length === 0) {
          consecutiveEmpty++;
          // 作者模式 / 重试模式无法预知末页，连续空页即认为到底
          if (consecutiveEmpty >= 3) {
            send({
              current: fetched,
              total: totalPages,
              phase: 'fetching',
              message: '连续多页无新内容，已停止抓取',
              itemsFound: allPosts.length,
            });
            break;
          }
        } else {
          consecutiveEmpty = 0;
          allPosts.push(...fresh);
        }

        // 作者模式：已爬过目标楼层范围就停
        if (targetAuthorid && postsOnPage.length > 0) {
          const minFloor = Math.min(...postsOnPage.map((p) => p.floor));
          if (minFloor > payload.endFloor) break;
        }
      }

      // 限流：1s + 抖动
      if (page < endPage && !state.cancelled) {
        await sleep(1000 + Math.floor(Math.random() * 400) - 200);
      }
    }

    send({
      current: fetched,
      total: totalPages,
      phase: 'filtering',
      message: `共抓到 ${allPosts.length} 条帖子，正在筛选…`,
      itemsFound: allPosts.length,
    });

    const items = filterAnjiaPosts(
      allPosts,
      payload.startFloor,
      payload.endFloor,
      payload.prefix,
      undefined,
      matchMode,
    );

    const cancelled = state.cancelled;
    const actualMaxFloor =
      !isRetryMode && allPosts.length > 0 ? Math.max(...allPosts.map((p) => p.floor)) : 0;

    send({
      current: fetched,
      total: totalPages,
      phase: cancelled ? 'cancelled' : 'done',
      message: cancelled
        ? '已取消，保留已抓取结果'
        : `完成，共 ${items.length} 条匹配${failedPages.length > 0 ? `（${failedPages.length} 页失败）` : ''}`,
      itemsFound: items.length,
    });

    return {
      ok: true,
      items,
      totalPages,
      error: failedPages.length > 0 ? `${failedPages.length} 页抓取失败` : undefined,
      failedPages: failedPages.length > 0 ? failedPages : undefined,
      actualMaxFloor: actualMaxFloor > 0 ? actualMaxFloor : undefined,
    };
  } catch (e) {
    send({ current: fetched, total: totalPages, phase: 'error', message: (e as Error).message || '抓取失败' });
    return { ok: false, items: [], totalPages, error: (e as Error).message || '抓取失败' };
  } finally {
    deviceNgaTask = null;
  }
}

/** 抓取（桌面走 IPC，安卓走本机原生 HTTP） */
export async function collectNgaAny(payload: NgaCollectPayload): Promise<CollectResult> {
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (api?.collectNga) {
    return (await api.collectNga(payload as any)) as CollectResult;
  }
  if (isCapacitor) return collectNgaOnDevice(payload);
  return { ok: false, items: [], totalPages: 0, error: '当前环境不支持抓取，请使用桌面版或安卓 App' };
}

/** 自动检测总页数 / 末楼（桌面走 IPC，安卓走本机原生 HTTP） */
export async function fetchNgaThreadInfoAny(
  url: string,
  cookies?: string,
): Promise<{ ok: boolean; totalPages?: number; totalFloors?: number; error?: string }> {
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (api?.fetchNgaThreadInfo) {
    return await api.fetchNgaThreadInfo(url, cookies);
  }
  if (!isCapacitor) return { ok: false, error: '自动检测仅支持桌面版或安卓 App' };

  const parsed = parseThreadUrl(url);
  if (!parsed) return { ok: false, error: '无法解析 URL 中的 tid 参数' };
  const { tid, baseUrl, authorid } = parsed;
  try {
    const firstUrl = authorid
      ? `${baseUrl}/read.php?tid=${tid}&authorid=${authorid}`
      : `${baseUrl}/read.php?tid=${tid}`;
    const html = await fetchNgaPageHtml(baseUrl, firstUrl, cookies);
    const totalPages = extractTotalPagesFromHtml(html);
    if (totalPages === 0) return { ok: false, error: '无法从页面解析总页数，请手动输入末尾楼层' };

    let totalFloors = totalPages * 20;
    try {
      const lastUrl = authorid
        ? `${baseUrl}/read.php?tid=${tid}&authorid=${authorid}&page=${totalPages}`
        : `${baseUrl}/read.php?tid=${tid}&page=${totalPages}`;
      const lastHtml = await fetchNgaPageHtml(baseUrl, lastUrl, cookies);
      const lastMax = extractMaxFloorFromHtml(lastHtml);
      if (lastMax > 0) totalFloors = lastMax;
    } catch {
      // 末页失败就用估算值
    }
    return { ok: true, totalPages, totalFloors };
  } catch (e) {
    return { ok: false, error: (e as Error).message || '检测失败' };
  }
}

/** 取消抓取 */
export async function cancelNgaCollectAny(): Promise<{ ok: boolean; error?: string }> {
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (api?.cancelNgaCollect) {
    return (await api.cancelNgaCollect()) as { ok: boolean; error?: string };
  }
  if (deviceNgaTask) {
    deviceNgaTask.cancelled = true;
    deviceNgaTask.paused = false;
    return { ok: true };
  }
  return { ok: false, error: '当前没有进行中的抓取任务' };
}

/** 暂停 / 恢复 */
export async function pauseNgaCollectAny(): Promise<{ ok: boolean; paused: boolean }> {
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (api?.pauseNgaCollect) {
    return await api.pauseNgaCollect();
  }
  if (deviceNgaTask) {
    deviceNgaTask.paused = !deviceNgaTask.paused;
    return { ok: true, paused: deviceNgaTask.paused };
  }
  return { ok: false, paused: false };
}

/** 失败页决策（安卓端连续失败不会弹窗，直接返回 false 由 UI 兜底） */
export async function decideNgaCollectAny(
  taskId: number,
  decision: 'continue' | 'stop' | 'skip',
): Promise<{ ok: boolean }> {
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (api?.decideNgaCollect) {
    return await api.decideNgaCollect(taskId, decision);
  }
  if (!deviceNgaTask) return { ok: false };
  if (decision === 'stop') {
    deviceNgaTask.cancelled = true;
    deviceNgaTask.paused = false;
  } else {
    deviceNgaTask.paused = false;
  }
  return { ok: true };
}

/** 订阅 NGA 抓取进度（桌面 IPC + 安卓自定义事件） */
export function onNgaCollectProgress(cb: (p: NgaProgressPayload) => void): () => void {
  const unsubs: Array<() => void> = [];
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (api?.onNgaCollectProgress) {
    unsubs.push(api.onNgaCollectProgress(cb as any));
  }
  const handler = (e: Event) => cb((e as CustomEvent).detail as NgaProgressPayload);
  window.addEventListener(EVT_NGA_PROGRESS, handler);
  unsubs.push(() => window.removeEventListener(EVT_NGA_PROGRESS, handler));
  return () => unsubs.forEach((f) => f());
}

// ============================================================
// 骨碌碌
// ============================================================

export interface GululuCollectPayload {
  url: string;
  startFloor: number;
  endFloor: number;
  retryFloorNums?: number[];
}

export interface GululuProgressPayload {
  taskId: number;
  current: number;
  total: number;
  phase: 'starting' | 'fetching' | 'done' | 'error' | 'cancelled';
  message: string;
}

export interface GululuDevicePost {
  floor: number;
  author: string;
  content: string;
  time?: number;
  floorId?: number;
}

export interface GululuDeviceResult {
  ok: boolean;
  items: GululuDevicePost[];
  totalFloors: number;
  title?: string;
  author?: string;
  error?: string;
  failedFloorNums?: number[];
}

const GULULU_API_BASE = 'https://backend.gululu.world';
const GULULU_BATCH_SIZE = 10;
const GULULU_BATCH_DELAY = 800;

function gululuHeaders(): Record<string, string> {
  return {
    'User-Agent': randomUA(),
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    Authorization: 'Bearer',
    Referer: 'https://www.gululu.world/',
    Origin: 'https://www.gululu.world',
    platform: '1',
  };
}

function parseGululuOpusId(url: string): number | null {
  const m = url.match(/\/book\/(\d+)/i);
  if (!m) return null;
  const id = parseInt(m[1], 10);
  return Number.isFinite(id) && id > 0 ? id : null;
}

let deviceGululuCancelled = false;
let deviceGululuTaskSeq = 0;

async function collectGululuOnDevice(payload: GululuCollectPayload): Promise<GululuDeviceResult> {
  const opusId = parseGululuOpusId(payload.url);
  if (!opusId) {
    return { ok: false, items: [], totalFloors: 0, error: 'URL 格式不正确，请确认包含 /book/数字' };
  }
  deviceGululuCancelled = false;
  const taskId = ++deviceGululuTaskSeq;
  const send = (p: Omit<GululuProgressPayload, 'taskId'>) => emit(EVT_GULULU_PROGRESS, { taskId, ...p });

  send({ current: 0, total: 0, phase: 'starting', message: '正在获取作品详情…' });

  const detailRes = await nativeGetJson(`${GULULU_API_BASE}/reader/opus/detail/${opusId}`, gululuHeaders());
  if (detailRes.status !== 200 || !detailRes.json) {
    return { ok: false, items: [], totalFloors: 0, error: `获取作品详情失败: HTTP ${detailRes.status}` };
  }
  const detail = detailRes.json.data || detailRes.json;
  const title = detail?.name || detail?.opusName || `骨碌碌-${opusId}`;
  const author = detail?.author?.authorName || detail?.author?.nickName || '未知';
  const totalFloors = detail?.floorNum || 0;

  send({ current: 0, total: 0, phase: 'fetching', message: '正在获取楼层目录…' });
  const dirRes = await nativeGetJson(`${GULULU_API_BASE}/reader/floor/index-list/${opusId}`, gululuHeaders());
  if (dirRes.status !== 200 || !dirRes.json) {
    return { ok: false, items: [], totalFloors, title, author, error: `获取楼层目录失败: HTTP ${dirRes.status}` };
  }
  const directory: Array<{ floorId: number; floorNum: number; name: string }> =
    dirRes.json.data || dirRes.json || [];
  if (!Array.isArray(directory) || directory.length === 0) {
    return { ok: false, items: [], totalFloors, title, author, error: '楼层目录为空' };
  }

  let targets = directory.filter((d) => d.floorNum >= payload.startFloor && d.floorNum <= payload.endFloor);
  if (payload.retryFloorNums && payload.retryFloorNums.length > 0) {
    const set = new Set(payload.retryFloorNums);
    targets = targets.filter((d) => set.has(d.floorNum));
  }
  if (targets.length === 0) {
    return { ok: false, items: [], totalFloors, title, author, error: '指定范围内无楼层' };
  }

  const items: GululuDevicePost[] = [];
  const failedFloorNums: number[] = [];
  const total = targets.length;

  for (let i = 0; i < targets.length; i += GULULU_BATCH_SIZE) {
    if (deviceGululuCancelled) {
      return { ok: false, items, totalFloors, title, author, error: '已取消', failedFloorNums };
    }
    const batch = targets.slice(i, i + GULULU_BATCH_SIZE);
    const batchNum = Math.floor(i / GULULU_BATCH_SIZE) + 1;
    const totalBatches = Math.ceil(total / GULULU_BATCH_SIZE);
    send({
      current: i,
      total,
      phase: 'fetching',
      message: `正在获取第 ${batchNum}/${totalBatches} 批楼层（${batch.length} 层）…`,
    });

    try {
      const res = await nativePostJson(
        `${GULULU_API_BASE}/reader/floor/content-by-ids`,
        batch.map((b) => b.floorId),
        gululuHeaders(),
      );
      if (res.status === 200 && res.json?.code === 200) {
        const floors: any[] = res.json.data || [];
        for (const floor of floors) {
          const timeStr: string = floor.updateTime || floor.createTime || '';
          let time: number | undefined;
          if (timeStr) {
            const dt = new Date(timeStr.replace(' ', 'T'));
            if (!isNaN(dt.getTime())) time = Math.floor(dt.getTime() / 1000);
          }
          items.push({
            floor: floor.floorNum,
            author,
            content: proseMirrorToHtml(floor.paragraphContents),
            time,
            floorId: floor.id || batch.find((b) => b.floorNum === floor.floorNum)?.floorId || 0,
          });
        }
      } else {
        for (const b of batch) failedFloorNums.push(b.floorNum);
      }
    } catch {
      for (const b of batch) failedFloorNums.push(b.floorNum);
    }

    if (i + GULULU_BATCH_SIZE < targets.length && !deviceGululuCancelled) {
      await sleep(GULULU_BATCH_DELAY);
    }
  }

  send({
    current: total,
    total,
    phase: 'done',
    message: `完成：获取 ${items.length} 层，失败 ${failedFloorNums.length} 层`,
  });

  return {
    ok: true,
    items,
    totalFloors,
    title,
    author,
    failedFloorNums: failedFloorNums.length > 0 ? failedFloorNums : undefined,
  };
}

/** 骨碌碌抓取（桌面走 IPC，安卓走本机原生 HTTP） */
export async function collectGululuAny(payload: GululuCollectPayload): Promise<GululuDeviceResult> {
  const api = typeof window !== 'undefined' ? window.electronAPI as any : undefined;
  if (api?.collectGululu) {
    return (await api.collectGululu(payload)) as GululuDeviceResult;
  }
  if (isCapacitor) return collectGululuOnDevice(payload);
  return { ok: false, items: [], totalFloors: 0, error: '当前环境不支持抓取，请使用桌面版或安卓 App' };
}

/** 骨碌碌书籍信息（总楼数 / 标题 / 作者） */
export async function fetchGululuBookInfoAny(url: string): Promise<{
  ok: boolean;
  totalFloors?: number;
  title?: string;
  author?: string;
  error?: string;
}> {
  const api = typeof window !== 'undefined' ? window.electronAPI as any : undefined;
  if (api?.fetchGululuBookInfo) {
    return await api.fetchGululuBookInfo(url);
  }
  if (!isCapacitor) return { ok: false, error: '自动检测仅支持桌面版或安卓 App' };

  const opusId = parseGululuOpusId(url);
  if (!opusId) return { ok: false, error: 'URL 格式不正确，请确认包含 /book/数字' };
  try {
    const res = await nativeGetJson(`${GULULU_API_BASE}/reader/opus/detail/${opusId}`, gululuHeaders());
    if (res.status !== 200 || !res.json) {
      return { ok: false, error: `获取作品详情失败: HTTP ${res.status}` };
    }
    const d = res.json.data || res.json;
    return {
      ok: true,
      totalFloors: d?.floorNum || 0,
      title: d?.name || d?.opusName,
      author: d?.author?.authorName || d?.author?.nickName,
    };
  } catch (e) {
    return { ok: false, error: (e as Error).message || '检测失败' };
  }
}

/** 取消骨碌碌抓取 */
export async function cancelGululuCollectAny(): Promise<{ ok: boolean }> {
  const api = typeof window !== 'undefined' ? window.electronAPI as any : undefined;
  if (api?.cancelGululuCollect) {
    return await api.cancelGululuCollect();
  }
  deviceGululuCancelled = true;
  return { ok: true };
}

/** 订阅骨碌碌抓取进度 */
export function onGululuCollectProgress(cb: (p: GululuProgressPayload) => void): () => void {
  const unsubs: Array<() => void> = [];
  const api = typeof window !== 'undefined' ? window.electronAPI as any : undefined;
  if (api?.onGululuCollectProgress) {
    unsubs.push(api.onGululuCollectProgress(cb));
  }
  const handler = (e: Event) => cb((e as CustomEvent).detail as GululuProgressPayload);
  window.addEventListener(EVT_GULULU_PROGRESS, handler);
  unsubs.push(() => window.removeEventListener(EVT_GULULU_PROGRESS, handler));
  return () => unsubs.forEach((f) => f());
}
