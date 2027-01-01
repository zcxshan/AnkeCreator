// ============================================================
// ImageLibraryPage：图片库（全局，不绑定 story）
// 高内聚：本页自包含图片库的全部 UI + 状态 + handlers
// 低耦合：仅通过 src/db/imageLibrary.ts facade 通信
//
// 功能：
// - 文件夹导航（创建/重命名/删除/进入）
// - 图片上传（本地上传 via electronAPI.saveImageLocal / URL 上传）
// - 图片管理（删除/移动/复制 URL）
// - 图片显示：<img src={url}>（local:// 和 https:// 均可）
// ============================================================

import { useState, useEffect, useCallback, useRef } from 'react';
import type { ImageLibraryFolder, ImageLibraryItem } from '../../types';
import {
  listImageLibraryFolders,
  listAllImageLibraryFolders,
  listAllImageLibraryItems,
  createImageLibraryFolder,
  renameImageLibraryFolder,
  deleteImageLibraryFolder,
  listImageLibraryItems,
  addImageLibraryItem,
  deleteImageLibraryItem,
  moveImageLibraryItem,
  updateImageLibraryItem,
  reorderImageLibraryItems,
} from '../../db/imageLibrary';
import { stripImageFilenameExtension } from '../../utils/imageFilename';
import {
  DEFAULT_NGA_UPLOAD_THREAD_URL,
  NGA_UPLOAD_INTERVAL_MIN_SEC,
  NGA_UPLOAD_INTERVAL_MAX_SEC,
  NGA_UPLOAD_INTERVAL_DEFAULT_SEC,
  clampNgaUploadIntervalSec,
  hasNgaLogin,
  parseNgaThreadFid,
  parseNgaThreadTid,
  publishImagesToThread,
  readLocalImageFile,
  uploadImageToNga,
  wait,
} from '../../utils/ngaImageUpload';
import { useSettingStore } from '../../store/settingStore';
import { openImageLightbox } from '../../store/lightboxStore';
import { useToastStore } from '../../store/toastStore';
import { Icon } from '../common/Icon';
import { LoadingSpinner, SkeletonCardGrid } from '../common/LoadingState';
import { askConfirm } from '../common/confirmPrompt';
import { Modal as BaseModal } from '../common/Modal';
import { useMarqueeSelection, MarqueeOverlay } from '../common/useMarqueeSelection';

interface Breadcrumb {
  id: string | null;
  name: string;
}

