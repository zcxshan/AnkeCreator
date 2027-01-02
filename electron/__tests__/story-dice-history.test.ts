import { describe, it, expect, afterAll, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => os.tmpdir(),
    getAppPath: () => process.env.APP_ROOT || process.cwd(),
    getName: () => 'test-app',
  },
  ipcMain: { handle: () => {} },
}));

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankecreator-dice-'));
process.env.APP_ROOT = tmpDir;

import * as db from '../db-main';

function rec(storyId: string, id: string) {
  return { id, storyId, diceName: id, diceType: '1d100', result: 'D100 = 50', resultDetail: '', sectionId: '', sectionTitle: '', payloadSnapshot: '{}', timestamp: 1 };
}

describe('作品级骰子历史（dice.json）', () => {
  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('不同作品的骰子记录互相隔离，写入不影响正文', async () => {
    const a = db.createStory({ title: '作品 A' });
    const b = db.createStory({ title: '作品 B' });
    const vol = await db.createVolume({ story_id: a.id, title: '第一卷' });
    const chap = await db.createChapter({ story_id: a.id, volume_id: vol.id, title: '第一章' });
    const sec = await db.createSection({ chapter_id: chap.id, title: '第一节', content: '<p>正文保留</p>' });

    await db.setStoryDiceHistory(a.id, [rec(a.id, 'a1')]);
    await db.setStoryDiceHistory(b.id, [rec(b.id, 'b1'), rec(b.id, 'b2')]);

    expect(db.getStoryDiceHistory(a.id)).toHaveLength(1);
    expect((db.getStoryDiceHistory(a.id)[0] as any).id).toBe('a1');
    expect(db.getStoryDiceHistory(b.id)).toHaveLength(2);
    expect(db.getSectionContent(sec.id)).toBe('<p>正文保留</p>');

    const stats = db.listStoriesWithStats();
    expect(stats.find((s: any) => s.id === a.id)?.diceCount).toBe(1);
    expect(stats.find((s: any) => s.id === b.id)?.diceCount).toBe(2);

    // 清空 A 不影响 B
    await db.setStoryDiceHistory(a.id, []);
    expect(db.getStoryDiceHistory(a.id)).toEqual([]);
    expect(db.getStoryDiceHistory(b.id)).toHaveLength(2);
  });
});
