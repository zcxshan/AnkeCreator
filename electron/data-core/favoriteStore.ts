// 作品收藏夹存储（favorites / story_favorites）
import * as fs from 'fs';
import {
  loadGlobalJSON,
  saveGlobalJSON,
  uuid4,
  nowISO,
  storyFilePath,
  getDataDir,
} from './fileStore';
import { readStoryManifest } from './manifest';
import { getStoryDir } from './storyPaths';

type FavoriteRow = {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
};

type StoryFavoriteRow = {
  story_id: string;
  favorite_id: string;
  added_at: string;
};


export function listFavorites(): FavoriteRow[] {
  const all = loadGlobalJSON<Record<string, FavoriteRow>>('favorites', {});
  return Object.values(all).sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
  );
}

export function createFavorite(data: { name: string }): FavoriteRow {
  if (!data.name || !data.name.trim()) {
    throw new Error('收藏夹名称不能为空');
  }
  const all = loadGlobalJSON<Record<string, FavoriteRow>>('favorites', {});
  const now = nowISO();
  const row: FavoriteRow = {
    id: uuid4(),
    name: data.name.trim(),
    created_at: now,
    updated_at: now,
  };
  all[row.id] = row;
  saveGlobalJSON('favorites', all);
  return row;
}

export function renameFavorite(id: string, name: string): FavoriteRow | null {
  if (!name || !name.trim()) {
    throw new Error('收藏夹名称不能为空');
  }
  const all = loadGlobalJSON<Record<string, FavoriteRow>>('favorites', {});
  if (!all[id]) return null;
  all[id] = { ...all[id], name: name.trim(), updated_at: nowISO() };
  saveGlobalJSON('favorites', all);
  return all[id];
}

export function getFavoriteStoryCount(favoriteId: string): number {
  const assocs = loadGlobalJSON<Record<string, StoryFavoriteRow>>('story_favorites', {});
  let count = 0;
  for (const _id in assocs) {
    if (assocs[_id].favorite_id === favoriteId) count++;
  }
  return count;
}

export function deleteFavoriteIfEmpty(id: string): { ok: boolean; error?: string } {
  const count = getFavoriteStoryCount(id);
  if (count > 0) {
    return {
      ok: false,
      error: `收藏夹内还有 ${count} 个作品，请先移出再删除`,
    };
  }
  const all = loadGlobalJSON<Record<string, FavoriteRow>>('favorites', {});
  if (!all[id]) return { ok: false, error: '收藏夹不存在' };
  delete all[id];
  saveGlobalJSON('favorites', all);
  return { ok: true };
}

export function addStoryToFavorite(storyId: string, favoriteId: string): boolean {
  const all = loadGlobalJSON<Record<string, StoryFavoriteRow>>('story_favorites', {});
  for (const _id in all) {
    if (all[_id].story_id === storyId && all[_id].favorite_id === favoriteId) {
      return false;
    }
  }
  const favs = loadGlobalJSON<Record<string, FavoriteRow>>('favorites', {});
  if (!favs[favoriteId]) return false;
  // 故事存在校验：检查落盘文件（单文件 or perStory 目录）
  if (
    !fs.existsSync(storyFilePath(storyId)) &&
    !readStoryManifest(getStoryDir(getDataDir(), storyId))
  ) {
    return false;
  }
  const row: StoryFavoriteRow = {
    story_id: storyId,
    favorite_id: favoriteId,
    added_at: nowISO(),
  };
  const newId = `${storyId}__${favoriteId}`;
  all[newId] = row;
  saveGlobalJSON('story_favorites', all);
  return true;
}

export function removeStoryFromFavorite(storyId: string, favoriteId: string): boolean {
  const all = loadGlobalJSON<Record<string, StoryFavoriteRow>>('story_favorites', {});
  let changed = false;
  for (const _id in all) {
    if (all[_id].story_id === storyId && all[_id].favorite_id === favoriteId) {
      delete all[_id];
      changed = true;
    }
  }
  if (changed) saveGlobalJSON('story_favorites', all);
  return changed;
}

export function getFavoritesForStory(storyId: string): FavoriteRow[] {
  const assocs = loadGlobalJSON<Record<string, StoryFavoriteRow>>('story_favorites', {});
  const favs = loadGlobalJSON<Record<string, FavoriteRow>>('favorites', {});
  const result: FavoriteRow[] = [];
  for (const _id in assocs) {
    if (assocs[_id].story_id === storyId && favs[assocs[_id].favorite_id]) {
      result.push(favs[assocs[_id].favorite_id]);
    }
  }
  return result;
}

export function getStoryIdsInFavorite(favoriteId: string): string[] {
  const assocs = loadGlobalJSON<Record<string, StoryFavoriteRow>>('story_favorites', {});
  const result: string[] = [];
  for (const _id in assocs) {
    if (assocs[_id].favorite_id === favoriteId) {
      result.push(assocs[_id].story_id);
    }
  }
  return result;
}

export function cleanupStoryFromFavorites(storyId: string): void {
  const all = loadGlobalJSON<Record<string, StoryFavoriteRow>>('story_favorites', {});
  let changed = false;
  for (const _id in all) {
    if (all[_id].story_id === storyId) {
      delete all[_id];
      changed = true;
    }
  }
  if (changed) saveGlobalJSON('story_favorites', all);
}
