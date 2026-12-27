import { describe, expect, it } from 'vitest';
import {
  DEFAULT_NGA_UPLOAD_THREAD_URL,
  buildImageReplyContent,
  parseNgaThreadFid,
  parseNgaThreadTid,
} from './ngaImageUpload';

describe('parseNgaThreadFid - 从 NGA 帖子链接解析上传版块', () => {
  it('默认收集帖解析为安科版 784', () => {
    expect(DEFAULT_NGA_UPLOAD_THREAD_URL).toBe(
      'https://bbs.nga.cn/read.php?tid=48119302',
    );
    expect(parseNgaThreadFid('https://bbs.nga.cn/read.php?tid=48119302&_ff=784')).toBe('784');
  });

  it('支持 _ff 参数', () => {
    expect(parseNgaThreadFid('https://bbs.nga.cn/read.php?tid=123&_ff=-447601')).toBe('-447601');
  });

  it('支持 fid 参数', () => {
    expect(parseNgaThreadFid('https://nga.178.com/thread.php?fid=650')).toBe('650');
  });

  it('无法解析时返回空字符串（由主进程从回复页自动识别）', () => {
    expect(parseNgaThreadFid('https://bbs.nga.cn/read.php?tid=1')).toBe('');
    expect(parseNgaThreadFid('')).toBe('');
  });

  it('可以指定自定义回退值', () => {
    expect(parseNgaThreadFid('', '123')).toBe('123');
  });
});

describe('parseNgaThreadTid - 解析主题 tid', () => {
  it('默认收集帖解析为 48119302', () => {
    expect(parseNgaThreadTid(DEFAULT_NGA_UPLOAD_THREAD_URL)).toBe('48119302');
    expect(parseNgaThreadTid('https://bbs.nga.cn/read.php?tid=48119302&_ff=784')).toBe('48119302');
  });

  it('兼容其他查询参数顺序', () => {
    expect(parseNgaThreadTid('https://nga.178.com/read.php?_ff=784&tid=42')).toBe('42');
  });

  it('无法解析时返回空字符串', () => {
    expect(parseNgaThreadTid('https://bbs.nga.cn/thread.php?fid=784')).toBe('');
    expect(parseNgaThreadTid('')).toBe('');
  });
});

describe('buildImageReplyContent - 图床回复正文', () => {
  it('按「图片名称:url」逐行列出（行末不加逗号）', () => {
    expect(
      buildImageReplyContent([
        { fileName: 'cover.png', imagePath: 'mon_202612/17/aa.webp' },
        { fileName: '立绘.png', imagePath: 'mon_202612/17/bb.webp' },
      ]),
    ).toBe(
      [
        '以下是上传的图片：',
        'cover.png:https://img.nga.cn/attachments/mon_202612/17/aa.webp',
        '立绘.png:https://img.nga.cn/attachments/mon_202612/17/bb.webp',
      ].join('\n'),
    );
  });

  it('已有完整 URL 时直接使用，并去掉路径开头的 ./', () => {
    expect(
      buildImageReplyContent([
        { fileName: 'a.jpg', imagePath: './mon_202612/17/cc.jpg', url: 'https://img.nga.cn/attachments/mon_202612/17/cc.jpg' },
        { fileName: '', imagePath: './mon_202612/17/dd.jpg' },
      ]),
    ).toBe(
      [
        '以下是上传的图片：',
        'a.jpg:https://img.nga.cn/attachments/mon_202612/17/cc.jpg',
        '未命名:https://img.nga.cn/attachments/mon_202612/17/dd.jpg',
      ].join('\n'),
    );
  });
});

