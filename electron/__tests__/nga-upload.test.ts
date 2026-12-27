import { describe, expect, it } from 'vitest';
import {
  buildNgaImageUrl,
  extractNgaAuthToken,
  extractNgaImagePath,
  parseNgaAttachmentResponse,
  parseNgaJsonAttachmentResponse,
} from '../data-core/ngaUpload';

describe('NGA 图床上传解析', () => {
  it('从发帖页 __U 提取 auth 凭证', () => {
    const html = `var __U = {"uid":123,"auth":"abcd1234efgh","username":"test"};`;
    expect(extractNgaAuthToken(html)).toBe('abcd1234efgh');
  });

  it('缺少 auth 时返回 null', () => {
    expect(extractNgaAuthToken('<html>请先登录</html>')).toBeNull();
  });

  it('从上传响应 JS 中提取 ./mon_ 图片路径', () => {
    const text = `document.getElementById('vtfevgtrfeg0').src='./mon_202412/06/9bQkeq-2tv8ZaT3cSvi-ho.jpg?aid~123$abc$xyz'`;
    expect(extractNgaImagePath(text)).toBe('mon_202412/06/9bQkeq-2tv8ZaT3cSvi-ho.jpg');
  });

  it('从响应中直接匹配不带 ./ 的路径', () => {
    const text = 'img src="mon_202501/01/abcDEF123.png"';
    expect(extractNgaImagePath(text)).toBe('mon_202501/01/abcDEF123.png');
  });

  it('响应无图片路径时返回 null', () => {
    expect(extractNgaImagePath('<html>上传失败</html>')).toBeNull();
  });

  it('拼接站内图片 URL', () => {
    expect(buildNgaImageUrl('mon_202412/06/9bQkeq-2tv8ZaT3cSvi-ho.jpg')).toBe(
      'https://img.nga.cn/attachments/mon_202412/06/9bQkeq-2tv8ZaT3cSvi-ho.jpg',
    );
    expect(buildNgaImageUrl('./mon_202501/01/abc.png')).toBe(
      'https://img.nga.cn/attachments/mon_202501/01/abc.png',
    );
  });
});

describe('NGA 附件响应解析（发布前必须带上 attachment/checkCode）', () => {
  it('解析 JS src 中的附件标识、校验码与图片路径', () => {
    const text = `document.getElementById('vtfevgtrfeg0').src='./mon_202612/16/f0Q95-950xoKTtoS8w-9l.jpg?aid~950xoKTtoS8w-9l$0123456789abcdef0123456789abcdef$'`;
    expect(parseNgaAttachmentResponse(text)).toEqual({
      attachment: 'aid~950xoKTtoS8w-9l',
      checkCode: '0123456789abcdef0123456789abcdef',
      imagePath: 'mon_202612/16/f0Q95-950xoKTtoS8w-9l.jpg',
    });
  });

  it('缺少校验码时返回 null（避免拿到不可用链接）', () => {
    const text = `document.getElementById('vtfevgtrfeg0').src='./mon_202612/16/abc.jpg?aid~abc$'`;
    expect(parseNgaAttachmentResponse(text)).toBeNull();
  });

  it('缺少附件标识时返回 null', () => {
    const text = `document.getElementById('vtfevgtrfeg0').src='./mon_202612/16/abc.jpg?$0123456789abcdef0123456789abcdef$'`;
    expect(parseNgaAttachmentResponse(text)).toBeNull();
  });

  it('只有 mon_ 路径、缺少附件信息时返回 null', () => {
    expect(parseNgaAttachmentResponse('<html>mon_202501/01/abc.png</html>')).toBeNull();
  });
});

describe('NGA lite=js 上传响应解析（实测格式）', () => {
  const sample =
    "{data:{attachments:'fid~784~watermark~~aid~lsQ4-1hpq~ext~webp~url_utf8_org_name~avatar.png~path~mon_202612/17~url_dscp~~size~6904~name~lsQ4-1hpqK7ToS50-50.webp~tmp_file~/data/www/img.nga.cn/temp_attachments/lsQ4-1hpq.png.tmp.webp~tmp_shoot_size~6904~isimg~1~w~180~h~180~thumb~24',attachments_check:'e481cb2d37780f74c6789f3202cdeb57',url:'mon_202612/17/lsQ4-1hpqK7ToS50-50.webp',isImg:'1',thumb:'24',isVideo:'0'}}";

  it('原样保留 attachments（含 fid~…~watermark~~ 前缀）与校验码', () => {
    const info = parseNgaJsonAttachmentResponse(sample);
    expect(info).not.toBeNull();
    expect(info!.attachment.startsWith('fid~784~watermark~~aid~lsQ4-1hpq')).toBe(true);
    expect(info!.checkCode).toBe('e481cb2d37780f74c6789f3202cdeb57');
    expect(info!.imagePath).toBe('mon_202612/17/lsQ4-1hpqK7ToS50-50.webp');
  });

  it('缺少 attachments_check 时返回 null', () => {
    const broken = sample.replace(/attachments_check:'[^']*'/, '');
    expect(parseNgaJsonAttachmentResponse(broken)).toBeNull();
  });

  it('缺少 url 时返回 null', () => {
    const broken = sample.replace(/,url:'[^']*'/, '');
    expect(parseNgaJsonAttachmentResponse(broken)).toBeNull();
  });
});