export function ImageLibraryPanel() {
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [breadcrumb, setBreadcrumb] = useState<Breadcrumb[]>([{ id: null, name: '根目录' }]);
  const [folders, setFolders] = useState<ImageLibraryFolder[]>([]);
  const [items, setItems] = useState<ImageLibraryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // 弹窗状态
  const [showNewFolderModal, setShowNewFolderModal] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renameTarget, setRenameTarget] = useState<ImageLibraryFolder | null>(null);
  const [renameText, setRenameText] = useState('');
  const [showUrlUploadModal, setShowUrlUploadModal] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<{ type: 'folder' | 'item'; id: string; name: string } | null>(null);
  // 图片编辑弹窗（名称 + URL）
  const [editItemTarget, setEditItemTarget] = useState<ImageLibraryItem | null>(null);
  const [editItemName, setEditItemName] = useState('');
  const [editItemUrl, setEditItemUrl] = useState('');
  // 改动 v3：搜索框（按图片名过滤）
  const [searchQuery, setSearchQuery] = useState('');
  // 改动 v3：拖动到文件夹时的视觉反馈
  const [folderDropHover, setFolderDropHover] = useState<string | null>(null);
  // 改动 v3：拖动换顺序时正在拖动的 item id
  const [draggingItemId, setDraggingItemId] = useState<string | null>(null);
  // 多选与批量操作
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [batchMoveOpen, setBatchMoveOpen] = useState(false);
  const [copyUrlOpen, setCopyUrlOpen] = useState(false);
  const [copyOnlyUrls, setCopyOnlyUrls] = useState(false);
  const [allFolders, setAllFolders] = useState<ImageLibraryFolder[]>([]);

  // NGA 图床：帖子 URL 编辑弹窗
  const [ngaThreadOpen, setNgaThreadOpen] = useState(false);
  const [ngaThreadInput, setNgaThreadInput] = useState('');
  // NGA 图床：批量上传进度与结果
  const [ngaUploading, setNgaUploading] = useState(false);
  const [ngaProgress, setNgaProgress] = useState<{
    done: number;
    total: number;
    waiting: number;
    currentName: string;
  } | null>(null);
  const [ngaResults, setNgaResults] = useState<
    Array<{ name: string; url?: string; error?: string }> | null
  >(null);
  // NGA 图床区块折叠态（持久化；小窗口时收起可多露出一行图片）
  const [ngaBarCollapsed, setNgaBarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('anke:imageLibrary:ngaCollapsed') === '1';
    } catch {
      return false;
    }
  });
  const toggleNgaBar = () => {
    setNgaBarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('anke:imageLibrary:ngaCollapsed', next ? '1' : '0');
      } catch {
        // 忽略存储失败
      }
      return next;
    });
  };

  // NGA 图床配置（持久化在设置里）
  const ngaThreadUrl = useSettingStore((s) => s.ngaUploadThreadUrl);
  const setNgaThreadUrl = useSettingStore((s) => s.setNgaUploadThreadUrl);
  const ngaConvertWebp = useSettingStore((s) => s.ngaUploadConvertWebp);
  const setNgaConvertWebp = useSettingStore((s) => s.setNgaUploadConvertWebp);
  const ngaWatermark = useSettingStore((s) => s.ngaUploadWatermark);
  const setNgaWatermark = useSettingStore((s) => s.setNgaUploadWatermark);
  const ngaUploadIntervalSec = useSettingStore((s) => s.ngaUploadIntervalSec);
  const setNgaUploadIntervalSec = useSettingStore((s) => s.setNgaUploadIntervalSec);
  const effectiveIntervalSec = clampNgaUploadIntervalSec(ngaUploadIntervalSec);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      // v13 修复:在 listImageLibraryItems 前调一次 reconcile,修复被污染的旧数据
      // (handleLocalUpload 的 folders.find bug 导致部分图片物理在根,DB 标 001)
      // reconcile 后再 list,根目录不会再显示这些被误标为子目录的图片
      try {
        const reconcileRes = await window.electronAPI?.reconcileLibrary?.();
        if (reconcileRes?.changes && reconcileRes.changes.length > 0) {
          console.log('[资源库] reconcile 修正了', reconcileRes.changes.length, '个 item:', reconcileRes.changes);
        }
      } catch (e) {
        console.warn('[资源库] reconcile 失败（继续加载）:', e);
      }

      // 全量同步磁盘 data/images → DB（folders + items 一次性完成）
      // - 递归识别用户直接放入 data/images 的文件夹（含嵌套子目录）为 DB folder
      // - 磁盘有但 DB 没有的图片 → 自动入库为 local item
      // - DB 有但磁盘没有且 source='local' 的图片 → 从 DB 删除（source='url' 不动）
      // 替代原有的"扫描当前目录 + 串行 addImageLibraryItem"逻辑：
      // - 原逻辑只扫当前 currentFolderId 对应目录，新逻辑全量扫描整个 data/images
      // - 原逻辑只增不删，新逻辑同时处理新增和删除
      // - 原逻辑串行 N 次 IPC，新逻辑 1 次 IPC 在主进程内完成
      try {
        const syncRes = await window.electronAPI?.syncDiskToDb?.();
        if (
          syncRes?.ok &&
          (syncRes.foldersCreated > 0 ||
            syncRes.itemsAdded > 0 ||
            syncRes.itemsDeleted > 0)
        ) {
          console.log(
            `[资源库] syncDiskToDb: +${syncRes.foldersCreated} folders (reused ${syncRes.foldersReused}), +${syncRes.itemsAdded} items, -${syncRes.itemsDeleted} items`,
          );
        }
      } catch (e) {
        console.warn('[资源库] syncDiskToDb 失败（继续加载）:', e);
      }

      // 同步后拉取 folders + items（已含同步结果）
      const [fs, its] = await Promise.all([
        listImageLibraryFolders(currentFolderId),
        listImageLibraryItems(currentFolderId),
      ]);
      setFolders(fs);
      setItems(its);
      // 目录切换/同步后清理已不存在的选中项
      setSelectedIds((prev) => prev.filter((id) => its.some((it) => it.id === id)));
    } catch (e) {
      setError((e as Error).message || '加载失败');
    } finally {
      setLoading(false);
    }
  }, [currentFolderId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleEnterFolder = (folder: ImageLibraryFolder) => {
    setCurrentFolderId(folder.id);
    setBreadcrumb((prev) => [...prev, { id: folder.id, name: folder.name }]);
    setSelectedIds([]);
  };

  const handleNavigateTo = (idx: number) => {
    const target = breadcrumb[idx];
    setCurrentFolderId(target.id);
    setBreadcrumb(breadcrumb.slice(0, idx + 1));
    setSelectedIds([]);
  };

  const handleCreateFolder = async () => {
    const name = newFolderName.trim();
    if (!name) return;
    try {
      await createImageLibraryFolder({ name, parentId: currentFolderId });
      setShowNewFolderModal(false);
      setNewFolderName('');
      await refresh();
    } catch (e) {
      setError((e as Error).message || '创建文件夹失败');
    }
  };

  const handleRenameFolder = async () => {
    if (!renameTarget) return;
    const name = renameText.trim();
    if (!name) return;
    try {
      await renameImageLibraryFolder(renameTarget.id, name);
      setRenameTarget(null);
      setRenameText('');
      await refresh();
    } catch (e) {
      setError((e as Error).message || '重命名失败');
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      if (deleteTarget.type === 'folder') {
        // v36: 子目录删除二次确认
        // 统计该文件夹及所有子文件夹下的图片数,告知用户将删除多少张图
        try {
          const allFolders = await listAllImageLibraryFolders();
          const allItems = await listAllImageLibraryItems();
          // 收集目标文件夹及其所有后代文件夹 id
          const folderIds = new Set<string>([deleteTarget.id]);
          let changed = true;
          while (changed) {
            changed = false;
            for (const f of allFolders) {
              if (f.parentId && folderIds.has(f.parentId) && !folderIds.has(f.id)) {
                folderIds.add(f.id);
                changed = true;
              }
            }
          }
          // 统计子项数
          const itemCount = allItems.filter((it) => it.folderId && folderIds.has(it.folderId)).length;
          const subFolderCount = folderIds.size - 1;  // 不含自己
          const msg =
            `确定要删除文件夹「${deleteTarget.name}」吗？\n` +
            `将删除 ${itemCount} 张图片` +
            (subFolderCount > 0 ? `、${subFolderCount} 个子文件夹` : '') +
            `（同时清理磁盘文件），此操作不可撤销。`;
          const ok = await askConfirm({
            title: '删除文件夹',
            message: msg,
            confirmText: '删除',
            danger: true,
          });
          if (!ok) {
            setDeleteTarget(null);
            return;
          }
        } catch (e) {
          console.warn('统计子目录信息失败，继续删除:', e);
        }
        await deleteImageLibraryFolder(deleteTarget.id);
      } else {
        // 找到 item（用于读取 url 来决定是否要删磁盘文件）
        const item = items.find((i) => i.id === deleteTarget.id);
        // 1. 删 DB 记录（磁盘扫描项在 DB 里没记录，会返回 false，但不会抛错）
        await deleteImageLibraryItem(deleteTarget.id);
        // 2. 删磁盘文件（仅 local:// 协议，URL 上传的图片跳过）
        // v25 修复：失败时不再静默 console.warn，改用 setError 弹窗提示
        const targetUrl = item?.url;
        if (targetUrl && targetUrl.startsWith('local://') && window.electronAPI?.deleteImageLocal) {
          try {
            const res = await window.electronAPI.deleteImageLocal({ url: targetUrl });
            if (!res?.ok) {
              setError(`图片记录已删除，但磁盘文件清理失败：${res?.error || '未知错误'}`);
            }
          } catch (e) {
            setError(`图片记录已删除，但磁盘文件清理异常：${(e as Error).message || '未知错误'}`);
          }
        }
      }
      setDeleteTarget(null);
      await refresh();
    } catch (e) {
      setError((e as Error).message || '删除失败');
    }
  };

  const handleLocalUpload = async () => {
    if (!window.electronAPI?.selectImage || !window.electronAPI?.saveImageLocal) {
      setError('本地上传仅支持桌面端 Electron 环境');
      return;
    }
    try {
      // 改动 6：批量选择多张图片
      const selected = await window.electronAPI.selectImage({ multiple: true });
      if (!selected) return;
      const list = Array.isArray(selected) ? selected : [selected];
      if (list.length === 0) return;

      // 改动 7：传 folderId + folderName 让保存到对应子目录
      // v13 修复：直接用 currentFolderId + breadcrumb,不再 folders.find
      // 之前 bug：folders 是 currentFolderId 的子目录列表,在子目录列表里找 currentFolderId 永远找不到
      //           → folderId 变成 null → saveImageLocal 写入根目录
      //           → 但 addImageLibraryItem 仍用 currentFolderId (001) 写 DB
      //           → 物理在根,DB 标 001 (数据污染)
      // v14 修复:根目录时不传 folderName(否则会创建"根目录"子目录污染)
      // 只有在子目录时才需要 folderName(folderId 优先,fallback 到 folderName)
      const folderId = currentFolderId;
      const folderName = currentFolderId
        ? breadcrumb[breadcrumb.length - 1]?.name
        : undefined;

      let successCount = 0;
      let failCount = 0;
      let firstError = '';
      for (const item of list) {
        const { buffer, filename } = item;
        const res = await window.electronAPI.saveImageLocal({
          buffer,
          filename,
          mimeType: item.mimeType,
          folderId,
          folderName,
        });
        if (res.ok && res.url) {
          // 改动 v3：filename 用磁盘真实文件名（与 data/images 下保存的一致），
          // 防止用户上传 foo.png 但磁盘存为 foo (1).png（重名时）导致 UI/磁盘不一致。
          const urlBasename = res.url.replace(/^local:\/\/[^/]*\//, '').replace(/^local:\/\//, '');
          // 改动 v5：UI 显示名去扩展名（磁盘/URL 仍保留扩展名）
          const displayName = stripImageFilenameExtension(urlBasename || filename);
          await addImageLibraryItem({
            folderId: currentFolderId,
            url: res.url,
            filename: displayName,
            source: 'local',
          });
          successCount++;
        } else {
          failCount++;
          if (!firstError) firstError = res.error || '本地保存失败';
        }
      }
      if (failCount > 0) {
        setError(`${successCount} 张成功，${failCount} 张失败（${firstError}）`);
      } else {
        setError('');
      }
      await refresh();
    } catch (e) {
      setError((e as Error).message || '本地上传失败');
    }
  };

  const handleUrlUpload = async () => {
    const text = urlInput.trim();
    if (!text) return;
    // 支持两种格式（每行一个）：
    // 1) name:url   （自定义文件名）
    // 2) url        （省略名字时自动从 URL 推断）
    const lines = text
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    if (lines.length === 0) return;
    let successCount = 0;
    let failCount = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      // 解析 name:url：第一个冒号后必须是 / 开头（如 https:// 中的 ://）才视为 URL 自带协议，
      // 否则视为 name:url 自定义分隔符。
      const colonIdx = line.indexOf(':');
      let name: string;
      let url: string;
      if (colonIdx > 0) {
        const after = line.slice(colonIdx + 1).trim();
        if (/^\/\//.test(after)) {
          // 冒号后是 // 开头（如 https://...）→ 整行视为纯 URL
          url = line;
          name = (url.split('/').pop() || `image_${i + 1}`).split('?')[0] || `image_${i + 1}`;
        } else {
          // 冒号后不是 // → 视为 name:url
          name = line.slice(0, colonIdx).trim();
          url = after;
        }
      } else {
        url = line;
        name = (url.split('/').pop() || `image_${i + 1}`).split('?')[0] || `image_${i + 1}`;
      }
      try {
        // 改动 v5：UI 显示名去扩展名（URL 仍保留）
        const displayName = stripImageFilenameExtension(name);
        await addImageLibraryItem({
          folderId: currentFolderId,
          url,
          filename: displayName,
          source: 'url',
        });
        // 改动 v5：同步写入 .urls.json（每个文件夹独立维护）
        // 失败不影响主流程（DB 已记录，UI 可用）
        // v13 修复：直接用 breadcrumb 拿 folderName,不再 folders.find
        // (folders 是 currentFolderId 的子目录列表,不是 currentFolderId 本身)
        // v14 修复:根目录时不传 folderName(否则会创建"根目录"子目录污染 .urls.json)
        const folderName = currentFolderId
          ? breadcrumb[breadcrumb.length - 1]?.name
          : undefined;
        try {
          // v11 修复:同时传 folderId 和 folderName,folderId 优先
          // 解决嵌套子目录(001/002)URL 记录错位写入 002/ 而非 001/002/ 的问题
          await window.electronAPI?.appendUrlRecord?.({
            folderId: currentFolderId,
            folderName,
            record: { url, filename: displayName, created_at: new Date().toISOString() },
          });
        } catch (e) {
          console.warn('写入 .urls.json 失败（不影响主流程）:', e);
        }
        successCount++;
      } catch (e) {
        console.error('URL 上传失败:', url, e);
        failCount++;
      }
    }
    if (failCount > 0) {
      setError(`${successCount} 条成功，${failCount} 条失败`);
    } else {
      setError('');
    }
    setShowUrlUploadModal(false);
    setUrlInput('');
    await refresh();
  };

  const copyText = async (text: string): Promise<boolean> => {
    // 桌面端优先走主进程剪贴板（file:// 页面下 navigator.clipboard 可能不可用）
    try {
      const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
      if (api?.writeClipboard) {
        const ok = await api.writeClipboard(text);
        if (ok) return true;
      }
    } catch {
      // ignore
    }
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  };

  const handleCopyUrl = async (url: string) => {
    const ok = await copyText(url);
    if (ok) {
      setError('');
      useToastStore.getState().showToast('已复制图片 URL', 'success');
    } else {
      setError(`复制失败，请手动复制：${url}`);
    }
  };

  // ---------------- 多选与批量操作 ----------------
  // 搜索过滤结果先算出来，供全选/批量操作复用
  const filteredItems = searchQuery.trim()
    ? items.filter((i) => i.filename.toLowerCase().includes(searchQuery.trim().toLowerCase()))
    : items;
  const selectedItems = items.filter((i) => selectedIds.includes(i.id));
  /** 只有真正的本地文件才能上传到 NGA 图床 */
  const selectedLocalItems = selectedItems.filter(
    (i) => i.source === 'local' && i.url.startsWith('local://'),
  );
  const allFilteredSelected =
    filteredItems.length > 0 && filteredItems.every((i) => selectedIds.includes(i.id));

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleSelectAll = () => {
    if (allFilteredSelected) {
      setSelectedIds((prev) => prev.filter((id) => !filteredItems.some((i) => i.id === id)));
    } else {
      setSelectedIds((prev) => [...new Set([...prev, ...filteredItems.map((i) => i.id)])]);
    }
  };

  const handleBatchCopy = () => {
    if (selectedItems.length === 0) return;
    setCopyOnlyUrls(false);
    setCopyUrlOpen(true);
  };

  const copyUrlText = selectedItems
    .map((i) => (copyOnlyUrls ? i.url : `${i.filename}:${i.url}`))
    .join('\n');

  const handleConfirmCopyUrls = async () => {
    const ok = await copyText(copyUrlText);
    if (ok) {
      useToastStore.getState().showToast(
        copyOnlyUrls
          ? `已复制 ${selectedItems.length} 个 URL`
          : `已复制 ${selectedItems.length} 条图片名称与 URL`,
        'success',
      );
      setError('');
      setCopyUrlOpen(false);
    } else {
      setError(`批量复制失败，请手动复制：\n${copyUrlText}`);
    }
  };

  const { rect: marqueeRect, containerRef: imageGridRef } = useMarqueeSelection<HTMLDivElement>({
    enabled: filteredItems.length > 0,
    allowFromItem: true,
    onMarquee: (ids, additive) => {
      setSelectedIds((prev) => (additive ? [...new Set([...prev, ...ids])] : ids));
    },
  });

  const handleBatchDelete = async () => {
    setBatchDeleteOpen(false);
    const targets = [...selectedItems];
    let failed = 0;
    for (const item of targets) {
      try {
        await deleteImageLibraryItem(item.id);
        if (item.url.startsWith('local://') && window.electronAPI?.deleteImageLocal) {
          try {
            await window.electronAPI.deleteImageLocal({ url: item.url });
          } catch {
            // 磁盘清理失败不阻塞批量删除
          }
        }
      } catch {
        failed++;
      }
    }
    setSelectedIds([]);
    await refresh();
    if (failed > 0) setError(`批量删除完成：${targets.length - failed} 张成功，${failed} 张失败`);
    else setError('');
  };

  const openBatchMove = async () => {
    try {
      setAllFolders(await listAllImageLibraryFolders());
    } catch {
      setAllFolders([]);
    }
    setBatchMoveOpen(true);
  };

  const handleBatchMove = async (folderId: string | null) => {
    const targets = [...selectedItems];
    for (const item of targets) {
      try {
        await moveImageLibraryItem(item.id, folderId);
      } catch (e) {
        setError((e as Error).message || '批量移动失败');
        break;
      }
    }
    setBatchMoveOpen(false);
    setSelectedIds([]);
    await refresh();
  };

  // ---------------- 图片编辑（名称 + URL） ----------------
  const openEditItem = (item: ImageLibraryItem) => {
    setEditItemTarget(item);
    setEditItemName(item.filename);
    setEditItemUrl(item.url);
  };

  const closeEditItem = () => {
    setEditItemTarget(null);
    setEditItemName('');
    setEditItemUrl('');
  };

  const handleSaveItemDetails = async () => {
    const target = editItemTarget;
    if (!target) return;
    const name = stripImageFilenameExtension(editItemName.trim());
    const url = editItemUrl.trim();
    if (!name) {
      setError('名称不能为空');
      return;
    }
    if (!url) {
      setError('URL 不能为空');
      return;
    }
    const nameChanged = name !== target.filename;
    const urlChanged = url !== target.url;
    if (!nameChanged && !urlChanged) {
      closeEditItem();
      return;
    }
    try {
      const isOldLocal = target.source === 'local' && target.url.startsWith('local://');
      const newIsLocal = url.startsWith('local://');
      if (!urlChanged && nameChanged && isOldLocal && window.electronAPI?.renameImageLocal) {
        // 仅改名且为本地图片：同步重命名磁盘文件
        const res = await window.electronAPI.renameImageLocal({
          oldUrl: target.url,
          newFilename: name,
        });
        if (res.ok && res.newUrl) {
          await updateImageLibraryItem(target.id, { filename: name, url: res.newUrl });
        } else {
          setError(res.error || '磁盘重命名失败');
          return;
        }
      } else {
        await updateImageLibraryItem(target.id, {
          filename: name,
          url,
          source: newIsLocal ? 'local' : 'url',
        });
        // 本地图片改为外链：清理旧磁盘文件，避免下次磁盘同步重复入库
        if (urlChanged && isOldLocal && !newIsLocal && window.electronAPI?.deleteImageLocal) {
          try {
            await window.electronAPI.deleteImageLocal({ url: target.url });
          } catch {
            // 忽略磁盘清理失败
          }
        }
      }
      closeEditItem();
      await refresh();
    } catch (e) {
      setError((e as Error).message || '保存失败');
    }
  };

  // ---------------- NGA 图床 ----------------
  const openNgaThreadEditor = () => {
    setNgaThreadInput(ngaThreadUrl);
    setNgaThreadOpen(true);
  };

  const handleSaveNgaThread = () => {
    const v = ngaThreadInput.trim();
    if (!/^https?:\/\//i.test(v)) {
      setError('请输入完整的 http(s) 帖子链接');
      return;
    }
    if (!parseNgaThreadTid(v)) {
      setError('帖子链接需包含 tid 参数，例如 https://bbs.nga.cn/read.php?tid=48119302');
      return;
    }
    setNgaThreadUrl(v);
    setNgaThreadOpen(false);
    setError('');
    useToastStore.getState().showToast('NGA 图床帖子已更新', 'success');
  };

  /**
   * 批量上传选中的本地图片到 NGA 图床：
   * - 每张之间按用户设置的等待时间间隔（1~30 秒，默认 3 秒）
   * - 全部上传完成后，统一发一条图片回复到图床帖子（NGA 附件只有随帖子发布后才可访问）
   * - 发布成功后把图库记录改为 NGA 站内链接，并清理本地文件
   */
  const handleNgaUpload = async () => {
    if (ngaUploading) return;
    if (!hasNgaLogin()) {
      setError('未登录 NGA：请先到「设置 → NGA 登录态」完成登录，再使用 NGA 图床上传');
      return;
    }
    if (!window.electronAPI?.ngaUploadImage || !window.electronAPI?.readAsDataUrl) {
      setError('NGA 图床上传仅支持桌面版；安卓端可先用「本地上传」保存到设备');
      return;
    }
    if (selectedLocalItems.length === 0) {
      setError('请先勾选要上传的本地图片（URL 图片无需上传）');
      return;
    }
    const tid = parseNgaThreadTid(ngaThreadUrl);
    if (!tid) {
      setError('图床帖子链接无效：缺少 tid，请点击「更换」填写完整帖子地址');
      return;
    }
    const fid = parseNgaThreadFid(ngaThreadUrl);
    const targets = [...selectedLocalItems];
    const intervalMs = effectiveIntervalSec * 1000;
    const ok = await askConfirm({
      title: '上传并发布到 NGA 图床',
      message:
        `将依次上传 ${targets.length} 张本地图片（每张间隔 ${effectiveIntervalSec} 秒，可在 NGA 图床面板调整 1~30 秒），上传完成后会向帖子 ` +
        `tid=${tid} 发送一条回复，正文按「图片名称:url」逐行列出这些图片（每行末尾仅换行，不加逗号；NGA 要求附件随帖子发布后才可访问）。\n` +
        `发布成功后，图库中这些图片会改为 NGA 站内链接，本地文件将被清理。`,
      confirmText: '开始上传并发布',
    });
    if (!ok) return;

    setNgaUploading(true);
    setNgaResults(null);
    setError('');
    const results: Array<{ name: string; url?: string; error?: string }> = [];
    const uploaded: Array<{
      item: ImageLibraryItem;
      fileName: string;
      attachment: string;
      checkCode: string;
      imagePath: string;
    }> = [];
    let lastStart = 0;
    try {
      for (let idx = 0; idx < targets.length; idx++) {
        const item = targets[idx];
        if (idx > 0) {
          let waitMs = Math.max(0, intervalMs - (Date.now() - lastStart));
          while (waitMs > 0) {
            setNgaProgress({
              done: idx,
              total: targets.length,
              waiting: Math.ceil(waitMs / 1000),
              currentName: item.filename,
            });
            const step = Math.min(500, waitMs);
            await wait(step);
            waitMs -= step;
          }
        }
        lastStart = Date.now();
        setNgaProgress({
          done: idx,
          total: targets.length,
          waiting: 0,
          currentName: item.filename,
        });
        try {
          const file = await readLocalImageFile(item.url, item.filename);
          if (!file) throw new Error('读取本地图片失败');
          const res = await uploadImageToNga(file, { fid: fid || undefined, tid });
          if (!res.ok || !res.attachment || !res.checkCode || !res.imagePath) {
            throw new Error(res.error || '上传失败');
          }
          uploaded.push({
            item,
            fileName: item.filename,
            attachment: res.attachment,
            checkCode: res.checkCode,
            imagePath: res.imagePath,
          });
        } catch (e) {
          results.push({ name: item.filename, error: (e as Error).message || '上传失败' });
        }
      }

      // 2) 统一发布一条图片回复，附件随回复一起提交后才可访问
      if (uploaded.length > 0) {
        setNgaProgress({
          done: uploaded.length,
          total: targets.length,
          waiting: 0,
          currentName: '正在把图片发布到帖子…',
        });
        const pub = await publishImagesToThread(
          uploaded.map((u) => ({
            fileName: u.fileName,
            attachment: u.attachment,
            checkCode: u.checkCode,
            imagePath: u.imagePath,
          })),
        );
        if (pub.ok) {
          for (const u of uploaded) {
            const url = `https://img.nga.cn/attachments/${u.imagePath}`;
            try {
              await updateImageLibraryItem(u.item.id, { url, source: 'url' });
              if (window.electronAPI?.deleteImageLocal) {
                try {
                  await window.electronAPI.deleteImageLocal({ url: u.item.url });
                } catch {
                  // 忽略磁盘清理失败
                }
              }
              results.push({ name: u.item.filename, url });
            } catch (e) {
              results.push({
                name: u.item.filename,
                error: `已发布到帖子，但图库链接更新失败：${(e as Error).message || '未知错误'}`,
              });
            }
          }
        } else {
          for (const u of uploaded) {
            results.push({
              name: u.item.filename,
              error: `图片已上传，但发布到帖子失败：${pub.error || '未知错误'}`,
            });
          }
        }
      }
    } finally {
      setNgaUploading(false);
      setNgaProgress(null);
      setSelectedIds([]);
      setNgaResults(results);
      await refresh();
    }
    const okCount = results.filter((r) => r.url).length;
    useToastStore
      .getState()
      .showToast(
        `NGA 图床完成：成功 ${okCount} 张，失败 ${results.length - okCount} 张`,
        okCount > 0 ? 'success' : 'error',
      );
  };

  // 改动 v3：拖动到文件夹
  const handleItemDragStart = (e: React.DragEvent, itemId: string) => {
    e.dataTransfer.setData('text/plain', itemId);
    e.dataTransfer.effectAllowed = 'move';
    setDraggingItemId(itemId);
  };
  const handleItemDragEnd = () => {
    setDraggingItemId(null);
    setFolderDropHover(null);
  };
  const handleFolderDragOver = (e: React.DragEvent, folderId: string) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    if (folderDropHover !== folderId) setFolderDropHover(folderId);
  };
  const handleFolderDragLeave = (e: React.DragEvent) => {
    e.stopPropagation();
    // 拖到子元素（图标/文字）上会触发 dragleave，用 relatedTarget 判断是否真的离开容器
    const related = e.relatedTarget as Node | null;
    if (related && (e.currentTarget as Node).contains(related)) return;
    setFolderDropHover(null);
  };
  const handleFolderDrop = async (e: React.DragEvent, folderId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setFolderDropHover(null);
    const itemId = e.dataTransfer.getData('text/plain');
    if (!itemId) return;
    // 拖拽数据来自文档列表时带的是 section id，不是图片 id；找不到图片就直接忽略
    const item = items.find((i) => i.id === itemId);
    if (!item || item.folderId === folderId) return;
    try {
      // moveImageLibraryItem 在 db-main.ts 中同步搬移磁盘文件（local:// 图片）
      // URL 图片只改 DB 记录（无磁盘文件）
      await moveImageLibraryItem(item.id, folderId);
      await refresh();
    } catch (e) {
      setError((e as Error).message || '移动失败');
    }
  };

  // v9 新增：拖动到根目录（在子目录时把图片拖到面包屑或专用 drop zone）
  const handleRootDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    // 用特殊字符串 '__root__' 标记根目录 hover（避免和 folderId 冲突）
    if (folderDropHover !== '__root__') setFolderDropHover('__root__');
  };
  const handleRootDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setFolderDropHover(null);
    const itemId = e.dataTransfer.getData('text/plain');
    if (!itemId) return;
    const item = items.find((i) => i.id === itemId);
    if (!item || item.folderId === null || item.folderId === undefined) return;
    try {
      // 拖到根目录：folderId 设为 null
      await moveImageLibraryItem(item.id, null);
      await refresh();
    } catch (e) {
      setError((e as Error).message || '移动到根目录失败');
    }
  };

  // 改动 v3：拖动换顺序（在图片卡之间）
  const handleItemDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
  };
  const handleItemDrop = async (e: React.DragEvent, targetId: string) => {
    e.preventDefault();
    e.stopPropagation();
    const sourceId = e.dataTransfer.getData('text/plain');
    if (!sourceId || sourceId === targetId) return;
    const visible = filteredItems;
    const ids = visible.map((i) => i.id);
    const fromIdx = ids.indexOf(sourceId);
    const toIdx = ids.indexOf(targetId);
    if (fromIdx < 0 || toIdx < 0) return;
    ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, sourceId);
    try {
      await reorderImageLibraryItems(ids, currentFolderId);
      await refresh();
    } catch (e) {
      setError((e as Error).message || '排序失败');
    }
  };

  // 改动 v3：搜索过滤（按图片名 includes）
  // 注意：filteredItems 在「多选与批量操作」区块已提前声明（供全选使用）

  return (
    <div
      className="text-[var(--an-ink)] flex-1 h-full w-full min-h-0 flex flex-col overflow-hidden relative"
    >
      {/* 工具栏（返回按钮+标题由外壳 ResourceLibraryPage 提供） */}
      <div
        className="shrink-0 flex items-center justify-between gap-2 px-2.5 sm:px-5 py-2 flex-wrap"
        style={{ borderBottom: '2px solid var(--an-ink)' }}
      >
        {/* 改动 v3：搜索框 */}
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="搜索图片名"
          className="text-[var(--an-ink)] outline-none px-3 h-7 rounded-full text-[12.5px] w-full sm:w-60"
          style={{ background: 'var(--an-card)', border: '1.5px solid var(--an-ink-faint)' }}
        />
        <div className="flex items-center gap-1.5 flex-wrap">
        <button
          onClick={() => setShowNewFolderModal(true)}
          className="text-[var(--an-ink)] px-2.5 h-7 rounded-full text-[12px] transition-colors"
          style={{ background: 'var(--an-card)', border: '1.5px solid var(--an-ink)' }}
          onMouseEnter={(e) => { e.currentTarget.style.transform = 'translateY(-1px)'; }}
          onMouseLeave={(e) => { e.currentTarget.style.transform = ''; }}
        >
          <span className="inline-flex items-center gap-1"><Icon name="folder" size={13} /> 新建文件夹</span>
        </button>
        <button
          onClick={handleLocalUpload}
          className="px-2.5 h-7 rounded-full text-[12px] font-semibold transition-colors inline-flex items-center gap-1"
          style={{ background: 'var(--an-pink)', color: '#3a2340', border: '1.5px solid var(--an-ink)' }}
        >
          <Icon name="camera" size={13} /> 本地上传
        </button>
        <button
          onClick={() => setShowUrlUploadModal(true)}
          className="text-[var(--an-ink)] px-2.5 h-7 rounded-full text-[12px] transition-colors"
          style={{ background: 'var(--an-card)', border: '1.5px solid var(--an-ink)' }}
        >
          <span className="inline-flex items-center gap-1"><Icon name="link" size={13} /> URL 上传</span>
        </button>
        </div>
      </div>

      {/* NGA 图床：功能特殊，单独一块；可折叠（默认展开，收起后只保留一行标题） */}
      <div
        className="shrink-0 mx-2.5 sm:mx-5 mt-2 px-2.5 py-1.5"
        style={{
          background: 'var(--an-sky-soft)',
          border: '1.5px dashed var(--an-ink)',
          borderRadius: 'var(--an-radius-sm)',
        }}
      >
        {/* 标题行：点击标题/按钮折叠或展开 */}
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={toggleNgaBar}
            aria-expanded={!ngaBarCollapsed}
            title={ngaBarCollapsed ? '展开 NGA 图床' : '折叠 NGA 图床'}
            className="inline-flex items-center gap-1 text-[12.5px] font-bold shrink-0 py-1 -my-1"
            style={{ fontFamily: 'var(--an-font-display)', color: 'var(--an-ink)' }}
          >
            <Icon name="upload" size={13} /> NGA 图床
            <Icon name={ngaBarCollapsed ? 'chevronRight' : 'chevronDown'} size={12} />
          </button>
          <span
            className="text-[11.5px] text-[var(--an-ink-soft)] min-w-0 flex-1 truncate"
            title={ngaThreadUrl || DEFAULT_NGA_UPLOAD_THREAD_URL}
          >
            帖子：{ngaThreadUrl || DEFAULT_NGA_UPLOAD_THREAD_URL}
          </span>
          {selectedLocalItems.length > 0 && (
            <span className="text-[11px] shrink-0 text-[var(--an-ink-soft)]">
              已选本地 {selectedLocalItems.length} 张
            </span>
          )}
          <button
            type="button"
            onClick={toggleNgaBar}
            className="text-[11px] px-2.5 min-h-[28px] inline-flex items-center rounded-full shrink-0 text-[var(--an-ink)] active:scale-95"
            style={{ background: 'var(--an-card)', border: '1.5px solid var(--an-ink)' }}
          >
            {ngaBarCollapsed ? '展开' : '收起'}
          </button>
        </div>

        {!ngaBarCollapsed && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-1.5 mt-1.5 border-t border-t-[color:var(--an-ink-faint)]">
            <button
              onClick={openNgaThreadEditor}
              className="px-2.5 min-h-[28px] inline-flex items-center rounded-full text-[11px] text-[var(--an-ink)] active:scale-95"
              style={{ background: 'var(--an-card)', border: '1.5px solid var(--an-ink)' }}
              title="查看或更换作为 NGA 图床的帖子链接"
            >
              更换帖子
            </button>
            <label className="text-[11.5px] flex items-center gap-1">
              水印
              <select
                value={ngaWatermark ? '1' : '0'}
                onChange={(e) => setNgaWatermark(e.target.value === '1')}
                className="text-[11px] px-1.5 h-7 rounded-full outline-none"
                style={{ background: 'var(--an-card)', border: '1.5px solid var(--an-ink)' }}
                title="默认无水印；NGA 最终仍会遵循账号的上传设置"
              >
                <option value="0">默认无水印</option>
                <option value="1">默认加水印</option>
              </select>
            </label>
            <label className="text-[11.5px] flex items-center gap-1">
              格式
              <select
                value={ngaConvertWebp ? '1' : '0'}
                onChange={(e) => setNgaConvertWebp(e.target.value === '1')}
                className="text-[11px] px-1.5 h-7 rounded-full outline-none"
                style={{ background: 'var(--an-card)', border: '1.5px solid var(--an-ink)' }}
                title="默认转 webp，可显著减小上传体积"
              >
                <option value="1">默认转 webp</option>
                <option value="0">保持原格式</option>
              </select>
            </label>
            <label
              className="text-[11.5px] flex items-center gap-1"
              title={`每张图片上传完成后的等待时间，可设置 ${NGA_UPLOAD_INTERVAL_MIN_SEC}~${NGA_UPLOAD_INTERVAL_MAX_SEC} 秒（默认 ${NGA_UPLOAD_INTERVAL_DEFAULT_SEC} 秒）`}
            >
              等待
              <input
                type="number"
                min={NGA_UPLOAD_INTERVAL_MIN_SEC}
                max={NGA_UPLOAD_INTERVAL_MAX_SEC}
                step={1}
                value={effectiveIntervalSec}
                onChange={(e) => {
                  const raw = e.target.value;
                  if (raw === '') return;
                  setNgaUploadIntervalSec(Number(raw));
                }}
                onBlur={(e) => {
                  setNgaUploadIntervalSec(clampNgaUploadIntervalSec(e.target.value));
                }}
                className="text-[11px] px-1 h-7 rounded-full outline-none text-center"
                style={{
                  width: 46,
                  background: 'var(--an-card)',
                  border: '1.5px solid var(--an-ink)',
                }}
                aria-label="NGA 图床上传等待时间（秒）"
              />
              秒
            </label>
            <button
              onClick={handleNgaUpload}
              disabled={ngaUploading || selectedLocalItems.length === 0}
              className="px-2.5 h-7 rounded-full text-[11px] font-semibold disabled:opacity-50 shrink-0 inline-flex items-center gap-1 active:scale-95"
              style={{ background: 'var(--an-pink)', color: '#3a2340', border: '1.5px solid var(--an-ink)' }}
              title={
                selectedLocalItems.length === 0
                  ? '请先在下方勾选本地图片'
                  : `上传选中的 ${selectedLocalItems.length} 张本地图片，并向帖子发送一条图片回复（每张间隔 ${effectiveIntervalSec} 秒）`
              }
            >
              {ngaUploading ? (
                <>
                  <LoadingSpinner size={11} />
                  上传中…
                </>
              ) : (
                `上传并发布（${selectedLocalItems.length}）`
              )}
            </button>
          </div>
        )}
        {ngaProgress && (
          <div className="text-[11.5px] text-[var(--an-ink-soft)] pt-1">
            {ngaProgress.waiting > 0
              ? `${ngaProgress.done}/${ngaProgress.total} 已完成，等待 ${ngaProgress.waiting}s 后上传「${ngaProgress.currentName}」`
              : ngaProgress.currentName.startsWith('正在把图片')
                ? ngaProgress.currentName
                : `正在上传 ${ngaProgress.done + 1}/${ngaProgress.total}：${ngaProgress.currentName}`}
          </div>
        )}
      </div>

      {/* 面包屑（路径过深时可横向滚动） */}
      <div className="shrink-0 text-[var(--an-ink-soft)] flex items-center gap-1 px-2.5 sm:px-5 py-1.5 text-[12.5px] overflow-x-auto an-scroll-x whitespace-nowrap">
        {breadcrumb.map((b, idx) => (
          <span key={`${b.id ?? 'root'}-${idx}`} className="flex items-center gap-1">
            {idx > 0 && <span className="mx-1">/</span>}
            <button
              onClick={() => handleNavigateTo(idx)}
              className="hover:underline px-1.5 py-1 -my-1 rounded-md hover:bg-[var(--bg-hover)]"
              style={{ color: idx === breadcrumb.length - 1 ? 'var(--an-ink)' : 'var(--an-ink-soft)' }}
            >
              {b.name}
            </button>
          </span>
        ))}
      </div>

      {/* 多选工具条：全选 / 批量复制 / 批量移动 / 批量删除 */}
      {selectedIds.length > 0 && (
        <div
          className="absolute bottom-3 left-1/2 -translate-x-1/2 z-30 w-[calc(100%-16px)] max-w-[760px] px-3 py-2 flex flex-wrap items-center gap-2 text-[12px]"
          style={{
            background: 'var(--an-lemon-soft)',
            border: '2px solid var(--an-ink)',
            borderRadius: 'var(--an-radius-sm)',
            boxShadow: '0 4px 0 var(--an-ink), var(--an-shadow-soft)',
          }}
        >
          <span className="font-bold">已选 {selectedIds.length} 张</span>
          <span className="text-[var(--an-ink-soft)]">（其中本地 {selectedLocalItems.length} 张）</span>
          <span className="flex-1" />
          <button
            onClick={toggleSelectAll}
            className="px-3 py-1.5 rounded-full active:scale-95"
            style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)' }}
          >
            {allFilteredSelected ? '取消全选' : '全选'}
          </button>
          <button
            onClick={handleBatchCopy}
            className="px-3 py-1.5 rounded-full active:scale-95"
            style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)' }}
          >
            复制 URL
          </button>
          <button
            onClick={openBatchMove}
            className="px-3 py-1.5 rounded-full active:scale-95"
            style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)' }}
          >
            移动到…
          </button>
          <button
            onClick={() => setBatchDeleteOpen(true)}
            className="px-3 py-1.5 rounded-full active:scale-95"
            style={{ background: 'var(--an-pink-soft)', border: '2px solid var(--an-ink)' }}
          >
            批量删除
          </button>
          <button
            onClick={() => setSelectedIds([])}
            className="px-3 py-1.5 rounded-full text-[var(--an-ink-soft)] active:scale-95"
            style={{ background: 'transparent', border: '2px solid var(--an-ink-faint)' }}
          >
            清空选择
          </button>
        </div>
      )}

      {/* v9 新增：在子目录时显示"拖到根目录" drop zone
          解决"图片无法拖回根目录"的问题（之前只能拖到子文件夹） */}
      {currentFolderId !== null && (
        <div
          className="shrink-0 mx-3 sm:mx-6 mb-2 px-4 py-3 text-sm flex items-center gap-2 transition-colors"
          style={{
            color: folderDropHover === '__root__' ? 'var(--an-ink)' : 'var(--an-ink-soft)',
            border: '3px dashed var(--an-ink)',
            background: folderDropHover === '__root__' ? 'var(--an-sky-soft)' : 'var(--an-card)',
            borderRadius: 'var(--an-radius-sm)',
            cursor: 'pointer',
            fontWeight: folderDropHover === '__root__' ? 700 : 500,
          }}
          onClick={() => handleNavigateTo(0)}
          onDragOver={handleRootDragOver}
          onDragLeave={handleFolderDragLeave}
          onDrop={handleRootDrop}
          title="点击返回根目录，或拖动图片到此处移回根目录"
        >
          <Icon name="folder" size={16} />
          <span>拖动图片到此处移回根目录（点击返回根目录）</span>
        </div>
      )}

      {/* 错误提示 */}
      {error && (
        <div role="alert" className="shrink-0 text-[var(--an-pink)] px-3 sm:px-6 py-2 text-sm flex items-center gap-3">
          <span className="flex-1">{error}</span>
          <button onClick={() => refresh()} className="underline shrink-0">重试</button>
          <button onClick={() => setError('')} className="underline shrink-0">关闭</button>
        </div>
      )}

      {/* 内容区（小窗口下独立纵向滚动） */}
      <div className="flex-1 min-h-0 overflow-y-auto an-scroll-y px-3 sm:px-6 pb-6">
        {loading ? (
          <div className="pt-4" role="status" aria-live="polite" aria-label="正在加载图片库">
            <SkeletonCardGrid count={10} />
          </div>
        ) : folders.length === 0 && items.length === 0 ? (
          <div className="an-empty my-4">
            <Icon name="inbox" size={40} />
            <div className="an-empty__title">这个文件夹还空着</div>
            <div className="an-empty__desc">
              点击「本地上传」添加图片，或新建子文件夹开始整理素材。图片可直接拖入文件夹或拖回根目录。
            </div>
          </div>
        ) : (
          <>
            {/* 文件夹区 */}
            {folders.length > 0 && (
              <div className="mb-6">
                <h3 className="inline-flex items-center text-[12px] font-bold mb-3 px-2.5 py-0.5 rounded-full" style={{ fontFamily: 'var(--an-font-display)', color: 'var(--an-ink)', background: 'var(--an-sky-soft)', border: '2px solid var(--an-ink)' }}>
                  文件夹（{folders.length}）
                </h3>
                <div className="an-rail pb-2">
                  {folders.map((f) => (
                    <div
                      key={f.id}
                      className="group relative shrink-0 w-[136px] cursor-pointer transition-transform hover:-rotate-1 hover:-translate-y-0.5"
                      style={{
                        padding: 12,
                        borderRadius: 'var(--an-radius-sm)',
                        background: folderDropHover === f.id ? 'var(--an-sky-soft)' : 'var(--an-card)',
                        border: folderDropHover === f.id
                          ? '3px dashed var(--an-ink)'
                          : '2px solid var(--an-ink)',
                        boxShadow: '0 3px 0 var(--an-ink)',
                      }}
                      onClick={() => handleEnterFolder(f)}
                      onDragOver={(e) => handleFolderDragOver(e, f.id)}
                      onDragLeave={handleFolderDragLeave}
                      onDrop={(e) => handleFolderDrop(e, f.id)}
                    >
                      <div className="flex justify-center mb-1">
                        <span
                          className="inline-flex items-center justify-center w-11 h-11 rounded-full"
                          style={{ background: 'var(--an-lemon-soft)', border: '2px solid var(--an-ink)' }}
                        >
                          <Icon name="folder" size={24} />
                        </span>
                      </div>
                      <div className="text-[var(--an-ink)] text-[13px] truncate text-center font-semibold" style={{ fontFamily: 'var(--an-font-display)' }}>{f.name}</div>
                      <div className="absolute top-1 right-1 flex gap-1 opacity-60 group-hover:opacity-100 transition-opacity">
                        <button aria-label="编辑"
                          onClick={(e) => { e.stopPropagation(); setRenameTarget(f); setRenameText(f.name); }}
                          className="w-8 h-8 inline-flex items-center justify-center text-xs rounded-[7px] text-[var(--an-ink)] active:scale-90" style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)' }}
                        >
                          <Icon name="pen" size={14} />
                        </button>
                        <button aria-label="删除"
                          onClick={(e) => { e.stopPropagation(); setDeleteTarget({ type: 'folder', id: f.id, name: f.name }); }}
                          className="w-8 h-8 inline-flex items-center justify-center text-xs rounded-[7px] text-[var(--an-pink)] active:scale-90" style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)' }}
                        >
                          <Icon name="trash" size={14} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 图片区 */}
            {filteredItems.length > 0 && (
              <div>
                <div className="flex items-center gap-2 mb-3">
                  <h3 className="inline-flex items-center text-[12px] font-bold px-2.5 py-0.5 rounded-full" style={{ fontFamily: 'var(--an-font-display)', color: 'var(--an-ink)', background: 'var(--an-pink-soft)', border: '2px solid var(--an-ink)' }}>
                    图片（{filteredItems.length}{searchQuery.trim() ? ` / ${items.length}` : ''}）
                  </h3>
                  <button
                    onClick={toggleSelectAll}
                    className="text-[11px] px-2.5 min-h-[28px] inline-flex items-center rounded-full active:scale-95"
                    style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)' }}
                  >
                    {allFilteredSelected ? '取消全选' : '全选'}
                  </button>
                  <span className="text-[11px] text-[var(--an-ink-faint)] hidden sm:inline">
                    按住拖动可框选多张图片；拖动卡片右上角 ⋮⋮ 可排序或移动到文件夹
                  </span>
                </div>
                <div ref={imageGridRef} className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-2.5">
                  {filteredItems.map((item) => {
                    const selected = selectedIds.includes(item.id);
                    const isLocal = item.source === 'local' || item.url.startsWith('local://');
                    return (
                    <div
                      key={item.id}
                      data-marquee-item="1"
                      data-marquee-id={item.id}
                      className="group relative overflow-hidden cursor-pointer transition-transform hover:-translate-y-0.5 select-none"
                      onDragOver={handleItemDragOver}
                      onDrop={(e) => handleItemDrop(e, item.id)}
                      style={{
                        borderRadius: 'var(--an-radius-sm)',
                        background: 'var(--an-card)',
                        border: draggingItemId === item.id
                          ? '3px dashed var(--an-ink)'
                          : selected
                            ? '3px solid var(--an-pink)'
                            : '2px solid var(--an-ink)',
                        boxShadow: '0 2px 0 var(--an-ink)',
                        opacity: draggingItemId && draggingItemId !== item.id ? 0.6 : 1,
                      }}
                      onClick={() => toggleSelect(item.id)}
                      title="点击选中；按住拖动可框选多张；拖动右上角 ⋮⋮ 可排序或移动到文件夹；双击图片放大查看"
                    >
                      <div className="relative bg-[var(--an-paper-2)] aspect-square flex items-center justify-center overflow-hidden">
                        <img
                          src={item.url}
                          alt={item.filename}
                          loading="lazy"
                          decoding="async"
                          className="w-full h-full object-cover"
                          draggable={false}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            openImageLightbox(item.url, item.filename);
                          }}
                          title="双击放大查看"
                          onError={async (e) => {
                            const img = e.currentTarget as HTMLImageElement;
                            // v19: IPC 兜底 — local:// 协议失败时尝试通过 IPC 读取
                            if (item.url.startsWith('local://') && !img.dataset.fallbackTried) {
                              img.dataset.fallbackTried = '1';
                              try {
                                const res = await window.electronAPI?.readAsDataUrl?.(item.url);
                                if (res?.ok && res.dataUrl) {
                                  img.src = res.dataUrl;
                                  return;
                                }
                              } catch {}
                            }
                            img.style.display = 'none';
                            const parent = img.parentElement;
                            // 注意：容器里还有来源徽标 / 勾选框，不能整体 innerHTML 覆盖
                            if (parent && !parent.querySelector('[data-img-fallback]')) {
                              const fallback = document.createElement('div');
                              fallback.dataset.imgFallback = '1';
                              fallback.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>';
                              parent.appendChild(fallback);
                            }
                          }}
                        />
                        {/* 来源徽标：本地 = 黄色，URL = 蓝色，一眼区分 */}
                        <span
                          className="absolute top-1 left-1 text-[10px] leading-none px-1.5 py-1 rounded-full font-bold"
                          style={{
                            background: isLocal ? 'var(--an-lemon-soft)' : 'var(--an-sky-soft)',
                            border: '1.5px solid var(--an-ink)',
                            color: 'var(--an-ink)',
                          }}
                          title={isLocal ? '本地图片（保存在 data/images）' : 'URL 图片（外链）'}
                        >
                          {isLocal ? '本地' : 'URL'}
                        </span>
                        {/* 勾选：支持多选与批量操作 */}
                        <label
                          className="absolute bottom-1 left-1 inline-flex items-center justify-center w-6 h-6 rounded-[6px] cursor-pointer"
                          style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)' }}
                          onClick={(e) => e.stopPropagation()}
                          title="勾选后可批量操作"
                        >
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={() => toggleSelect(item.id)}
                            className="w-4 h-4 cursor-pointer"
                            style={{ accentColor: 'var(--an-pink)' }}
                          />
                        </label>
                      </div>
                      <div className="px-1.5 py-1">
                        <div className="text-[var(--an-ink)] text-[11px] truncate font-semibold" title={item.filename}>{item.filename}</div>
                      </div>
                      <div
                        className="absolute top-1 right-1 flex gap-0.5 opacity-70 group-hover:opacity-100 transition-opacity"
                        data-marquee-ignore="1"
                      >
                        <span
                          draggable
                          onDragStart={(e) => {
                            e.stopPropagation();
                            handleItemDragStart(e, item.id);
                          }}
                          onDragEnd={handleItemDragEnd}
                          className="px-1.5 py-1 min-w-[24px] min-h-[24px] inline-flex items-center justify-center rounded-[6px] cursor-grab text-[var(--an-ink-soft)] select-none"
                          style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)' }}
                          title="按住拖动可排序或移动到文件夹"
                        >
                          ⋮⋮
                        </span>
                        <button aria-label="编辑"
                          onClick={(e) => { e.stopPropagation(); openEditItem(item); }}
                          className="w-7 h-7 inline-flex items-center justify-center rounded-[6px] text-[var(--an-ink)] active:scale-90" style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)' }}
                          title="编辑名称与 URL"
                        >
                          <Icon name="pen" size={12} />
                        </button>
                        <button aria-label="删除"
                          onClick={(e) => { e.stopPropagation(); setDeleteTarget({ type: 'item', id: item.id, name: item.filename }); }}
                          className="w-7 h-7 inline-flex items-center justify-center rounded-[6px] text-[var(--an-pink)] active:scale-90" style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)' }}
                          title="删除"
                        >
                          <Icon name="trash" size={12} />
                        </button>
                      </div>
                    </div>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* 新建文件夹弹窗 */}
      {showNewFolderModal && (
        <Modal onClose={() => setShowNewFolderModal(false)} title="新建文件夹">
          <input
            type="text"
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            placeholder="文件夹名称"
            autoFocus
            className="text-[var(--an-ink)] w-full px-3 py-2 rounded-[var(--an-radius-sm)] text-sm"
            style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)' }}
            onKeyDown={(e) => { if (e.key === 'Enter') void handleCreateFolder(); }}
          />
          <div className="flex gap-2 justify-end mt-4">
            <button onClick={() => setShowNewFolderModal(false)} className="an-btn an-btn--sm an-btn--ghost">取消</button>
            <button onClick={handleCreateFolder} className="an-btn an-btn--sm an-btn--pink">创建</button>
          </div>
        </Modal>
      )}

      {/* 重命名弹窗 */}
      {renameTarget && (
        <Modal onClose={() => { setRenameTarget(null); setRenameText(''); }} title="重命名文件夹">
          <input
            type="text"
            value={renameText}
            onChange={(e) => setRenameText(e.target.value)}
            autoFocus
            className="text-[var(--an-ink)] w-full px-3 py-2 rounded-[var(--an-radius-sm)] text-sm"
            style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)' }}
            onKeyDown={(e) => { if (e.key === 'Enter') void handleRenameFolder(); }}
          />
          <div className="flex gap-2 justify-end mt-4">
            <button onClick={() => { setRenameTarget(null); setRenameText(''); }} className="an-btn an-btn--sm an-btn--ghost">取消</button>
            <button onClick={handleRenameFolder} className="an-btn an-btn--sm an-btn--pink">确定</button>
          </div>
        </Modal>
      )}

      {/* URL 上传弹窗：每行一个，格式 name:url 或纯 url */}
      {showUrlUploadModal && (
        <Modal onClose={() => setShowUrlUploadModal(false)} title="URL 上传">
          <div className="space-y-3">
            <div>
              <label className="text-[var(--an-ink-soft)] text-xs block mb-1">
                图片 URL（每行一个，格式：图片名:URL，可批量；省略名字时自动从 URL 推断）
              </label>
              <textarea
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder={
                  '图片1:https://example.com/1.png\n' +
                  '图片2:https://example.com/2.png\n' +
                  'https://example.com/3.png    # 不填名字则自动推断'
                }
                autoFocus
                rows={5}
                className="w-full px-3 py-2 rounded-[var(--an-radius-sm)] text-sm"
                style={{
                  background: 'var(--an-card)',
                  color: 'var(--an-ink)',
                  border: '2px solid var(--an-ink)',
                  resize: 'vertical',
                  fontFamily: 'inherit',
                }}
              />
            </div>
          </div>
          <div className="flex gap-2 justify-end mt-4">
            <button onClick={() => setShowUrlUploadModal(false)} className="an-btn an-btn--sm an-btn--ghost">取消</button>
            <button onClick={handleUrlUpload} className="an-btn an-btn--sm an-btn--pink">上传</button>
          </div>
        </Modal>
      )}

      {/* 图片编辑弹窗：查看并修改名称与 URL */}
      {editItemTarget && (
        <Modal onClose={closeEditItem} title="编辑图片">
          <div className="flex items-center gap-2 mb-3">
            <span
              className="text-[11px] leading-none px-2 py-1 rounded-full font-bold"
              style={{
                background:
                  editItemTarget.source === 'local' || editItemUrl.startsWith('local://')
                    ? 'var(--an-lemon-soft)'
                    : 'var(--an-sky-soft)',
                border: '2px solid var(--an-ink)',
              }}
            >
              {editItemTarget.source === 'local' || editItemUrl.startsWith('local://') ? '本地图片' : 'URL 图片'}
            </span>
            <span className="text-[11px] text-[var(--an-ink-soft)] truncate">
              原名称：{editItemTarget.filename}
            </span>
          </div>

          <label className="block text-xs mb-1 text-[var(--an-ink-soft)]">名称</label>
          <input
            type="text"
            value={editItemName}
            onChange={(e) => setEditItemName(e.target.value)}
            autoFocus
            placeholder="图片名称"
            className="text-[var(--an-ink)] w-full px-3 py-2 rounded-[var(--an-radius-sm)] text-sm"
            style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)' }}
            onKeyDown={(e) => { if (e.key === 'Enter') void handleSaveItemDetails(); }}
          />

          <label className="block text-xs mt-3 mb-1 text-[var(--an-ink-soft)]">URL</label>
          <textarea
            value={editItemUrl}
            onChange={(e) => setEditItemUrl(e.target.value)}
            rows={3}
            placeholder="https://… 或 local:///…"
            className="text-[var(--an-ink)] w-full px-3 py-2 rounded-[var(--an-radius-sm)] text-[11px] font-mono break-all resize-y"
            style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)' }}
          />
          <p className="text-[11px] mt-1 text-[var(--an-ink-faint)]">
            本地图片改为外链后，本地文件会被清理；外链改为 local:// 时请确保文件存在。
          </p>

          <div className="flex gap-2 justify-end mt-4">
            <button onClick={closeEditItem} className="an-btn an-btn--sm an-btn--ghost">
              取消
            </button>
            <button
              onClick={handleSaveItemDetails}
              disabled={!editItemName.trim() || !editItemUrl.trim()}
              className="an-btn an-btn--sm an-btn--pink"
            >
              保存
            </button>
          </div>
        </Modal>
      )}

      {/* NGA 图床：查看 / 更换帖子链接 */}
      {ngaThreadOpen && (
        <Modal onClose={() => setNgaThreadOpen(false)} title="NGA 图床帖子">
          <p className="text-[var(--an-ink-soft)] text-xs mb-2">
            上传完成后会向该帖子发送一条图片回复（NGA 附件随帖子发布后才可访问）；上传版块从链接的 _ff / fid 自动识别。
          </p>
          <input
            type="text"
            value={ngaThreadInput}
            onChange={(e) => setNgaThreadInput(e.target.value)}
            autoFocus
            placeholder={DEFAULT_NGA_UPLOAD_THREAD_URL}
            className="text-[var(--an-ink)] w-full px-3 py-2 rounded-[var(--an-radius-sm)] text-[11px] font-mono"
            style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)' }}
            onKeyDown={(e) => { if (e.key === 'Enter') handleSaveNgaThread(); }}
          />
          <p className="text-[11px] mt-1 text-[var(--an-ink-faint)]">
            主题 tid：{parseNgaThreadTid(ngaThreadInput) || '未识别'} · 版块 fid：
            {parseNgaThreadFid(ngaThreadInput) || '自动识别'}
          </p>
          <div className="flex gap-2 justify-end mt-4">
            <button onClick={() => setNgaThreadOpen(false)} className="an-btn an-btn--sm an-btn--ghost">
              取消
            </button>
            <button onClick={handleSaveNgaThread} className="an-btn an-btn--sm an-btn--pink">
              保存
            </button>
          </div>
        </Modal>
      )}

      {/* 批量复制 URL 弹窗 */}
      {copyUrlOpen && (
        <Modal onClose={() => setCopyUrlOpen(false)} title="复制图片 URL">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs text-[var(--an-ink-soft)]">
              <span>已选 {selectedItems.length} 张图片（每行一条）</span>
              <label className="inline-flex items-center gap-1.5 cursor-pointer select-none text-[var(--an-ink)]">
                <input
                  type="checkbox"
                  checked={copyOnlyUrls}
                  onChange={(e) => setCopyOnlyUrls(e.target.checked)}
                  style={{ accentColor: 'var(--an-pink)' }}
                />
                只复制 URL
              </label>
            </div>
            <textarea
              readOnly
              value={copyUrlText}
              rows={Math.min(12, Math.max(4, selectedItems.length))}
              className="w-full px-3 py-2 rounded-[var(--an-radius-sm)] text-[11px] font-mono break-all"
              style={{
                background: 'var(--an-card)',
                color: 'var(--an-ink)',
                border: '2px solid var(--an-ink)',
                resize: 'vertical',
              }}
              onFocus={(e) => e.currentTarget.select()}
            />
          </div>
          <div className="flex gap-2 justify-end mt-4">
            <button onClick={() => setCopyUrlOpen(false)} className="an-btn an-btn--sm an-btn--ghost">取消</button>
            <button onClick={handleConfirmCopyUrls} className="an-btn an-btn--sm an-btn--pink">复制</button>
          </div>
        </Modal>
      )}

      {/* 批量删除确认 */}
      {batchDeleteOpen && (
        <Modal onClose={() => setBatchDeleteOpen(false)} title="批量删除图片">
          <p className="text-[var(--an-ink)] text-sm">
            确定删除选中的 {selectedItems.length} 张图片？本地图片会同时清理磁盘文件，此操作不可撤销。
          </p>
          <div className="flex gap-2 justify-end mt-4">
            <button onClick={() => setBatchDeleteOpen(false)} className="an-btn an-btn--sm an-btn--ghost">取消</button>
            <button onClick={handleBatchDelete} className="an-btn an-btn--sm an-btn--pink">删除</button>
          </div>
        </Modal>
      )}

      {/* 批量移动目标文件夹 */}
      {batchMoveOpen && (
        <Modal onClose={() => setBatchMoveOpen(false)} title="批量移动到">
          <div className="max-h-72 overflow-y-auto space-y-1 pr-1">
            <button
              onClick={() => handleBatchMove(null)}
              className="w-full text-left px-3 py-2 rounded-[var(--an-radius-sm)] text-sm"
              style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)' }}
            >
              <Icon name="folder" size={14} /> 根目录
            </button>
            {(() => {
              const byId = new Map(allFolders.map((f) => [f.id, f]));
              const pathOf = (f: ImageLibraryFolder): string => {
                const parts = [f.name];
                let p = f.parentId;
                while (p) {
                  const pf = byId.get(p);
                  if (!pf) break;
                  parts.unshift(pf.name);
                  p = pf.parentId;
                }
                return parts.join(' / ');
              };
              return allFolders.map((f) => (
                <button
                  key={f.id}
                  onClick={() => handleBatchMove(f.id)}
                  className="w-full text-left px-3 py-2 rounded-[var(--an-radius-sm)] text-sm truncate"
                  style={{ background: 'var(--an-card)', border: '2px solid var(--an-ink)' }}
                  title={pathOf(f)}
                >
                  <Icon name="folder" size={14} /> {pathOf(f)}
                </button>
              ));
            })()}
            {allFolders.length === 0 && (
              <p className="text-[var(--an-ink-soft)] text-xs px-1 py-2">还没有子文件夹，可直接移动到根目录。</p>
            )}
          </div>
        </Modal>
      )}

      {/* NGA 上传结果 */}
      {ngaResults && (
        <Modal onClose={() => setNgaResults(null)} title="NGA 图床上传结果">
          <div className="max-h-72 overflow-y-auto space-y-1 mb-3">
            {ngaResults.map((r, idx) => (
              <div
                key={`${r.name}-${idx}`}
                className="px-2 py-1.5 rounded-[var(--an-radius-sm)] text-[11px]"
                style={{ background: 'var(--an-paper-2)', border: '1px solid var(--an-ink-faint)' }}
              >
                <div className="font-semibold text-[var(--an-ink)] truncate">{r.name}</div>
                {r.url ? (
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-[var(--an-ink-soft)] truncate flex-1" title={r.url}>{r.url}</span>
                    <button
                      onClick={() => handleCopyUrl(r.url!)}
                      className="px-2.5 min-h-[28px] inline-flex items-center rounded-full shrink-0 active:scale-95"
                      style={{ background: 'var(--an-card)', border: '1.5px solid var(--an-ink)' }}
                    >
                      复制
                    </button>
                  </div>
                ) : (
                  <div className="text-[var(--an-pink)] break-all">{r.error || '上传失败'}</div>
                )}
              </div>
            ))}
          </div>
          <div className="flex gap-2 justify-end">
            <button
              onClick={() => {
                const urls = ngaResults.filter((r) => r.url).map((r) => r.url).join('\n');
                if (urls) void handleCopyUrl(urls);
              }}
              className="an-btn an-btn--sm an-btn--ghost"
            >
              复制全部链接
            </button>
            <button onClick={() => setNgaResults(null)} className="an-btn an-btn--sm an-btn--pink">
              关闭
            </button>
          </div>
        </Modal>
      )}

      {/* 删除确认弹窗 */}
      {deleteTarget && (
        <Modal onClose={() => setDeleteTarget(null)} title="确认删除">
          <p className="text-[var(--an-ink)] text-sm">
            {deleteTarget.type === 'folder'
              ? `确定删除文件夹「${deleteTarget.name}」？文件夹内的所有子文件夹和图片将被一并删除。`
              : `确定删除图片「${deleteTarget.name}」？`}
          </p>
          <div className="flex gap-2 justify-end mt-4">
            <button onClick={() => setDeleteTarget(null)} className="an-btn an-btn--sm an-btn--ghost">取消</button>
            <button onClick={handleDelete} className="an-btn an-btn--sm an-btn--pink">删除</button>
          </div>
        </Modal>
      )}
      <MarqueeOverlay rect={marqueeRect} />
    </div>
  );
}

/** 通用弹窗容器（复用全局贴纸风格 Modal 原语） */
function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <BaseModal open onClose={onClose} contentClassName="max-w-md w-full mx-4 p-5">
      <div className="flex items-center justify-between gap-3 mb-4">
        <h3
          className="m-0 truncate"
          style={{ fontFamily: 'var(--an-font-display)', fontSize: 18, color: 'var(--an-ink)' }}
        >
          {title}
        </h3>
        <button onClick={onClose} className="an-btn an-btn--sm an-btn--ghost shrink-0" aria-label="关闭">
          ×
        </button>
      </div>
      {children}
    </BaseModal>
  );
}
