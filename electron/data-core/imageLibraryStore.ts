// 图片资源库存储（文件夹/条目/磁盘同步/迁移修复）
import * as fs from 'fs';
import * as path from 'path';
import { getImagesDir } from '../paths';
import { appendUrlRecord, removeUrlRecord } from '../../src/utils/urlRecordStore';
import { migrateV13RootFolderBug } from '../../src/utils/migrateImageLibraryRootFolder';
import { syncDiskToDbPure, type SyncDiskToDbResult } from '../../src/utils/syncDiskToDb';
import { validateLocalUrlForFileOp } from '../../src/utils/parseLocalUrl';
import { loadGlobalJSON, saveGlobalJSON, uuid4, nowISO } from './fileStore';

function sanitizeFolderName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 100);
}

type ImageLibraryFolderRow = {
  id: string;
  name: string;
  parentId: string | null;
  created_at: string;
  updated_at: string;
};

type ImageLibraryItemRow = {
  id: string;
  folderId: string | null;
  url: string;
  filename: string;
  source: 'local' | 'url';
  // 改动 v3：拖动换顺序字段，0-based 整数；缺失时按 created_at 排序
  order?: number;
  created_at: string;
};

type ImageLibraryData = {
  folders: Record<string, ImageLibraryFolderRow>;
  items: Record<string, ImageLibraryItemRow>;
};

/** 根据 folderId 递归构建磁盘目录路径（支持嵌套） */
export function buildFolderDiskPath(folderId: string, data?: ImageLibraryData): string | null {
  const d = data ?? loadImageLibrary();
  const folder = d.folders[folderId];
  if (!folder) return null;
  const parts: string[] = [];
  const visited = new Set<string>();  // v7: 循环引用检测，防止 parentId 链成环导致无限循环
  let cur: ImageLibraryFolderRow | null = folder;
  while (cur) {
    if (visited.has(cur.id)) break;  // 检测到循环，中断
    visited.add(cur.id);
    parts.unshift(sanitizeFolderName(cur.name));
    cur = cur.parentId ? d.folders[cur.parentId] : null;
  }
  return path.join(getImagesDir(), ...parts);
}

function loadImageLibrary(): ImageLibraryData {
  return loadGlobalJSON<ImageLibraryData>('image_library', { folders: {}, items: {} });
}

function saveImageLibrary(data: ImageLibraryData): void {
  saveGlobalJSON('image_library', data);
}

export function listImageLibraryFolders(parentId?: string | null): ImageLibraryFolderRow[] {
  const data = loadImageLibrary();
  let folders = Object.values(data.folders);
  if (parentId !== undefined) {
    folders = folders.filter((f) => f.parentId === parentId);
  }
  return folders.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
}

// v36: 列出所有文件夹(不过滤 parentId),用于子目录删除时的统计
export function listAllImageLibraryFolders(): ImageLibraryFolderRow[] {
  const data = loadImageLibrary();
  return Object.values(data.folders);
}

// v36: 列出所有图片项(不过滤 folderId),用于子目录删除时的统计
export function listAllImageLibraryItems(): ImageLibraryItemRow[] {
  const data = loadImageLibrary();
  return Object.values(data.items);
}

export function createImageLibraryFolder(folderData: { name: string; parentId: string | null }): ImageLibraryFolderRow {
  if (!folderData.name || !folderData.name.trim()) {
    throw new Error('文件夹名称不能为空');
  }
  const data = loadImageLibrary();
  const now = nowISO();
  const row: ImageLibraryFolderRow = {
    id: uuid4(),
    name: folderData.name.trim(),
    parentId: folderData.parentId,
    created_at: now,
    updated_at: now,
  };
  data.folders[row.id] = row;
  saveImageLibrary(data);
  // 同步创建磁盘子目录（修复：新建文件夹不在 data/images 下创建子目录的 bug）
  try {
    const diskPath = buildFolderDiskPath(row.id, data);
    if (diskPath && !fs.existsSync(diskPath)) {
      fs.mkdirSync(diskPath, { recursive: true });
    }
  } catch (e) {
    console.warn('[imageLibrary] 创建磁盘子目录失败:', e);
  }
  return row;
}

