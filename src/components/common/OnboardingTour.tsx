import { useEffect, useState } from 'react';
import { Icon, type IconName } from './Icon';
import { hasSeenOnboarding, useOnboardingStore } from '../../store/onboardingStore';

interface Slide {
  icon: IconName;
  badge: string;
  title: string;
  desc: string;
  points: string[];
  chips: string[];
  tone: string;
}

const SLIDES: Slide[] = [
  {
    icon: 'sparkles',
    badge: '欢迎',
    title: '欢迎使用安科作者助手',
    desc: '从灵感落地到发布分享，一个软件完成安科创作全流程。',
    points: ['创建安科作品，按卷 / 章 / 节组织内容', '内置富文本编辑器，支持骰子、图片、表格与人物', '本地自动保存，随时导出与备份'],
    chips: ['创作', '编辑', '收集', '发布', '备份'],
    tone: 'var(--an-pink)',
  },
  {
    icon: 'bookText',
    badge: '第一步',
    title: '创建你的第一部作品',
    desc: '在首页点击「新建安科」，给作品起个名字就可以开始创作。',
    points: ['左侧目录管理卷、章、节，支持拖拽排序', '每节内容独立保存，频繁切换也不会串内容', '所有修改自动落盘，不需要手动保存'],
    chips: ['新建安科', '目录管理', '自动保存'],
    tone: 'var(--an-sky, #7cc7ff)',
  },
  {
    icon: 'pen',
    badge: '编辑器',
    title: '顺手又强大的正文编辑',
    desc: '样式栏、日期时间、行内图片、表格、骰子与预制排版都在这里。',
    points: ['B/I/U/S、颜色、字号、字体，还能一键插入当前日期与时间', '图片行内插入可与文字同行；表格随内容自动伸展、文字垂直居中', '属性面板底部可保存「预制排版」，点 + 一键插入光标处'],
    chips: ['文字样式', '行内图片', '表格', '预制排版'],
    tone: 'var(--an-lemon, #ffe27a)',
  },
  {
    icon: 'dices',
    badge: '骰子与资源库',
    title: '作品专属骰子与素材库',
    desc: '每部作品拥有独立的骰点记录，素材取用也很方便。',
    points: ['数值 / 选项 / 表达式骰子，投掷过程完整展示', '骰点历史只保存在当前作品，不再混入其他作品', '右侧「资源库」管理图片与 BGM；「人物」管理属性、差分与模板'],
    chips: ['数值骰子', '选项骰子', '资源库', '人物差分'],
    tone: 'var(--an-mint, #9be7c4)',
  },
  {
    icon: 'globe',
    badge: '发现与发布',
    title: '发现安科，一键发布到 NGA',
    desc: '收集灵感、寻找作品，再把你的安科分享给更多人。',
    points: ['「发现安科」整合收集安科、收集安价与寻找安科', '登录 NGA 后关联帖子，预览 BBCode 并发送本节', '支持从 NGA 更新追加新节，也可设置按时发布'],
    chips: ['收集安科', '收集安价', '发送至 NGA', '按时发布'],
    tone: 'var(--an-lavender, #c9b6ff)',
  },
  {
    icon: 'save',
    badge: '数据安全',
    title: '随时备份，放心创作',
    desc: '作品数据保存在本机，自动快照与导出功能为创作兜底。',
    points: ['每日自动快照，保留最近 4 份，可手动创建、恢复、删除', '支持整部作品导出 JSON 与 EPUB，换机也能完整还原', '以后想再看这段教程，可在「设置 → 新手教程」中再次体验'],
    chips: ['自动快照', '导出 JSON', '导出 EPUB', '设置重播'],
    tone: 'var(--an-peach, #ffc4a8)',
  },
];

