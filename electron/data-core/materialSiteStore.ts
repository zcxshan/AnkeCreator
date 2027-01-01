// 素材网站推荐存储（material_sites）
import * as fs from 'fs';
import { dataFilePath, loadGlobalJSON, saveGlobalJSON } from './fileStore';

type MaterialSiteRow = {
  id: string;
  name: string;
  url: string;
  category: string; // MaterialCategory
  description?: string;
  created_at: string;
  updated_at: string;
};

function loadMaterialSites(): Record<string, MaterialSiteRow> {
  return loadGlobalJSON<Record<string, MaterialSiteRow>>('material_sites', {});
}

function saveMaterialSites(data: Record<string, MaterialSiteRow>): void {
  saveGlobalJSON('material_sites', data);
}

export function listMaterialSites(): MaterialSiteRow[] {
  const data = loadMaterialSites();
  return Object.values(data).sort((a, b) =>
    a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0,
  );
}

export function createMaterialSite(input: {
  name: string;
  url: string;
  category: string;
  description?: string;
}): MaterialSiteRow {
  const data = loadMaterialSites();
  const now = new Date().toISOString();
  const id = `mat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const row: MaterialSiteRow = {
    id,
    name: input.name,
    url: input.url,
    category: input.category,
    description: input.description || '',
    created_at: now,
    updated_at: now,
  };
  data[id] = row;
  saveMaterialSites(data);
  return row;
}

export function updateMaterialSite(
  id: string,
  patch: Partial<Omit<MaterialSiteRow, 'id' | 'created_at'>>,
): MaterialSiteRow | null {
  const data = loadMaterialSites();
  const row = data[id];
  if (!row) return null;
  if (patch.name !== undefined) row.name = patch.name;
  if (patch.url !== undefined) row.url = patch.url;
  if (patch.category !== undefined) row.category = patch.category;
  if (patch.description !== undefined) row.description = patch.description;
  row.updated_at = new Date().toISOString();
  saveMaterialSites(data);
  return row;
}

export function deleteMaterialSite(id: string): boolean {
  const data = loadMaterialSites();
  if (!data[id]) return false;
  delete data[id];
  saveMaterialSites(data);
  return true;
}

/**
 * 首次启动时预填常用素材网站（仅当 material_sites.json 不存在时执行）
 */
export function seedMaterialSitesIfEmpty(): void {
  const p = dataFilePath('material_sites');
  if (fs.existsSync(p)) return;
  const presets: Array<{ name: string; url: string; category: string; description: string }> = [
    { name: 'Iconfont', url: 'https://www.iconfont.cn', category: '图标', description: '阿里巴巴矢量图标库' },
    { name: 'NGA 安科版块', url: 'https://bbs.nga.cn/thread.php?fid=784', category: '教程', description: 'NGA 安科创作交流版块' },
    { name: '骨碌碌', url: 'https://www.gululu.world/', category: '工具', description: '在线随机数/骰子生成工具' },
    { name: 'BanG Dream!差分', url: 'https://live2d.haneoka.org/', category: '图片', description: 'BanG Dream!全员Live2D差分制作工具' },
  ];
  const data: Record<string, MaterialSiteRow> = {};
  const now = new Date().toISOString();
  for (const item of presets) {
    const id = `mat-seed-${Math.random().toString(36).slice(2, 10)}`;
    data[id] = { id, ...item, created_at: now, updated_at: now };
  }
  saveMaterialSites(data);
}