export function renameImageLibraryFolder(id: string, name: string): ImageLibraryFolderRow | null {
  const data = loadImageLibrary();
  if (!data.folders[id]) return null;

  // v35: 记录旧 URL 前缀（用于后续更新 item URL）
  const imagesDir = getImagesDir();
  const oldDiskPath = buildFolderDiskPath(id, data);
  let oldUrlPrefix: string | null = null;
  if (oldDiskPath) {
    const oldRel = path.relative(imagesDir, oldDiskPath).replace(/\\/g, '/');
    oldUrlPrefix = `local:///${oldRel}/`;
  }

  // 更新文件夹名
  data.folders[id].name = name.trim();
  data.folders[id].updated_at = nowISO();

  // v35: 计算新 URL 前缀
  const newDiskPath = buildFolderDiskPath(id, data);
  let newUrlPrefix: string | null = null;
  if (newDiskPath) {
    const newRel = path.relative(imagesDir, newDiskPath).replace(/\\/g, '/');
    newUrlPrefix = `local:///${newRel}/`;
  }

  // v35: 更新该文件夹及所有子文件夹下图片的 URL
  // 子文件夹下的图片 URL 也以 oldUrlPrefix 开头
  // （如 local:///oldName/child/image.png），会自动更新为 local:///newName/child/image.png
  if (oldUrlPrefix && newUrlPrefix && oldUrlPrefix !== newUrlPrefix) {
    for (const item of Object.values(data.items)) {
      if (!item.url || !item.url.startsWith(oldUrlPrefix)) continue;
      item.url = newUrlPrefix + item.url.slice(oldUrlPrefix.length);
    }
  }

  saveImageLibrary(data);

  // 同步 rename 磁盘目录
  try {
    if (oldDiskPath && newDiskPath && oldDiskPath !== newDiskPath && fs.existsSync(oldDiskPath)) {
      fs.renameSync(oldDiskPath, newDiskPath);
    }
  } catch (e) {
    console.warn('[imageLibrary] rename 磁盘目录失败:', e);
  }
  return data.folders[id];
}

export function deleteImageLibraryFolder(id: string): { ok: boolean; error?: string } {
  const data = loadImageLibrary();
  if (!data.folders[id]) return { ok: false, error: '文件夹不存在' };
  // 级联删除子文件夹和子项
  const toDeleteFolderIds = new Set<string>([id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const fid in data.folders) {
      if (data.folders[fid].parentId && toDeleteFolderIds.has(data.folders[fid].parentId!)) {
        if (!toDeleteFolderIds.has(fid)) {
          toDeleteFolderIds.add(fid);
          changed = true;
        }
      }
    }
  }
  for (const fid of toDeleteFolderIds) {
    delete data.folders[fid];
  }
  // 删除这些文件夹下的所有图片
  for (const itemId in data.items) {
    if (data.items[itemId].folderId && toDeleteFolderIds.has(data.items[itemId].folderId!)) {
      delete data.items[itemId];
    }
  }
  saveImageLibrary(data);
  // 同步删除磁盘目录
  try {
    const diskPath = buildFolderDiskPath(id, data);
    if (diskPath && fs.existsSync(diskPath)) {
      fs.rmSync(diskPath, { recursive: true, force: true });
    }
  } catch (e) {
    console.warn('[imageLibrary] 删除磁盘目录失败:', e);
  }
  return { ok: true };
}

export function listImageLibraryItems(folderId?: string | null): ImageLibraryItemRow[] {
  const data = loadImageLibrary();
  let items = Object.values(data.items);
  if (folderId !== undefined) {
    // v9 兼容老数据：folderId === null 时也匹配 folderId === undefined（历史遗留数据）
    if (folderId === null) {
      items = items.filter((it) => it.folderId === null || it.folderId === undefined);
    } else {
      items = items.filter((it) => it.folderId === folderId);
    }
  }
  // 改动 v3：优先按 order 升序排序，缺失 order 的项回退到 created_at 倒序
  return items.sort((a, b) => {
    const aHasOrder = typeof a.order === 'number';
    const bHasOrder = typeof b.order === 'number';
    if (aHasOrder && bHasOrder) {
      return a.order! - b.order!;
    }
    if (aHasOrder && !bHasOrder) return -1;
    if (!aHasOrder && bHasOrder) return 1;
    return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
  });
}