export function OnboardingTour() {
  const open = useOnboardingStore((s) => s.open);
  const finish = useOnboardingStore((s) => s.finish);
  const [index, setIndex] = useState(0);

  // 首次使用自动体验（完成或跳过后写入已体验标记，不再自动弹出）
  useEffect(() => {
    if (hasSeenOnboarding()) return;
    const timer = window.setTimeout(() => {
      if (!hasSeenOnboarding()) useOnboardingStore.getState().start();
    }, 550);
    return () => window.clearTimeout(timer);
  }, []);

  // 每次打开从第一页开始
  useEffect(() => {
    if (open) setIndex(0);
  }, [open]);

  // 键盘：Esc 跳过，左右方向键切换
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        finish();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setIndex((i) => Math.min(SLIDES.length - 1, i + 1));
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setIndex((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, finish]);

  if (!open) return null;

  const slide = SLIDES[index];
  const isLast = index === SLIDES.length - 1;
  const progress = ((index + 1) / SLIDES.length) * 100;

  return (
    <div className="anke-onboarding-overlay" role="dialog" aria-modal="true" aria-label="新手教程动画">
      <style>{`
        @keyframes ankeOnbFadeIn { from { opacity: 0; } to { opacity: 1; } }
        @keyframes ankeOnbCardIn {
          0% { opacity: 0; transform: translateY(26px) scale(0.94); }
          70% { opacity: 1; transform: translateY(-4px) scale(1.01); }
          100% { opacity: 1; transform: translateY(0) scale(1); }
        }
        @keyframes ankeOnbFloat {
          0%, 100% { transform: translateY(0) rotate(-3deg); }
          50% { transform: translateY(-10px) rotate(3deg); }
        }
        @keyframes ankeOnbPulse {
          0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--onb-tone, #ffb7d5) 55%, transparent); }
          70% { box-shadow: 0 0 0 22px transparent; }
          100% { box-shadow: 0 0 0 0 transparent; }
        }
        @keyframes ankeOnbSlideUp {
          from { opacity: 0; transform: translateY(14px); }
          to { opacity: 1; transform: translateY(0); }
        }
        @keyframes ankeOnbChipIn {
          0% { opacity: 0; transform: translateY(8px) scale(0.9); }
          100% { opacity: 1; transform: translateY(0) scale(1); }
        }
        @keyframes ankeOnbBar {
          from { width: 0%; }
        }
        .anke-onboarding-overlay {
          position: fixed;
          inset: 0;
          z-index: 12000;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 18px;
          background: rgba(24, 18, 32, 0.62);
          backdrop-filter: blur(5px);
          animation: ankeOnbFadeIn 0.25s ease-out;
        }
        .anke-onboarding-card {
          position: relative;
          width: min(760px, 100%);
          max-height: min(90dvh, 760px);
          overflow-y: auto;
          background: var(--an-paper-2, var(--bg-card));
          color: var(--text-primary);
          border: 3px solid var(--an-ink, #2b2b2b);
          border-radius: 22px;
          box-shadow: 0 10px 0 var(--an-ink, #2b2b2b), 0 26px 60px rgba(0, 0, 0, 0.35);
          animation: ankeOnbCardIn 0.42s cubic-bezier(0.22, 1.2, 0.36, 1);
        }
        .anke-onboarding-hero {
          position: relative;
          overflow: hidden;
          padding: 22px 24px 18px;
          background: color-mix(in srgb, var(--onb-tone, #ffb7d5) 28%, var(--an-paper, #fff));
          border-bottom: 3px solid var(--an-ink, #2b2b2b);
        }
        .anke-onboarding-hero::before {
          content: '';
          position: absolute;
          inset: 0;
          background-image: radial-gradient(var(--an-ink, #2b2b2b) 1px, transparent 1px);
          background-size: 16px 16px;
          opacity: 0.08;
          pointer-events: none;
        }
        .anke-onboarding-orb {
          width: 70px;
          height: 70px;
          border-radius: 50%;
          display: flex;
          align-items: center;
          justify-content: center;
          background: var(--onb-tone, #ffb7d5);
          border: 3px solid var(--an-ink, #2b2b2b);
          box-shadow: 0 5px 0 var(--an-ink, #2b2b2b);
          animation: ankeOnbFloat 3.2s ease-in-out infinite, ankeOnbPulse 2.4s ease-out infinite;
          flex-shrink: 0;
        }
        .anke-onboarding-float {
          position: absolute;
          border: 2px solid var(--an-ink, #2b2b2b);
          border-radius: 12px;
          padding: 4px 9px;
          font-size: 11px;
          font-weight: 700;
          background: var(--an-paper, #fff);
          box-shadow: 0 3px 0 var(--an-ink, #2b2b2b);
          animation: ankeOnbFloat 4s ease-in-out infinite;
          white-space: nowrap;
        }
        .anke-onboarding-body { padding: 20px 24px 16px; }
        .anke-onboarding-point {
          display: flex;
          align-items: flex-start;
          gap: 8px;
          padding: 8px 10px;
          border: 2px solid var(--an-ink, #2b2b2b);
          border-radius: 12px;
          background: var(--an-paper, #fff);
          animation: ankeOnbSlideUp 0.4s ease-out both;
        }
        .anke-onboarding-chip {
          padding: 4px 10px;
          border-radius: 999px;
          border: 2px solid var(--an-ink, #2b2b2b);
          font-size: 11px;
          font-weight: 700;
          background: var(--an-card, #fff);
          box-shadow: 0 2px 0 var(--an-ink, #2b2b2b);
          animation: ankeOnbChipIn 0.35s ease-out both;
        }
        .anke-onboarding-footer {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 14px 24px 18px;
          border-top: 2px dashed var(--an-ink-faint, #c9c9c9);
        }
        .anke-onboarding-btn {
          border-radius: 999px;
          border: 2px solid var(--an-ink, #2b2b2b);
          padding: 8px 16px;
          font-size: 13px;
          font-weight: 700;
          cursor: pointer;
          transition: transform 0.12s ease;
        }
        .anke-onboarding-btn:active { transform: translateY(1px); }
        @media (max-width: 560px) {
          .anke-onboarding-overlay { padding: 10px; }
          .anke-onboarding-hero { padding: 16px 16px 14px; }
          .anke-onboarding-body { padding: 14px 16px 12px; }
          .anke-onboarding-footer { padding: 12px 16px 14px; flex-wrap: wrap; }
          .anke-onboarding-float { display: none; }
        }
      `}</style>

      <div
        className="anke-onboarding-card"
        style={{ ['--onb-tone' as any]: slide.tone }}
      >
        {/* 顶部插画区域 */}
        <div className="anke-onboarding-hero">
          <div className="flex items-center gap-4 relative z-[1]">
            <div className="anke-onboarding-orb" key={slide.icon}>
              <Icon name={slide.icon} size={34} />
            </div>
            <div className="min-w-0">
              <div
                className="text-[11px] font-bold inline-block px-2 py-0.5 rounded-full mb-1"
                style={{ background: 'var(--an-paper, #fff)', border: '2px solid var(--an-ink, #2b2b2b)' }}
              >
                {slide.badge} · {index + 1}/{SLIDES.length}
              </div>
              <h2
                className="text-[20px] sm:text-[24px] font-bold leading-tight"
                style={{ fontFamily: 'var(--an-font-display)', color: 'var(--an-ink, #2b2b2b)' }}
              >
                {slide.title}
              </h2>
            </div>
          </div>
          <span className="anke-onboarding-float" style={{ top: 18, right: 26 }}>
            {slide.chips[0]}
          </span>
          <span
            className="anke-onboarding-float"
            style={{ bottom: 12, right: 78, animationDelay: '0.8s' }}
          >
            {slide.chips[1] ?? '安科创作'}
          </span>
        </div>

        {/* 正文区域 */}
        <div className="anke-onboarding-body" key={index}>
          <p className="text-[13px] leading-relaxed text-[var(--text-primary)] mb-3">{slide.desc}</p>
          <div className="space-y-2">
            {slide.points.map((p, i) => (
              <div
                key={i}
                className="anke-onboarding-point"
                style={{ animationDelay: `${0.08 + i * 0.08}s` }}
              >
                <span
                  className="inline-flex items-center justify-center w-5 h-5 rounded-full text-[11px] font-bold shrink-0"
                  style={{ background: slide.tone, border: '1.5px solid var(--an-ink, #2b2b2b)' }}
                >
                  {i + 1}
                </span>
                <span className="text-[12.5px] leading-relaxed">{p}</span>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-1.5 mt-3">
            {slide.chips.map((c, i) => (
              <span
                key={c}
                className="anke-onboarding-chip"
                style={{ animationDelay: `${0.22 + i * 0.06}s` }}
              >
                {c}
              </span>
            ))}
          </div>
        </div>

        {/* 底部进度与按钮 */}
        <div className="anke-onboarding-footer">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={finish}
              className="text-[12px] text-[var(--text-secondary)] underline underline-offset-2 hover:text-[var(--an-ink)]"
            >
              跳过教程
            </button>
            <div className="flex items-center gap-1" aria-label="教程进度">
              {SLIDES.map((_, i) => (
                <button
                  key={i}
                  type="button"
                  aria-label={`第 ${i + 1} 步`}
                  onClick={() => setIndex(i)}
                  style={{
                    width: i === index ? 20 : 8,
                    height: 8,
                    borderRadius: 999,
                    border: '1.5px solid var(--an-ink, #2b2b2b)',
                    background: i === index ? slide.tone : 'var(--an-paper, #fff)',
                    transition: 'all 0.2s ease',
                    cursor: 'pointer',
                  }}
                />
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2 ml-auto">
            {index > 0 && (
              <button
                type="button"
                onClick={() => setIndex((i) => Math.max(0, i - 1))}
                className="anke-onboarding-btn"
                style={{ background: 'var(--an-paper, #fff)', color: 'var(--an-ink, #2b2b2b)' }}
              >
                上一步
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (isLast) finish();
                else setIndex((i) => Math.min(SLIDES.length - 1, i + 1));
              }}
              className="anke-onboarding-btn"
              style={{
                background: isLast ? 'var(--an-pink, #ff7eb6)' : 'var(--an-ink, #2b2b2b)',
                color: '#fff',
                boxShadow: '0 3px 0 var(--an-ink, #2b2b2b)',
              }}
            >
              {isLast ? '开始创作' : '下一步'}
            </button>
          </div>
        </div>

        {/* 底部进度条动画 */}
        <div style={{ height: 5, background: 'var(--an-ink-faint, #e5e5e5)' }}>
          <div
            style={{
              height: '100%',
              width: `${progress}%`,
              background: slide.tone,
              borderRight: '2px solid var(--an-ink, #2b2b2b)',
              transition: 'width 0.35s ease',
            }}
          />
        </div>
      </div>
    </div>
  );
}
