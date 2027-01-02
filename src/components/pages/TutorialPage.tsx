import { useState, type ReactNode } from 'react';
import { Icon, type IconName } from '../common/Icon';

interface TutorialPageProps {
  onBack: () => void;
  onShowAuthor?: () => void;
}

interface TutorialStep {
  title: string;
  description: ReactNode;
}

interface TutorialTopic {
  id: string;
  icon: IconName;
  title: string;
  summary: string;
  steps: TutorialStep[];
}

const TUTORIAL_TOPICS: TutorialTopic[] = [
  {
    id: 'start',
    icon: 'pen',
    title: '1. 开始创作',
    summary: '新建作品、管理目录、自动保存',
    steps: [
      {
        title: '新建作品',
        description: '在首页点击「新建安科」，填写标题后创建。作品会自动保存在本机，下次打开可在「我的作品」中找到。',
      },
      {
        title: '目录结构',
        description: '作品按「卷 → 章 → 节」组织。在编辑界面左侧目录可以新增、重命名、拖拽排序或删除；点击任意一节即可切换编辑。',
      },
      {
        title: '自动保存',
        description: '编辑内容会自动保存，无需手动点保存。切换节或返回首页前，正在输入的内容也会先落盘。',
      },
    ],
  },
  {
    id: 'editor',
    icon: 'fileText',
    title: '2. 编辑正文与排版',
    summary: '文字样式、图片、表格、预制排版、日期时间',
    steps: [
      {
        title: '文字样式',
        description: '工具栏第一行可设置粗体、斜体、下划线、删除线、上下标、颜色、字号、字体；右侧「日历 / 时钟」按钮可一键插入当前日期（年-月-日）与当前时间（时:分:秒）。',
      },
      {
        title: '图片与表格',
        description: '从资源库、人物差分或工具栏插入的图片为行内图片，可与文字同处一行，选中后支持四角缩放与删除；表格保留最小尺寸并随内容自动伸展，单元格文字默认垂直居中。',
      },
      {
        title: '预制排版',
        description: '编辑界面右侧「属性」面板底部提供「预制排版」。点击「新增排版」保存常用 BBCode（例如 [b]名称[/b]：[i]台词[/i]），之后点击该条右侧「+」即可插入光标处。',
      },
      {
        title: '列表 / 引用 / 折叠 / 代码 / 链接',
        description: '工具栏第二行提供列表、对齐、图片、骰子、安价标记、表情、引用、折叠、表格、代码、链接、撤销与重做。常见快捷键：Ctrl+B 粗体、Ctrl+I 斜体、Ctrl+U 下划线、Ctrl+Z 撤销、Ctrl+F 搜索。',
      },
    ],
  },
  {
    id: 'dice',
    icon: 'dices',
    title: '3. 骰子与娱乐',
    summary: '数值 / 选项 / 表达式骰子、骰点记录、转盘',
    steps: [
      {
        title: '插入骰子',
        description: '点击工具栏「骰子」配置数值骰子或选项骰子；选项骰子可填写每个选项的骰点范围与内容。插入后点击卡片「投掷」即可掷骰，已投掷的骰子可重掷前先确认状态。',
      },
      {
        title: '骰点记录独立保存',
        description: '每部作品的骰点历史只属于该作品，保存在对应作品中，不会和其他作品混在一起。编辑界面右侧「骰点」面板可按时间或平铺查看当前作品记录，并支持插入、恢复、跳转。',
      },
      {
        title: '快速骰子与转盘',
        description: '右侧「属性」顶部的「快速骰子」支持输入 1d100、2d6+3 等表达式并一键复制；首页「娱乐」中还有独立骰子试玩与多阶段转盘。',
      },
    ],
  },
  {
    id: 'resource',
    icon: 'image',
    title: '4. 资源库与人物',
    summary: '图片 / BGM、本地标记、人物属性与差分',
    steps: [
      {
        title: '资源库',
        description: '编辑界面右侧「资源库」Tab 包含图片与 BGM。图片区分本地与 URL 来源，支持双击放大、框选/多选、批量操作；本地上传图片插入正文后会显示「本地」标记。',
      },
      {
        title: '人物角色',
        description: '右侧「人物」面板可管理人物属性、差分图片分类与关系；属性可复刻给其他人物。编辑界面右侧人物模块支持直接从人物模板库导入人物。',
      },
      {
        title: 'BGM',
        description: '在资源库的 BGM 模块通过 URL 添加音乐，点击即可插入音频块，导出 NGA BBCode 时使用 [flash=audio] 标签。',
      },
    ],
  },
  {
    id: 'discover',
    icon: 'search',
    title: '5. 发现与收集安科',
    summary: '收集安科、收集安价、寻找安科',
    steps: [
      {
        title: '发现安科',
        description: '首页「发现安科」整合了收集安科、收集安价与寻找安科。收集页面支持 NGA 与骨碌碌；遇到失败页面会先重试，仍失败时询问是否忽略后再导出，避免漏楼层。',
      },
      {
        title: '导入到作品',
        description: '收集结果可导出 JSON 或直接导入作品。编辑界面「导入安价」与独立收集安价功能一致，并默认沿用当前作品关联的帖子链接；更新功能抓取的新节会追加到作品末尾。',
      },
    ],
  },
  {
    id: 'nga',
    icon: 'globe',
    title: '6. 发布到 NGA',
    summary: '登录、关联帖子、发送本节、图床与 URL 规则',
    steps: [
      {
        title: '登录 NGA',
        description: '打开「设置」，最上方「NGA 登录态」区域可打开应用内登录窗口或粘贴 Cookie。登录后可访问受限内容并向关联帖子发送正文。',
      },
      {
        title: '发送本节',
        description: '先为作品关联 NGA 帖子，再点击「发送至 NGA」选择当前节，预览 BBCode 并确认。若正文含本地图片占位符，会先弹窗提示确认；为保护账号，请控制发送频率。',
      },
      {
        title: '从 NGA 更新与按时发布',
        description: '「从 NGA 更新」会按关联帖子抓取新楼层并追加到作品最后；「按时发布」可设置定时发送任务，到点自动执行。',
      },
      {
        title: 'NGA URL 前缀规则',
        description: '设置中可配置多条 NGA URL 前缀与正则匹配规则，自动为 /mon_ 图片和 BGM 补全前缀，前缀失效时会自动切换下一条。',
      },
    ],
  },
  {
    id: 'data',
    icon: 'save',
    title: '7. 导出、备份与安卓',
    summary: '导出 JSON / EPUB、快照、主题、安卓适配',
    steps: [
      {
        title: '导出与导入作品',
        description: '在「我的作品」中可把整部作品导出为 JSON（图片会内嵌，换机也能正常显示），或重新导入。也可导出为 EPUB 电子书用于阅读。',
      },
      {
        title: '快照与数据目录',
        description: '设置中「数据目录与备份」展示数据位置，每日自动备份安科作品数据并保留最近 4 份，可手动创建、恢复或删除快照。卸载与覆盖安装均有数据保留提示。',
      },
      {
        title: '主题与安卓端',
        description: '设置中可切换亮色 / 暗色 / 跟随系统。安卓端支持响应式面板、物理返回键逐层拦截、切后台自动保存、外部链接使用系统浏览器打开，并在编辑/阅读页隐藏底部导航腾出空间。',
      },
    ],
  },
  {
    id: 'settings',
    icon: 'settings',
    title: '8. 设置与新手教程',
    summary: '再次体验新手教程动画、音效与显示选项',
    steps: [
      {
        title: '再次体验新手教程',
        description: '首次打开软件会自动播放新手教程动画。之后如果想再看，可在「设置」的「新手教程」区域点击「再次体验新手教程」随时重播。',
      },
      {
        title: '常用设置',
        description: '设置中还包含写作模式（打字机、首行缩进、稿纸横线）、骰子音效、属性 S 级阈值等选项，修改后即时生效并自动保存。',
      },
    ],
  },
];