export function addImageLibraryItem(itemData: { folderId: string | null; url: string; filename: string; source: 'local' | 'url' }): ImageLibraryItemRow {
  const data = loadImageLibrary();
  // 改动 v3：自动设置 order = 当前 folder 内 item 总数（0-based 追加到末尾）
  const sameFolder = Object.values(data.items).filter((it) => it.folderId === itemData.folderId);
  const maxOrder = sameFolder.reduce((m, it) => (typeof it.order === 'number' ? Math.max(m, it.order) : m), -1);
  const row: ImageLibraryItemRow = {
    id: uuid4(),
    folderId: itemData.folderId,
    url: itemData.url,
    filename: itemData.filename,
    source: itemData.source,
    order: maxOrder + 1,
    created_at: nowISO(),
  };
  data.items[row.id] = row;
  saveImageLibrary(data);
  return row;
}

export function deleteImageLibraryItem(id: string): { ok: boolean; error?: string } {
  const data = loadImageLibrary();
  if (!data.items[id]) return { ok: false, error: '图片不存在' };
  delete data.items[id];
  saveImageLibrary(data);
  return { ok: true };
}

export function moveImageLibraryItem(id: string, folderId: string | null): ImageLibraryItemRow | null {
  const data = loadImageLibrary();
  const row = data.items[id];
  if (!row) return null;
  if (row.folderId === folderId) return row;  // 没变化
  // 改动 v3：跨文件夹移动时把 order 追加到目标 folder 末尾
  const sameFolder = Object.values(data.items).filter((it) => it.folderId === folderId && it.id !== id);
  const maxOrder = sameFolder.reduce((m, it) => (typeof it.order === 'number' ? Math.max(m, it.order) : m), -1);
  row.order = maxOrder + 1;
  // 改动 v3：磁盘文件也搬到目标 folder 子目录（仅 local:// 图片）
  if (row.url.startsWith('local://') && row.source === 'local') {
    try {
      // 用统一的 local:// 解析器：支持 local:/// / 子目录 / 中文目录
      // 旧实现直接 replace 得到以 / 开头的路径，被判非法后跳过磁盘搬移，
      // 导致 DB 改了 folderId 但文件没动，刷新时又被 reconcile 回滚（表现为拖拽无效）
      const parsed = validateLocalUrlForFileOp(row.url);
      if (!parsed.ok) {
        console.warn('[imageLibrary] 跳过非法本地 URL 的磁盘搬移:', row.url, parsed.error);
      } else {
        const oldUrlPath = parsed.relPath;
        const oldFullPath = path.join(getImagesDir(), oldUrlPath);
        const oldFolder = path.dirname(oldFullPath);
        // 目标子目录
        let newFolder: string | null = null;
        if (folderId) {
          newFolder = buildFolderDiskPath(folderId, data);
        } else {
          newFolder = getImagesDir();
        }
        if (newFolder && fs.existsSync(oldFullPath)) {
          if (!fs.existsSync(newFolder)) fs.mkdirSync(newFolder, { recursive: true });
          let newFullPath = path.join(newFolder, path.basename(oldFullPath));
          // v6 修复：目标已有同名文件 → 加 (1)(2) 后缀，避免跳过 rename 但 url 已改的 bug
          if (fs.existsSync(newFullPath) && newFullPath !== oldFullPath) {
            const ext = path.extname(oldFullPath);
            const stem = path.basename(oldFullPath, ext);
            let i = 1;
            while (fs.existsSync(path.join(newFolder, `${stem} (${i})${ext}`))) i++;
            newFullPath = path.join(newFolder, `${stem} (${i})${ext}`);
          }
          fs.renameSync(oldFullPath, newFullPath);
          // 修正 row.url 反映新位置
          const rel = path.relative(getImagesDir(), newFullPath).replace(/\\/g, '/');
          row.url = 'local:///' + rel;
        }
      }
    } catch (e) {
      // v6 修复：磁盘搬移失败时抛错，不让 DB 与磁盘状态不一致
      console.error('[imageLibrary] 搬移磁盘文件失败:', e);
      throw new Error('磁盘文件搬移失败：' + (e as Error).message);
    }
  }
  // v7 修复：URL 图片拖文件夹时维护 .urls.json（local:// 图片已由上面磁盘搬移处理）
  if (row.source === 'url' && row.url.startsWith('http')) {
    try {
      const imagesDir = getImagesDir();
      // 源文件夹路径（搬移前的 folderId）
      const oldFolderId = row.folderId;
      const oldDir = oldFolderId ? buildFolderDiskPath(oldFolderId, data) : imagesDir;
      // 目标文件夹路径
      const newDir = folderId ? buildFolderDiskPath(folderId, data) : imagesDir;
      // 从源 .urls.json 移除
      if (oldDir) removeUrlRecord(oldDir, row.url);
      // 追加到目标 .urls.json
      if (newDir) {
        appendUrlRecord({
          dir: newDir,
          record: { url: row.url, filename: row.filename, created_at: row.created_at || new Date().toISOString() },
        });
      }
    } catch (e) {
      console.error('[imageLibrary] 维护 .urls.json 失败:', e);
      // 不抛错：.urls.json 失败不应阻塞 DB 移动
    }
  }
  row.folderId = folderId;
  saveImageLibrary(data);
  return data.items[id];
}

