// ============================================================
// 资源库图片选择器（只列出 source=url 的图片）
//
// - 人物头像 / 差分等入口统一从这里取图，不再提供本地上传
// - multiple=false：单击即选中并关闭（单选）
// - multiple=true：多选后点「确定」，调用方据此批量导入差分
// ============================================================

import { useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from './Modal';
import { useMarqueeSelection, MarqueeOverlay } from './useMarqueeSelection';
import { Icon } from './Icon';
import { listAllImageLibraryFolders, listAllImageLibraryItems } from '../../db/imageLibrary';
import { stripImageFilenameExtension } from '../../utils/imageFilename';
import { openImageLightbox } from '../../store/lightboxStore';
import { InlineLoading, SkeletonCardGrid } from './LoadingState';
import type { ImageLibraryFolder, ImageLibraryItem } from '../../types';
import { fuzzyScoreName, fuzzyMatchName } from '../../utils/nameSearch';

export { fuzzyScoreName, fuzzyMatchName };

export interface PickedLibraryImage {
  /** 图片 URL（NGA 站内图 / 外链） */
  url: string;
  /** 资源库里的文件名（含扩展名） */
  filename: string;
  /** 去掉扩展名后的名称，可直接作为差分名 */
  name: string;
}

interface ImageLibraryPickerProps {
  open: boolean
  multiple?: boolean
  title?: string
  /** 已在列表中的 URL（避免重复添加同一张差分） */
  excludeUrls?: string[]
  onPick: (images: PickedLibraryImage[]) => void
  onClose: () => void
}

function toPicked(item: ImageLibraryItem): PickedLibraryImage {
  return {
    url: item.url,
    filename: item.filename,
    name: stripImageFilenameExtension(item.filename) || '未命名图片',
  };
}

/** 根据文件夹树构建 id -> 完整路径（如「图片 / 人物 / 差分」） */
function buildFolderPathMap(folders: ImageLibraryFolder[]): Map<string, string> {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const cache = new Map<string, string>();
  const visit = (id: string | null | undefined, seen: Set<string>): string => {
    if (!id) return '';
    if (cache.has(id)) return cache.get(id)!;
    const folder = byId.get(id);
    if (!folder) return '';
    if (seen.has(id)) return folder.name;
    seen.add(id);
    const parentPath = folder.parentId ? visit(folder.parentId, seen) : '';
    const full = parentPath ? `${parentPath} / ${folder.name}` : folder.name;
    cache.set(id, full);
    return full;
  };
  for (const f of folders) visit(f.id, new Set());
  return cache;
}

export function ImageLibraryPicker({
  open,
  multiple = false,
  title,
  excludeUrls,
  onPick,
  onClose,
}: ImageLibraryPickerProps) {
  const [items, setItems] = useState<ImageLibraryItem[]>([]);
  const [folders, setFolders] = useState<ImageLibraryFolder[]>([]);
  const [loading, setLoading] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState('');


  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setSelected([]);
    setKeyword('');
    setError('');
    setLoading(true);
    Promise.all([listAllImageLibraryItems(), listAllImageLibraryFolders()])
      .then(([list, folderList]) => {
        if (!cancelled) {
          setItems(list);
          setFolders(folderList);
        }
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message || '读取资源库失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const excluded = useMemo(() => new Set(excludeUrls || []), [excludeUrls]);

  const urlItems = useMemo(
    () =>
      items
        .filter((it) => it.source === 'url' && /^https?:\/\//i.test(it.url))
        .filter((it) => !excluded.has(it.url))
        .sort((a, b) => (a.created_at || '').localeCompare(b.created_at || '')),
    [items, excluded],
  );

  const folderPathMap = useMemo(() => buildFolderPathMap(folders), [folders]);

  const getFolderPath = (folderId?: string | null): string => {
    if (!folderId) return '根目录';
    return folderPathMap.get(folderId) || '根目录';
  };

  const filtered = useMemo(() => {
    const kw = keyword.trim();
    if (!kw) return urlItems;
    return urlItems
      .map((it) => ({ it, score: fuzzyScoreName(it.filename || '', kw) }))
      .filter((x) => x.score >= 0)
      .sort((a, b) => b.score - a.score || a.it.filename.localeCompare(b.it.filename))
      .map((x) => x.it);
  }, [urlItems, keyword]);

  /** 按资源库文件夹路径分组显示 */
  const grouped = useMemo(() => {
    const map = new Map<string, ImageLibraryItem[]>();
    for (const item of filtered) {
      const folderPath = getFolderPath(item.folderId);
      if (!map.has(folderPath)) map.set(folderPath, []);
      map.get(folderPath)!.push(item);
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => {
        // 根目录优先，其余按路径名称排序
        if (a === '根目录' && b !== '根目录') return -1;
        if (b === '根目录' && a !== '根目录') return 1;
        return a.localeCompare(b, 'zh-CN');
      })
      .map(([folderPath, groupItems]) => ({ folderPath, items: groupItems }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered, folderPathMap]);

  const toggle = (item: ImageLibraryItem) => {
    if (!multiple) {
      onPick([toPicked(item)]);
      onClose();
      return;
    }
    setSelected((prev) =>
      prev.includes(item.url) ? prev.filter((u) => u !== item.url) : [...prev, item.url],
    );
  };

  const confirmMultiple = () => {
    const picked = urlItems.filter((it) => selected.includes(it.url)).map(toPicked);
    if (picked.length === 0) return;
    onPick(picked);
    onClose();
  };

  const allFilteredSelected =
    filtered.length > 0 && filtered.every((it) => selected.includes(it.url));

  const { rect: marqueeRect, containerRef: gridScrollRef } = useMarqueeSelection<HTMLDivElement>({
    enabled: open && multiple && !loading && filtered.length > 0,
    allowFromItem: true,
    idAttribute: 'data-marquee-id',
    onMarquee: (ids, additive) => {
      setSelected((prev) => (additive ? [...new Set([...prev, ...ids])] : ids));
    },
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      contentStyle={{ width: '92%', maxWidth: 720, maxHeight: '86vh' }}
      contentClassName="flex flex-col overflow-hidden"
    >
      <div
        className="flex items-center justify-between px-4 py-2.5 shrink-0"
        style={{ background: 'var(--an-pink-soft)', borderBottom: 'var(--an-line)' }}
      >
        <div className="text-sm font-bold inline-flex items-center gap-1.5" style={{ color: 'var(--an-ink)' }}>
          <Icon name="image" size={14} />
          {title || (multiple ? '从资源库选择图片（可多选）' : '从资源库选择图片')}
        </div>
        <button onClick={onClose} className="an-btn an-btn--sm w-8 h-8 !p-0 flex items-center justify-center" title="关闭">
          <Icon name="x" size={15} />
        </button>
      </div>

      <div className="px-3 pt-2.5 pb-2 shrink-0 space-y-2">
        <div className="flex items-center gap-2">
          <div className="flex-1 min-w-0 flex items-center gap-1.5 px-2 py-1 rounded-md bg-[var(--bg-input)] border border-[var(--border-color)]">
            <Icon name="search" size={13} />
            <input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="按名称模糊搜索（如「人笑」可匹配「人物_笑脸.png」）"
              className="flex-1 min-w-0 bg-transparent text-[var(--text-primary)] text-[12px] outline-none"
            />
            {keyword && (
              <button
                onClick={() => setKeyword('')}
                className="text-[var(--text-secondary)] text-[12px] shrink-0"
                aria-label="清空搜索"
              >
                ✕
              </button>
            )}
          </div>
          {multiple && filtered.length > 0 && (
            <button
              className="an-chip shrink-0"
              onClick={() =>
                setSelected(allFilteredSelected ? [] : filtered.map((it) => it.url))
              }
            >
              {allFilteredSelected ? '取消全选' : '全选'}
            </button>
          )}
        </div>
        <div className="text-[11.5px] text-[var(--text-muted)]">
          只显示资源库中「URL」来源的图片，按文件夹路径分组（共 {urlItems.length} 张
          {keyword.trim() ? `，匹配 ${filtered.length} 张` : ''}）
        </div>
      </div>

      <div ref={gridScrollRef} className="flex-1 min-h-0 overflow-y-auto px-3 pb-3">
        {loading ? (
          <div className="py-2 space-y-3">
            <div className="px-1"><InlineLoading label="正在读取资源库…" /></div>
            <SkeletonCardGrid count={8} />
          </div>
        ) : error ? (
          <div className="an-empty-box" style={{ color: 'var(--danger)' }}>{error}</div>
        ) : filtered.length === 0 ? (
          <div className="an-empty-box">
            {urlItems.length === 0
              ? '资源库里还没有 URL 图片：请到「资源库 → 图片」用 URL 导入，或先把本地图片上传到 NGA 图床'
              : '没有匹配的图片'}
          </div>
        ) : (
          <div className="space-y-3">
            {grouped.map((group) => (
              <section key={group.folderPath} data-folder-path={group.folderPath}>
                <div
                  className="sticky top-0 z-[1] flex items-center gap-1.5 px-1 py-1.5 mb-1.5 text-[11.5px] font-semibold"
                  style={{
                    background: 'var(--an-card)',
                    color: 'var(--an-ink)',
                    borderBottom: '1px dashed var(--border-color)',
                  }}
                  title={`资源库文件夹：${group.folderPath}`}
                >
                  <Icon name="folder" size={12} />
                  <span className="truncate">{group.folderPath}</span>
                  <span className="font-normal text-[var(--text-muted)] shrink-0">
                    （{group.items.length} 张）
                  </span>
                </div>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-2">
                  {group.items.map((item) => {
                    const isSelected = multiple ? selected.includes(item.url) : false;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-marquee-item="1"
                        data-marquee-id={item.url}
                        onClick={() => toggle(item)}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          openImageLightbox(item.url, item.filename);
                        }}
                        className="relative rounded-[10px] overflow-hidden text-left transition-transform hover:scale-[1.02]"
                        style={{
                          background: 'var(--an-card)',
                          border: `1.5px solid ${isSelected ? 'var(--accent)' : 'var(--an-ink-faint)'}`,
                          boxShadow: isSelected ? '0 0 0 2px var(--accent-bg)' : 'none',
                        }}
                        title={`${group.folderPath} / ${item.filename}（双击放大）`}
                      >
                        <div className="w-full aspect-square bg-[var(--an-paper-2)] overflow-hidden">
                          <img
                            src={item.url}
                            alt={item.filename}
                            loading="lazy"
                            draggable={false}
                            className="w-full h-full object-cover"
                            onError={(e) => {
                              (e.currentTarget as HTMLImageElement).style.opacity = '0.15';
                            }}
                          />
                        </div>
                        <div className="px-1.5 py-1 text-[11px] leading-tight break-all" style={{ color: 'var(--an-ink)' }}>
                          {item.filename}
                        </div>
                        {multiple && (
                          <span
                            className="absolute top-1 right-1 w-5 h-5 rounded-full flex items-center justify-center text-[11px]"
                            style={{
                              background: isSelected ? 'var(--accent)' : 'rgba(255,255,255,.82)',
                              color: isSelected ? 'var(--text-on-accent)' : 'var(--an-ink-soft)',
                              border: '1px solid var(--an-ink-faint)',
                            }}
                          >
                            {isSelected ? '✓' : ''}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>

      <div
        className="flex items-center justify-end gap-2 px-4 py-2.5 shrink-0"
        style={{ borderTop: 'var(--an-line)', background: 'var(--an-paper)' }}
      >
        {multiple && (
          <span className="text-[11.5px] text-[var(--text-muted)] mr-auto">
            已选 {selected.length} 张
          </span>
        )}
        <button onClick={onClose} className="an-chip">取消</button>
        {multiple && (
          <button
            onClick={confirmMultiple}
            disabled={selected.length === 0}
            className="an-chip is-active disabled:opacity-40"
          >
            确定（{selected.length}）
          </button>
        )}
      </div>
      <MarqueeOverlay rect={marqueeRect} />
    </Modal>
  );
}