export function TutorialPage({ onBack, onShowAuthor }: TutorialPageProps) {
  const [expandedId, setExpandedId] = useState<string | null>('start');

  return (
    <div className="an-page text-[var(--text-primary)] min-h-full w-full flex flex-col items-center">
      <div className="w-full max-w-[1100px] px-4 sm:px-6 py-6 sm:py-8">
        <div
          className="flex items-center gap-3 mb-6 px-5 py-4"
          style={{ background: 'var(--an-paper-2)', border: '3px solid var(--an-ink)', borderRadius: 'var(--an-radius-md)' }}
        >
          <button onClick={onBack} className="an-pill">
            <Icon name="back" size={16} /> 返回首页
          </button>
          <h1
            className="inline-flex items-center gap-2 text-[var(--an-ink)]"
            style={{ fontFamily: 'var(--an-font-display)', fontSize: 24 }}
          >
            <Icon name="bookText" size={22} /> 使用教程
          </h1>
          {onShowAuthor && (
            <button onClick={onShowAuthor} className="an-pill ml-auto">
              <span className="inline-flex items-center gap-1.5"><Icon name="info" size={14} /> 关于作者</span>
            </button>
          )}
        </div>

        <div className="an-bubble mb-6" style={{ fontSize: 13, lineHeight: 1.8 }}>
          <b className="text-[var(--an-pink)]">快速上手：</b>
          共 {TUTORIAL_TOPICS.length} 个主题，点击卡片展开对应步骤，按「创作 → 编辑 → 发布 → 备份」顺序阅读即可快速熟悉。
        </div>

        <div className="lg:grid lg:grid-cols-[190px_1fr] lg:gap-6 lg:items-start">
          <nav className="hidden lg:block sticky top-0 self-start">
            <div className="an-card p-3 space-y-1.5" style={{ background: 'var(--an-paper-2)' }}>
              <div className="text-[var(--an-ink-soft)] text-xs font-semibold px-2 pb-1">教程目录</div>
              {TUTORIAL_TOPICS.map((topic) => (
                <button
                  key={topic.id}
                  onClick={() => {
                    setExpandedId(topic.id);
                    document
                      .getElementById(`topic-${topic.id}`)
                      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }}
                  className="an-pill w-full justify-start text-left"
                  style={{ height: 32, fontSize: 12 }}
                >
                  {topic.title.replace(/^\d+\.\s*/, '')}
                </button>
              ))}
            </div>
          </nav>

          <div className="space-y-3 min-w-0">
            {TUTORIAL_TOPICS.map((topic) => {
              const isExpanded = expandedId === topic.id;
              return (
                <div
                  key={topic.id}
                  id={`topic-${topic.id}`}
                  className="an-card overflow-hidden scroll-mt-4"
                  style={{
                    borderColor: isExpanded ? 'var(--an-ink)' : undefined,
                    boxShadow: isExpanded ? '0 5px 0 var(--an-ink)' : undefined,
                  }}
                >
                  <button
                    onClick={() => setExpandedId(isExpanded ? null : topic.id)}
                    className="w-full px-5 py-4 flex items-center gap-3 transition-colors"
                    style={{ background: isExpanded ? 'var(--an-lemon-soft)' : 'var(--an-card)' }}
                  >
                    <div
                      className="flex w-10 h-10 rounded-full items-center justify-center flex-shrink-0"
                      style={{ background: 'var(--an-sky-soft)', border: '2px solid var(--an-ink)' }}
                    >
                      <Icon name={topic.icon} size={20} />
                    </div>
                    <div className="flex-1 text-left">
                      <div className="text-[var(--an-ink)] text-sm font-semibold">{topic.title}</div>
                      <div className="text-[var(--text-secondary)] text-xs mt-0.5">{topic.summary}</div>
                    </div>
                    <span
                      className="text-sm font-bold transition-transform"
                      style={{
                        color: 'var(--an-ink)',
                        transform: isExpanded ? 'rotate(180deg)' : 'rotate(0deg)',
                        display: 'inline-block',
                      }}
                    >
                      ▼
                    </span>
                  </button>

                  {isExpanded && (
                    <div className="px-5 pb-5" style={{ borderTop: '2px solid var(--an-ink)' }}>
                      <div className="pt-4 space-y-2">
                        {topic.steps.map((step, idx) => (
                          <div
                            key={idx}
                            className="p-3 flex gap-3"
                            style={{
                              background: 'var(--an-paper-2)',
                              border: '2px solid var(--an-ink)',
                              borderRadius: 12,
                            }}
                          >
                            <div
                              className="flex-shrink-0 w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold"
                              style={{ background: 'var(--an-pink)', color: '#3a2340', border: '2px solid var(--an-ink)' }}
                            >
                              {idx + 1}
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="text-[var(--an-ink)] text-xs font-semibold mb-1">
                                {step.title.replace(/^\d+\.\s*/, '')}
                              </div>
                              <div className="text-[var(--text-primary)] text-xs leading-relaxed">
                                {step.description}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div className="mt-8 text-center">
          <div className="text-[var(--text-secondary)] text-xs inline-flex items-center gap-1.5">
            <Icon name="lightbulb" size={14} /> 提示：所有创作内容保存在本地数据目录，关闭应用后不会丢失。
          </div>
        </div>
      </div>
    </div>
  );
}
