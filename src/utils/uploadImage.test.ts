import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock platform: isCapacitor = true
vi.mock('./platform', () => ({
  isCapacitor: true,
  isElectron: false,
  isWeb: false,
  isMobile: true,
}));

// Mock settingStore: imageStoreMode = 'local'
vi.mock('../store/settingStore', () => ({
  useSettingStore: {
    getState: () => ({ imageStoreMode: 'local', localUploadEnabled: true }),
  },
}));

// Mock imageWarningStore
vi.mock('../store/imageWarningStore', () => ({
  useImageWarningStore: {
    getState: () => ({ showImageWarning: () => Promise.resolve(true) }),
  },
}));

// Mock LocalImageWarningDialog
vi.mock('../components/common/LocalImageWarningDialog', () => ({
  LOCAL_IMAGE_WARNING_DISMISSED_KEY: 'local_image_warning_dismissed',
}));

// Mock @capacitor/filesystem: writeFile rejects
vi.mock('@capacitor/filesystem', () => ({
  Filesystem: {
    writeFile: vi.fn().mockRejectedValue(new Error('写入失败')),
  },
  Directory: { Data: 'DATA', Documents: 'DOCUMENTS' },
}));

describe('uploadImageFile - Capacitor 写盘失败时返回错误', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('Filesystem.writeFile 失败时返回 ok:false，不落 base64 data URL', async () => {
    const { uploadImageFile } = await import('./uploadImage');
    const file = new File(['hello'], 'test.png', { type: 'image/png' });
    const result = await uploadImageFile(file);
    // 硬约束：正文内容里不存 base64，写盘失败就报错让用户重试
    expect(result.ok).toBe(false);
    expect(result.url).toBeUndefined();
    expect(result.error).toBeTruthy();
  });
});
