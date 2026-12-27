// ============================================================
// ResourceLibraryPage：资源库（外壳页面）
// 高内聚：本页只负责顶栏 + 顶部 Tab 切换 + 渲染对应子面板
// 低耦合：不侵入图片库/模板库内部逻辑，仅组合现有面板
//
// 4 个顶级 Tab：
// - 🖼️ 图片         → ImageLibraryPanel
// - 🎵 BGM          → BgmLibraryPanel（URL 添加，插入正文为 [flash=audio]）
// - 📋 人物模板     → TemplatesPanel
// - 🔍 寻找素材     → FindMaterialPanel（素材网站推荐，增删改查）
// ============================================================

import { useState } from 'react';
import { Icon, type IconName } from '../common/Icon';
import { ImageLibraryPanel } from './ImageLibraryPage';
import { TemplatesPanel } from './TemplatesPage';
import { FindMaterialPanel } from './FindMaterialPanel';
import { BgmLibraryPanel } from '../resource/BgmLibraryPanel';
import { ImageWorkbenchPanel } from '../image/ImageWorkbenchPanel';

interface ResourceLibraryPageProps {
  onBack: () => void;
  onShowAuthor?: () => void;
}

type ResourceTab = 'image' | 'imageTools' | 'bgm' | 'template' | 'material';

const TABS: { key: ResourceTab; label: string; icon: IconName }[] = [
  { key: 'image', label: '图片', icon: 'bookText' },
  // 图片处理是独立工作台面板（格式/压缩/裁剪/拼接/尺寸画布/旋转）
  { key: 'imageTools', label: '图片处理', icon: 'palette' },
  // BGM 紧跟在图片之后（与编辑界面资源库里的顺序保持一致）
  { key: 'bgm', label: 'BGM', icon: 'music' },
  { key: 'template', label: '人物模板', icon: 'copy' },
  { key: 'material', label: '寻找素材', icon: 'search' },
];

export function ResourceLibraryPage({ onBack, onShowAuthor }: ResourceLibraryPageProps) {
  const [activeTab, setActiveTab] = useState<ResourceTab>('image');

  return (
    <div
      className="an-page text-[var(--an-ink)] h-full w-full min-h-0 flex flex-col overflow-hidden"
    >
      {/* 顶栏（紧凑化，避免小窗口占用过多纵向空间） */}
      <div
        className="shrink-0 bg-[var(--an-paper-2)] flex items-center justify-between gap-3 px-3 sm:px-5 py-2"
        style={{ borderBottom: '2px solid var(--an-ink)' }}
      >
        <div className="flex items-center gap-2">
          <button
            onClick={onBack}
            className="an-pill"
            style={{ minHeight: 28, padding: '4px 12px' }}
          >
            <span className="inline-flex items-center gap-1"><Icon name="back" size={14} /> 返回</span>
          </button>
          <h1
            className="text-[var(--an-ink)] flex items-center gap-1.5"
            style={{ fontFamily: 'var(--an-font-display)', fontSize: 19 }}
          >
            <Icon name="folder" size={18} /> 资源库
          </h1>
        </div>
      </div>

      {/* 顶部主 Tab 切换（图片 / 图片处理 / BGM / 人物模板 / 寻找素材）；窄屏横向滚动 */}
      <div
        className="shrink-0 flex items-center gap-1.5 px-3 sm:px-5 py-1.5 overflow-x-auto an-scroll-x"
        style={{ borderBottom: '2px solid var(--an-ink)', background: 'var(--an-paper)' }}
      >
        {TABS.map((t) => {
          const active = activeTab === t.key;
          return (
            <button
              key={t.key}
              onClick={() => setActiveTab(t.key)}
              className={`an-pill px-3 shrink-0 whitespace-nowrap ${active ? 'is-active' : ''}`}
              style={{ minHeight: 28, padding: '4px 12px' }}
            >
              <Icon name={t.icon} size={14} />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* 内容区 */}
      <div className="flex-1 min-h-0 overflow-hidden px-2.5 sm:px-5 py-2 sm:py-3" style={{ width: '100%', maxWidth: 1180, margin: '0 auto' }}>
        <div className="anke-card h-full w-full overflow-hidden min-h-0 flex flex-col">
          {activeTab === 'image' && <ImageLibraryPanel />}
          {activeTab === 'imageTools' && <ImageWorkbenchPanel />}
          {activeTab === 'template' && <TemplatesPanel onShowAuthor={onShowAuthor} />}
          {activeTab === 'material' && <FindMaterialPanel />}
          {activeTab === 'bgm' && (
            <div className="flex-1 min-h-0 overflow-y-auto an-scroll-y p-3">
              <BgmLibraryPanel />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