/**
 * 改动 v13: 资源库 reconcile
 * 检测每个 item 的 folderId 与磁盘实际位置是否一致,不一致时以磁盘为准修正 folderId
 * - 文件实际在根目录但 DB folderId 是某个子目录 → folderId 设为 null
 * - 文件实际在子目录但 DB folderId 是 null → 保持 null (无法从 URL 反推 folderId,用户手动处理)
 * - folderId 指向已删除的文件夹 → folderId 设为 null
 * - URL 图片 (http://) 跳过
 *
 * 返回: 修正的 item 列表 (id, newFolderId, reason)
 */
export function reconcileImageLibrary(): Array<{ id: string; newFolderId: string | null; reason: string }> {
  const data = loadImageLibrary();
  const imagesDir = getImagesDir();
  const changes: Array<{ id: string; newFolderId: string | null; reason: string }> = [];
  for (const item of Object.values(data.items)) {
    // 跳过 URL 图片
    if (!item.url.startsWith('local://')) continue;
    // 解析 URL 对应的物理路径
    const urlPath = item.url.replace(/^local:\/\//, '');
    const actualPath = path.join(imagesDir, urlPath);
    const actualDir = path.normalize(path.dirname(actualPath));
    // 解析 folderId 对应的期望物理路径
    let expectedDir: string;
    if (item.folderId) {
      const nestedDir = buildFolderDiskPath(item.folderId, data);
      if (!nestedDir) {
        // folderId 无效 → 修正为 null
        changes.push({ id: item.id, newFolderId: null, reason: 'deleted-folder' });
        item.folderId = null;
        continue;
      }
      expectedDir = path.normalize(nestedDir);
    } else {
      expectedDir = path.normalize(imagesDir);
    }
    // 比较
    if (actualDir !== expectedDir) {
      // 不一致 → 以磁盘实际位置为准
      if (actualDir === path.normalize(imagesDir)) {
        // 文件实际在根 → folderId 设为 null
        changes.push({ id: item.id, newFolderId: null, reason: 'moved-from-folder-to-root' });
        item.folderId = null;
      } else {
        // 文件在某个子目录但 DB folderId 错 → 设为 null (保守)
        changes.push({ id: item.id, newFolderId: null, reason: 'folder-changed' });
        item.folderId = null;
      }
    }
  }
  if (changes.length > 0) {
    saveImageLibrary(data);
    console.log(`[imageLibrary] reconcile 修正了 ${changes.length} 个 item:`, changes);
  }
  return changes;
}

/**
 * 全量同步磁盘 data/images → DB（folders + items 一次性完成）。
 *
 * 三步（详见 src/utils/syncDiskToDb.ts）：
 * 1. 递归同步 folders：磁盘子目录 → DB folder 记录（同名同父级复用 folderId）
 * 2. 递归收集磁盘上所有图片文件
 * 3. 同步 items：磁盘有但 DB 没有 → 新增；DB 有但磁盘没有且 source='local' → 删除
 *
 * 调用时机：ImageLibraryPage.refresh() 在 reconcile 之后调用。
 * 失败处理：抛出异常由调用方决定（IPC 层会 catch 并返回 { ok: false }）。
 *
 * 持久化：仅在 foldersCreated/itemsAdded/itemsDeleted > 0 时写盘（foldersReused 不触发写盘）。
 */
export function syncDiskToDb(): SyncDiskToDbResult {
  const data = loadImageLibrary();
  const imagesDir = getImagesDir();
  const counters = syncDiskToDbPure(data, imagesDir);
  if (counters.foldersCreated > 0 || counters.itemsAdded > 0 || counters.itemsDeleted > 0) {
    saveImageLibrary(data);
    console.log(
      `[imageLibrary] syncDiskToDb: +${counters.foldersCreated} folders (reused ${counters.foldersReused}), +${counters.itemsAdded} items, -${counters.itemsDeleted} items`,
    );
  }
  return counters;
}

// v14：一次性数据迁移，修复 v13 引入的"根目录"子目录污染
// 详见 src/utils/migrateImageLibraryRootFolder.ts
// 启动时自动调用（initMainDatabase 末尾），幂等
export function migrateV13RootFolderBugData(): {
  changes: Array<{ id: string; oldUrl: string; newUrl: string; reason: string }>;
  deletedRootDir: boolean;
} {
  const data = loadImageLibrary();
  const imagesDir = getImagesDir();
  const items = Object.values(data.items).map((it) => ({
    id: it.id,
    url: it.url,
    folderId: it.folderId,
  }));
  const result = migrateV13RootFolderBug(items, imagesDir);
  if (result.changes.length > 0) {
    // 同步修改回 data.items
    for (const change of result.changes) {
      const row = data.items[change.id];
      if (row) row.url = change.newUrl;
    }
    saveImageLibrary(data);
    console.log(
      `[imageLibrary] v14 migrate 修复了 ${result.changes.length} 个 item:`,
      result.changes,
      result.deletedRootDir ? '(已删除空目录)' : '',
    );
  }
  return result;
}

/**
 * v21 迁移：把 DB 中旧 local://（两斜杠）URL 统一改为 local:///（三斜杠）。
 *
 * 背景：v19 把 scanImageDirectory 改为生成 local:/// 格式，
 * 但 DB 中已存的图片记录仍是旧 local:// 格式，
 * 导致 reconcileImageLibrary 和 dbUrls.has(f.url) 匹配失败。
 *
 * 规则：
 * - local://001/4.png → local:///001/4.png
 * - local://1.png → local:///1.png
 * - 已是 local:/// 格式 → 跳过
 * - 非 local:// 开头 → 跳过（http:// 等）
 *
 * 幂等：重复运行无副作用。
 */
export function migrateLocalUrlToPathBased(): void {
  const data = loadImageLibrary();
  let changed = false;
  for (const item of Object.values(data.items)) {
    if (!item.url.startsWith('local://')) continue;
    if (item.url.startsWith('local:///')) continue; // 已是新格式
    // local://xxx → local:///xxx
    const rest = item.url.replace(/^local:\/\//, '');
    item.url = `local:///${rest}`;
    changed = true;
  }
  if (changed) {
    saveImageLibrary(data);
    console.log('[imageLibrary] v21 迁移：local:// → local:///');
  }
}

// 改动 v3：资源库图片重命名 / 跨文件夹移动（DB 部分），同步 db 的 filename/url 等
export function updateImageLibraryItem(
  id: string,
  patch: { filename?: string; url?: string; folderId?: string | null; source?: 'local' | 'url' },
): ImageLibraryItemRow | null {
  const data = loadImageLibrary();
  const row = data.items[id];
  if (!row) return null;
  if (patch.filename !== undefined) row.filename = patch.filename;
  if (patch.url !== undefined) row.url = patch.url;
  if (patch.source !== undefined) row.source = patch.source;
  if (patch.folderId !== undefined) {
    // 跨文件夹移动时把 order 追加到目标 folder 末尾
    if (patch.folderId !== row.folderId) {
      const sameFolder = Object.values(data.items).filter(
        (it) => it.folderId === patch.folderId && it.id !== id,
      );
      const maxOrder = sameFolder.reduce(
        (m, it) => (typeof it.order === 'number' ? Math.max(m, it.order) : m),
        -1,
      );
      row.order = maxOrder + 1;
    }
    row.folderId = patch.folderId;
  }
  saveImageLibrary(data);
  return row;
}

// 改动 v3：拖动换顺序 — 按 ids 顺序重置 order（0, 1, 2, ...），仅对 folderId 相同的项生效
export function reorderImageLibraryItems(
  ids: string[],
  folderId: string | null,
): { ok: boolean; error?: string } {
  const data = loadImageLibrary();
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const row = data.items[id];
    if (row && row.folderId === folderId) {
      row.order = i;
    }
  }
  saveImageLibrary(data);
  return { ok: true };
}
