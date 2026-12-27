import type { Chapter, SectionMeta, Volume } from '../types';

export interface NgaSectionGroup {
  key: string;
  label: string;
  items: SectionMeta[];
}

/** 按卷/章分组节列表，并支持按节标题关键字过滤（发送/定时发布共用） */
export function buildSectionGroups(
  volumes: Volume[],
  chapters: Chapter[],
  sections: SectionMeta[],
  keyword: string,
): NgaSectionGroup[] {
  const kw = keyword.trim().toLowerCase();
  const matches = (s: SectionMeta) => !kw || s.title.toLowerCase().includes(kw);

  const sortedVolumes = [...volumes].sort((a, b) => a.order_index - b.order_index);
  const sortedChapters = [...chapters].sort((a, b) => a.order_index - b.order_index);
  const sortedSections = [...sections].sort((a, b) => a.order_index - b.order_index);

  const groups: NgaSectionGroup[] = [];

  for (const volume of sortedVolumes) {
    const volumeChapters = sortedChapters.filter((c) => c.volume_id === volume.id);
    for (const chapter of volumeChapters) {
      const items = sortedSections.filter((s) => s.chapter_id === chapter.id).filter(matches);
      if (items.length > 0) {
        groups.push({ key: chapter.id, label: `${volume.title} / ${chapter.title}`, items });
      }
    }
  }

  const orphanChapters = sortedChapters.filter((c) => !c.volume_id);
  for (const chapter of orphanChapters) {
    const items = sortedSections.filter((s) => s.chapter_id === chapter.id).filter(matches);
    if (items.length > 0) {
      groups.push({ key: chapter.id, label: chapter.title, items });
    }
  }

  // 兜底：未归属任何章/卷的节
  const chapterIds = new Set(sortedChapters.map((c) => c.id));
  const loose = sortedSections.filter((s) => !chapterIds.has(s.chapter_id)).filter(matches);
  if (loose.length > 0) groups.push({ key: 'loose', label: '未归类', items: loose });

  return groups;
}
