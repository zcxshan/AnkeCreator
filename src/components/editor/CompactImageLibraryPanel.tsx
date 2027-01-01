// ============================================================
// CompactImageLibraryPanel：编辑器右栏图片库面板（紧凑版）
// 高内聚：自包含文件夹导航 + 图片网格 + 插入回调
// 低耦合：仅通过 onInsertImage 回调与编辑器通信
//
// 功能：
// - 文件夹导航（进入/返回上级）
// - 图片网格展示，点击插入到编辑区
// - 紧凑布局适配右栏窄宽度
// ============================================================

import { useState, useEffect, useCallback, useMemo } from 'react';
import type { ImageLibraryFolder, ImageLibraryItem } from '../../types';
import { Icon } from '../common/Icon';
import { InlineLoading, SkeletonCardGrid } from '../common/LoadingState';
import {
  listAllImageLibraryItems,
  listImageLibraryFolders,
  listImageLibraryItems,
} from '../../db/imageLibrary';
import { fuzzyScoreName } from '../../utils/nameSearch';

interface CompactImageLibraryPanelProps {
  onInsertImage: (url: string) => void;
}

interface Breadcrumb {
  id: string | null;
  name: string;
}

export function CompactImageLibraryPanel({ onInsertImage }: CompactImageLibraryPanelProps) {
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [breadcrumb, setBreadcrumb] = useState<Breadcrumb[]>([{ id: null, name: '根目录' }]);
  const [folders, setFolders] = useState<ImageLibraryFolder[]>([]);
  const [items, setItems] = useState<ImageLibraryItem[]>([]);
  const [allItems, setAllItems] = useState<ImageLibraryItem[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      // reconcile 修正 items 的 folderId（与 ImageLibraryPage 一致）
      try {
        await window.electronAPI?.reconcileLibrary?.();
      } catch (e) {
        console.warn('[右栏图库] reconcile 失败（继续加载）:', e);
      }

      // 全量同步磁盘 data/images → DB（folders + items 一次性完成）
      // - 递归识别用户直接放入 data/images 的文件夹（含嵌套子目录）为 DB folder
      // - 磁盘有但 DB 没有的图片 → 自动入库为 local item
      // - DB 有但磁盘没有且 source='local' 的图片 → 从 DB 删除（source='url' 不动）
      try {
        const syncRes = await window.electronAPI?.syncDiskToDb?.();
        if (
          syncRes?.ok &&
          (syncRes.foldersCreated > 0 ||
            syncRes.itemsAdded > 0 ||
            syncRes.itemsDeleted > 0)
        ) {
          console.log(
            `[右栏图库] syncDiskToDb: +${syncRes.foldersCreated} folders (reused ${syncRes.foldersReused}), +${syncRes.itemsAdded} items, -${syncRes.itemsDeleted} items`,
          );
        }
      } catch (e) {
        console.warn('[右栏图库] syncDiskToDb 失败（继续加载）:', e);
      }

      // 同步后拉取 folders + items（已含同步结果）；同时拉全量供跨文件夹搜索
      const [fs, its, all] = await Promise.all([
        listImageLibraryFolders(currentFolderId),
        listImageLibraryItems(currentFolderId),
        listAllImageLibraryItems(),
      ]);
      setFolders(fs);
      setItems(its);
      setAllItems(all);
    } catch {
      // 静默失败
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
  };

  const handleNavigateTo = (idx: number) => {
    const target = breadcrumb[idx];
    setCurrentFolderId(target.id);
    setBreadcrumb(breadcrumb.slice(0, idx + 1));
  };

  const handleGoUp = () => {
    if (breadcrumb.length > 1) {
      handleNavigateTo(breadcrumb.length - 2);
    }
  };

  const searching = searchQuery.trim().length > 0;
  const searchResults = useMemo(() => {
    const kw = searchQuery.trim();
    if (!kw) return [];
    return allItems
      .map((it) => ({ it, score: fuzzyScoreName(it.filename || '', kw) }))
      .filter((x) => x.score >= 0)
      .sort((a, b) => b.score - a.score || a.it.filename.localeCompare(b.it.filename))
      .map((x) => x.it);
  }, [allItems, searchQuery]);

  const renderImageButton = (item: ImageLibraryItem) => (
    <button
      key={item.id}
      onClick={() => onInsertImage(item.url)}
      className="bg-[var(--bg-hover)] border-[color:var(--border-color)] group relative aspect-square rounded overflow-hidden border cursor-pointer transition-all"
      onMouseEnter={(e) => { e.currentTarget.style.borderColor = 'var(--accent)'; }}
      onMouseLeave={(e) => { e.currentTarget.style.borderColor = 'var(--border-color)'; }}
      title={`插入：${item.filename}（${item.source === 'local' ? '本地图片' : 'URL 图片'}）`}
    >
      <span
        className="absolute left-1 top-1 z-10 px-1.5 py-0.5 rounded-full text-[10px] font-semibold leading-tight text-white border border-white/70 shadow-sm"
        style={{
          background:
            item.source === 'local'
              ? 'var(--an-pink, #ff7eb6)'
              : 'rgba(30, 41, 59, 0.78)',
        }}
      >
        {item.source === 'local' ? '本地' : 'URL'}
      </span>
      <img
        src={item.url}
        alt={item.filename}
        loading="lazy"
        decoding="async"
        className="w-full h-full object-cover"
        onError={async (e) => {
          const img = e.currentTarget as HTMLImageElement;
          // v23: IPC 兜底 — local:// 协议失败时尝试通过 IPC 读取（与 ImageLibraryPage 保持一致）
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
          if (parent) parent.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block;margin:auto"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"></rect><circle cx="9" cy="9" r="2"></circle><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"></path></svg>';
        }}
      />
      <div className="absolute inset-0 flex items-center justify-center bg-black bg-opacity-0 group-hover:bg-opacity-40 transition-all">
        <span className="text-white text-xs opacity-0 group-hover:opacity-100 transition-opacity">
          点击插入
        </span>
      </div>
    </button>
  );

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* 名称搜索：跨文件夹查找图片 */}
      <div
        className="flex items-center gap-1.5 px-2 py-1.5 shrink-0 border-b border-[color:var(--border-color)]"
      >
        <div className="flex-1 min-w-0 flex items-center gap-1 px-1.5 py-1 rounded bg-[var(--bg-input)] border border-[color:var(--border-color)]">
          <Icon name="search" size={12} />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="按名称搜索图片"
            className="flex-1 min-w-0 bg-transparent text-[12px] outline-none text-[var(--text-primary)]"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="text-[var(--text-secondary)] text-[11px] shrink-0"
              aria-label="清空搜索"
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {/* 面包屑 + 返回上级 */}
      {!searching && (
        <div className="border-[color:var(--border-color)] flex items-center gap-1 px-2 py-1.5 border-b">
          {breadcrumb.length > 1 && (
            <button
              onClick={handleGoUp}
              className="text-[var(--text-secondary)] px-2.5 h-7 inline-flex items-center text-xs rounded shrink-0 hover:bg-[var(--bg-hover)] active:scale-95"
              title="返回上级"
            >
              ←
            </button>
          )}
          <div className="text-[var(--text-secondary)] flex items-center gap-0.5 overflow-x-auto text-xs flex-1">
            {breadcrumb.map((b, idx) => (
              <span key={`${b.id ?? 'root'}-${idx}`} className="flex items-center gap-0.5 shrink-0">
                {idx > 0 && <span>/</span>}
                <button
                  onClick={() => handleNavigateTo(idx)}
                  className="hover:underline truncate max-w-[80px]"
                  style={{ color: idx === breadcrumb.length - 1 ? 'var(--text-primary)' : 'var(--text-secondary)' }}
                >
                  {b.name}
                </button>
              </span>
            ))}
          </div>
        </div>
      )}

      {/* 内容区 */}
      <div className="flex-1 overflow-y-auto p-2">
        {searching ? (
          searchResults.length === 0 ? (
            <div className="text-[var(--text-secondary)] flex flex-col items-center justify-center h-16 text-xs">
              <span className="flex justify-center text-xl mb-1"><Icon name="searchX" size={24} /></span>
              没有匹配的图片
            </div>
          ) : (
            <>
              <div className="text-[11px] text-[var(--text-secondary)] px-0.5 mb-1.5">
                匹配 {searchResults.length} / {allItems.length} 张
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {searchResults.map(renderImageButton)}
              </div>
            </>
          )
        ) : loading ? (
          <div className="space-y-2">
            <div className="px-1"><InlineLoading label="加载中…" /></div>
            <SkeletonCardGrid count={4} />
          </div>
        ) : folders.length === 0 && items.length === 0 ? (
          <div className="text-[var(--text-secondary)] flex flex-col items-center justify-center h-16 text-xs">
            <span className="flex justify-center text-xl mb-1"><Icon name="inbox" size={24} /></span>
            空
          </div>
        ) : (
          <>
            {/* 文件夹区 */}
            {folders.length > 0 && (
              <div className="mb-2">
                <div className="flex flex-wrap gap-1.5">
                  {folders.map((f) => (
                    <button
                      key={f.id}
                      onClick={() => handleEnterFolder(f)}
                      className="bg-[var(--bg-hover)] text-[var(--text-primary)] flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors"
                      onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--accent-bg)'; }}
                      onMouseLeave={(e) => { e.currentTarget.style.background = 'var(--bg-hover)'; }}
                    >
                      <span className="inline-flex items-center gap-1"><Icon name="folder" size={12} /> {f.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* 图片区 */}
            {items.length > 0 && (
              <div className="grid grid-cols-3 gap-1.5">
                {items.map(renderImageButton)}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
