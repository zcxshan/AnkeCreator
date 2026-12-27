import { describe, expect, it } from 'vitest';
import { fuzzyMatchName, fuzzyScoreName } from '../ImageLibraryPicker';
import {
  NGA_UPLOAD_INTERVAL_MAX_SEC,
  NGA_UPLOAD_INTERVAL_MIN_SEC,
  NGA_UPLOAD_INTERVAL_DEFAULT_SEC,
  clampNgaUploadIntervalSec,
} from '../../../store/settingStore';

describe('ImageLibraryPicker 名称模糊匹配', () => {
  it('完整子串匹配得分最高', () => {
    expect(fuzzyMatchName('人物_笑脸.png', '笑脸')).toBe(true);
    expect(fuzzyMatchName('人物_笑脸.png', '人物_笑')).toBe(true);
    expect(fuzzyScoreName('人物_笑脸.png', '笑脸')).toBeGreaterThan(
      fuzzyScoreName('人物_大笑脸.png', '人脸'),
    );
  });

  it('忽略分隔符与空格，支持字符顺序模糊命中', () => {
    expect(fuzzyMatchName('Character Happy Face.png', 'happy face')).toBe(true);
    expect(fuzzyMatchName('人物_笑脸.png', '人笑')).toBe(true);
    expect(fuzzyMatchName('人物_哭脸.png', '人笑')).toBe(false);
  });

  it('空关键字视为匹配全部', () => {
    expect(fuzzyMatchName('任意图片.png', '')).toBe(true);
  });
});

describe('NGA 图床上传等待时间设置范围', () => {
  it('默认值在允许范围内且规范化会限制上下界', () => {
    expect(NGA_UPLOAD_INTERVAL_DEFAULT_SEC).toBeGreaterThanOrEqual(NGA_UPLOAD_INTERVAL_MIN_SEC);
    expect(NGA_UPLOAD_INTERVAL_DEFAULT_SEC).toBeLessThanOrEqual(NGA_UPLOAD_INTERVAL_MAX_SEC);
    expect(clampNgaUploadIntervalSec(0)).toBe(NGA_UPLOAD_INTERVAL_MIN_SEC);
    expect(clampNgaUploadIntervalSec(999)).toBe(NGA_UPLOAD_INTERVAL_MAX_SEC);
    expect(clampNgaUploadIntervalSec('')).toBe(NGA_UPLOAD_INTERVAL_DEFAULT_SEC);
    expect(clampNgaUploadIntervalSec('5.6')).toBe(6);
  });
});
