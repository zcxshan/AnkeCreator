// ============================================================
// 素材网站 facade（list / create / update / delete）
// 桌面端走主进程 IPC；浏览器/Capacitor 降级走本地存储（首次自动预填常用素材网站）
// ============================================================

import type { MaterialSite, MaterialCategory } from '../types';

const STORAGE_KEY = 'anke_material_sites_v1';

/** 与桌面端 seedMaterialSitesIfEmpty 保持一致的默认素材网站 */
const PRESET_SITES: Array<{
  name: string;
  url: string;
  category: MaterialCategory;
  description: string;
}> = [
  { name: 'Iconfont', url: 'https://www.iconfont.cn', category: '图标', description: '阿里巴巴矢量图标库' },
  { name: 'NGA 安科版块', url: 'https://bbs.nga.cn/thread.php?fid=784', category: '教程', description: 'NGA 安科创作交流版块' },
  { name: '骨碌碌', url: 'https://www.gululu.world/', category: '工具', description: '在线随机数/骰子生成工具' },
  { name: 'BanG Dream!差分', url: 'https://live2d.haneoka.org/', category: '图片', description: 'BanG Dream!全员Live2D差分制作工具' },
];

// —— 内存降级（浏览器/Capacitor 环境） —— //
let memorySites: MaterialSite[] | null = null;
let nextId = 1;
function memUuid(): string {
  return `mem-mat-${nextId++}-${Date.now().toString(36)}`;
}
function memNowISO(): string {
  return new Date().toISOString();
}

function loadBrowserSites(): MaterialSite[] {
  if (memorySites) return memorySites;
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          memorySites = parsed as MaterialSite[];
          return memorySites;
        }
      }
    }
  } catch {
    // 损坏的本地存储数据忽略，重新预填
  }
  const now = memNowISO();
  memorySites = PRESET_SITES.map((p, idx) => ({
    id: `mem-seed-${idx + 1}`,
    ...p,
    created_at: now,
    updated_at: now,
  }));
  persistBrowserSites();
  return memorySites;
}

function persistBrowserSites(): void {
  try {
    if (typeof localStorage !== 'undefined' && memorySites) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(memorySites));
    }
  } catch {
    // 存储不可用时仅保留内存态
  }
}

export async function listMaterialSites(): Promise<MaterialSite[]> {
  if (window.dbAPI?.listMaterialSites) {
    return window.dbAPI.listMaterialSites();
  }
  return [...loadBrowserSites()];
}

export async function createMaterialSite(data: {
  name: string;
  url: string;
  category: MaterialCategory;
  description?: string;
}): Promise<MaterialSite> {
  if (!data.name?.trim()) throw new Error('名称不能为空');
  if (!data.url?.trim()) throw new Error('URL 不能为空');
  if (window.dbAPI?.createMaterialSite) {
    return window.dbAPI.createMaterialSite(data);
  }
  const sites = loadBrowserSites();
  const site: MaterialSite = {
    id: memUuid(),
    name: data.name.trim(),
    url: data.url.trim(),
    category: data.category,
    description: data.description?.trim() || undefined,
    created_at: memNowISO(),
    updated_at: memNowISO(),
  };
  sites.push(site);
  persistBrowserSites();
  return site;
}

export async function updateMaterialSite(
  id: string,
  patch: Partial<Omit<MaterialSite, 'id' | 'created_at'>>,
): Promise<MaterialSite | null> {
  if (window.dbAPI?.updateMaterialSite) {
    return window.dbAPI.updateMaterialSite(id, patch);
  }
  const sites = loadBrowserSites();
  const s = sites.find((x) => x.id === id);
  if (!s) return null;
  Object.assign(s, patch, { updated_at: memNowISO() });
  persistBrowserSites();
  return s;
}

export async function deleteMaterialSite(id: string): Promise<boolean> {
  if (window.dbAPI?.deleteMaterialSite) {
    return window.dbAPI.deleteMaterialSite(id);
  }
  const sites = loadBrowserSites();
  const idx = sites.findIndex((x) => x.id === id);
  if (idx < 0) return false;
  sites.splice(idx, 1);
  persistBrowserSites();
  return true;
}
