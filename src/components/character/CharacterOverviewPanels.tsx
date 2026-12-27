// ============================================================
// 人物总览面板（内嵌，非弹窗）
// - CharacterAttributesPanel：单个角色的属性面板（多边形雷达图 + 属性列表）
//   · 属性只属于角色自己：面板内先选角色，再只看该角色的属性
// - RelationGraphPanel：当前作品的人物关系全局图谱（作品级，不分角色）
// 数据来自 metaStore，只读展示，不改数据。
// ============================================================

import { useEffect, useMemo, useState } from 'react';
import { useMetaStore } from '../../store/metaStore';
import { useStoryStore } from '../../store/storyStore';
import { Icon } from '../common/Icon';
import { toDisplaySrc } from '../../utils/imageStorage';

// ------------------------------------------------------------
// 数值解析：把属性文本转成 0~100 的维度值
// - "80" / "80/100" / "力量80" → 取第一个数字
// - "S/A/B/C/D/E" 字母分级 → 映射为分数
// - 其它（纯文字描述）→ 不参与雷达图，只在下方列表里展示
// ------------------------------------------------------------
const GRADE_MAP: Record<string, number> = {
  SS: 100,
  'S+': 98,
  S: 95,
  'A+': 90,
  A: 85,
  'B+': 78,
  B: 70,
  'C+': 62,
  C: 55,
  'D+': 45,
  D: 38,
  E: 25,
  F: 12,
};

export function attributeToScore(raw: unknown): number | null {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const num = text.match(/-?\d+(?:\.\d+)?/);
  if (num) {
    const n = parseFloat(num[0]);
    if (Number.isFinite(n)) return Math.max(0, n);
  }
  const grade = GRADE_MAP[text.toUpperCase()];
  return grade === undefined ? null : grade;
}

// ============================================================
// 属性面板（单选角色 + 多边形雷达图）
// ============================================================

interface Dimension {
  key: string;
  value: number;
  raw: string;
}

export function CharacterAttributesPanel() {
  const characters = useMetaStore((s) => s.characters);
  const activeStoryId = useStoryStore((s) => s.activeStoryId);
  const editingCharacterId = useMetaStore((s) => s.editingCharacterId);

  const list = useMemo(
    () =>
      activeStoryId
        ? characters
            .filter((c) => c.story_id === activeStoryId)
            .slice()
            .sort((a, b) => (a.order_index || 0) - (b.order_index || 0))
        : [],
    [characters, activeStoryId],
  );

  const [selectedId, setSelectedId] = useState<string>('');

  // 选中角色：优先跟随编辑中的角色，其次第一个
  useEffect(() => {
    if (selectedId && list.some((c) => c.id === selectedId)) return;
    const next =
      (editingCharacterId && list.some((c) => c.id === editingCharacterId)
        ? editingCharacterId
        : list[0]?.id) || '';
    setSelectedId(next);
  }, [list, editingCharacterId, selectedId]);

  const current = list.find((c) => c.id === selectedId) || null;

  const entries = useMemo(
    () => Object.entries(current?.attributes || {}),
    [current],
  );

  const dims: Dimension[] = useMemo(() => {
    const parsed = entries
      .map(([key, raw]) => ({ key, raw: String(raw ?? ''), value: attributeToScore(raw) }))
      .filter((d) => d.value !== null) as Dimension[];
    // 雷达图最多 8 维：取数值维度前 8 个，避免轴太多看不清
    return parsed.slice(0, 8);
  }, [entries]);

  const plainEntries = useMemo(
    () => entries.filter(([k]) => !dims.some((d) => d.key === k)),
    [entries, dims],
  );

  return (
    <div className="flex flex-col h-full min-h-0 bg-[var(--bg-card)]">
      {/* 角色选择：横向胶囊（属性只属于角色自己） */}
      <div className="shrink-0 px-2 pt-2 pb-1">
        <div className="flex items-center gap-1 px-1 pb-1.5">
          <Icon name="user" size={12} />
          <span className="text-[11px] font-semibold text-[var(--an-ink)]">选择角色</span>
          <span className="ml-auto text-[10px] text-[var(--text-muted)]">
            {list.length} 人
          </span>
        </div>
        <div className="flex gap-1.5 overflow-x-auto pb-1 scrollbar-hide">
          {list.length === 0 && (
            <div className="text-[11px] text-[var(--text-muted)] px-1 py-2">
              还没有人物，先在「按人物」里新建角色
            </div>
          )}
          {list.map((c) => {
            const active = c.id === selectedId;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelectedId(c.id)}
                className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] transition-colors"
                style={{
                  background: active ? 'var(--an-pink)' : 'var(--an-paper)',
                  border: `1.5px solid ${active ? 'var(--an-ink)' : 'var(--an-ink-faint)'}`,
                  color: active ? 'var(--text-on-accent)' : 'var(--text-primary)',
                  fontWeight: active ? 700 : 500,
                }}
                title={c.name || '（未命名）'}
              >
                <span className="truncate max-w-[92px]">{c.name || '（未命名）'}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 雷达图 + 属性列表 */}
      <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-2">
        {!current ? (
          <EmptyHint text="选择角色后查看其属性维度" />
        ) : entries.length === 0 ? (
          <EmptyHint text="该角色还没有属性，先在角色编辑里添加" />
        ) : (
          <>
            <div
              className="mt-1 rounded-[var(--an-radius-sm)] px-1 pt-1 pb-2"
              style={{ background: 'var(--an-paper)', border: '1px solid var(--an-ink-faint)' }}
            >
              <AttributeRadar dims={dims} characterName={current.name} />
            </div>

            {/* 数值属性：带进度条（与雷达图同一相对刻度） */}
            {dims.length > 0 && (
              <div className="mt-2 space-y-1">
                {dims.map((d) => {
                  const barMax = Math.max(...dims.map((x) => x.value), 1);
                  const pct = Math.max(6, Math.round((d.value / barMax) * 100));
                  return (
                    <div key={d.key} className="px-1">
                      <div className="flex items-center justify-between text-[11px] mb-[2px]">
                        <span className="text-[var(--text-secondary)] truncate">{d.key}</span>
                        <span className="text-[var(--an-ink)] font-semibold shrink-0 ml-1">
                          {d.raw}
                        </span>
                      </div>
                      <div
                        className="h-[6px] rounded-full overflow-hidden"
                        style={{ background: 'var(--an-paper-2)', border: '1px solid var(--an-ink-faint)' }}
                      >
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${pct}%`, background: 'var(--an-pink)' }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* 非数值属性：文字标签 */}
            {plainEntries.length > 0 && (
              <div className="mt-2.5">
                <div className="text-[10px] text-[var(--text-muted)] px-1 mb-1">其他属性</div>
                <div className="flex flex-wrap gap-1">
                  {plainEntries.map(([k, v]) => (
                    <span
                      key={k}
                      className="inline-flex items-center gap-1 px-2 py-[3px] rounded-full text-[10.5px]"
                      style={{
                        background: 'var(--an-paper-2)',
                        border: '1px solid var(--an-ink-faint)',
                        color: 'var(--text-secondary)',
                      }}
                      title={`${k}：${String(v)}`}
                    >
                      <span className="text-[var(--text-muted)]">{k}</span>
                      <span className="text-[var(--text-primary)] max-w-[110px] truncate">
                        {String(v)}
                      </span>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function EmptyHint({ text }: { text: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-10 gap-2 text-center">
      <Icon name="user" size={22} />
      <span className="text-[11px] text-[var(--text-muted)] max-w-[180px]">{text}</span>
    </div>
  );
}

/** 多边形雷达图（纯 SVG，随容器宽度自适应） */
function AttributeRadar({ dims, characterName }: { dims: Dimension[]; characterName?: string }) {
  const size = 240;
  const center = size / 2;
  const radius = size / 2 - 34;

  if (dims.length < 3) {
    return (
      <div className="flex flex-col items-center justify-center py-6 gap-1">
        <div className="relative" aria-hidden>
          <svg viewBox={`0 0 ${size} ${size}`} className="w-[120px] h-[120px] opacity-40">
            <polygon
              points={hexagon(center, center, radius * 0.8)}
              fill="none"
              stroke="var(--an-ink-faint)"
              strokeWidth={1.5}
            />
            <polygon
              points={hexagon(center, center, radius * 0.45)}
              fill="none"
              stroke="var(--an-ink-faint)"
              strokeWidth={1.5}
            />
          </svg>
        </div>
        <span className="text-[11px] text-[var(--text-muted)] text-center max-w-[200px]">
          至少 3 条数值属性才能生成雷达图（当前 {dims.length} 条）
        </span>
      </div>
    );
  }

  const n = dims.length;
  // 相对归一化：以最大维度为满径，避免数值普遍偏小时多边形缩在圆心
  const maxV = Math.max(...dims.map((d) => d.value), 1);
  const ratioOf = (v: number) => Math.max(0.16, Math.min(1, v / maxV));
  const angleOf = (i: number) => (Math.PI * 2 * i) / n - Math.PI / 2;
  const pointAt = (i: number, ratio: number) => {
    const a = angleOf(i);
    return [center + radius * ratio * Math.cos(a), center + radius * ratio * Math.sin(a)] as const;
  };

  const dataPoints = dims
    .map((d, i) => {
      const [x, y] = pointAt(i, ratioOf(d.value));
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <svg
      viewBox={`-14 -12 ${size + 28} ${size + 30}`}
      className="w-full h-auto"
      role="img"
      aria-label={`${characterName || '角色'}的属性雷达图`}
    >
      {/* 网格环 */}
      {[0.25, 0.5, 0.75, 1].map((r) => (
        <polygon
          key={r}
          points={dims
            .map((_, i) => {
              const [x, y] = pointAt(i, r);
              return `${x.toFixed(1)},${y.toFixed(1)}`;
            })
            .join(' ')}
          fill="none"
          stroke="var(--an-ink-faint)"
          strokeWidth={r === 1 ? 1.4 : 1}
          strokeDasharray={r === 1 ? undefined : '3 3'}
        />
      ))}
      {/* 轴线 */}
      {dims.map((d, i) => {
        const [x, y] = pointAt(i, 1);
        return (
          <line
            key={`axis-${d.key}`}
            x1={center}
            y1={center}
            x2={x}
            y2={y}
            stroke="var(--an-ink-faint)"
            strokeWidth={1}
          />
        );
      })}
      {/* 数据多边形 */}
      <polygon
        points={dataPoints}
        fill="var(--an-pink)"
        fillOpacity={0.32}
        stroke="var(--an-pink)"
        strokeWidth={2}
        strokeLinejoin="round"
      />
      {dims.map((d, i) => {
        const [x, y] = pointAt(i, ratioOf(d.value));
        return <circle key={`dot-${d.key}`} cx={x} cy={y} r={2.6} fill="var(--an-pink)" />;
      })}
      {/* 维度标签：名称 + 数值，按方位对齐，外层留白避免被裁掉 */}
      {dims.map((d, i) => {
        const a = angleOf(i);
        const lx = center + (radius + 20) * Math.cos(a);
        const ly = center + (radius + 18) * Math.sin(a);
        const cosA = Math.cos(a);
        const anchor = Math.abs(cosA) < 0.3 ? 'middle' : cosA > 0 ? 'start' : 'end';
        return (
          <g key={`label-${d.key}`}>
            <text
              x={lx}
              y={ly}
              textAnchor={anchor}
              fontSize={10}
              fontWeight={600}
              fill="var(--an-ink)"
            >
              {d.key.length > 5 ? `${d.key.slice(0, 5)}…` : d.key}
            </text>
            <text
              x={lx}
              y={ly + 12}
              textAnchor={anchor}
              fontSize={9}
              fill="var(--an-pink)"
            >
              {d.raw.length > 6 ? `${d.raw.slice(0, 6)}…` : d.raw}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/** 正多边形顶点（用于占位小图） */
function hexagon(cx: number, cy: number, r: number): string {
  return Array.from({ length: 6 }, (_, i) => {
    const a = (Math.PI * 2 * i) / 6 - Math.PI / 2;
    return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`;
  }).join(' ');
}

// ============================================================
// 关系图谱面板（当前作品的人物关系全局）
// ============================================================

interface GraphNode {
  id: string;
  name: string;
  x: number;
  y: number;
}

export function RelationGraphPanel() {
  const characters = useMetaStore((s) => s.characters);
  const relations = useMetaStore((s) => s.relations);
  const activeStoryId = useStoryStore((s) => s.activeStoryId);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [avatarMap, setAvatarMap] = useState<Record<string, string>>({});

  const storyCharacters = useMemo(
    () =>
      activeStoryId
        ? characters.filter((c) => c.story_id === activeStoryId && c.name)
        : [],
    [characters, activeStoryId],
  );

  const storyCharIds = useMemo(
    () => new Set(storyCharacters.map((c) => c.id)),
    [storyCharacters],
  );

  // 头像统一转可渲染地址；失败退化为首字节点
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const map: Record<string, string> = {};
      for (const c of storyCharacters) {
        if (!c.avatar) continue;
        try {
          const src = await toDisplaySrc(c.avatar);
          if (src) map[c.id] = src;
        } catch {
          /* 单张头像失败忽略 */
        }
      }
      if (!cancelled) setAvatarMap(map);
    })();
    return () => {
      cancelled = true;
    };
  }, [storyCharacters]);

  const size = 320;
  const center = size / 2;
  const radius = size / 2 - 46;

  const nodes: GraphNode[] = useMemo(() => {
    const n = Math.max(storyCharacters.length, 1);
    return storyCharacters.map((c, i) => {
      const angle = (Math.PI * 2 * i) / n - Math.PI / 2;
      return {
        id: c.id,
        name: c.name,
        x: center + radius * Math.cos(angle),
        y: center + radius * Math.sin(angle),
      };
    });
  }, [storyCharacters, center, radius]);

  const nodeMap = useMemo(() => {
    const m = new Map<string, GraphNode>();
    nodes.forEach((n) => m.set(n.id, n));
    return m;
  }, [nodes]);

  const edges = useMemo(
    () =>
      relations
        .filter((r) => storyCharIds.has(r.source_id) && storyCharIds.has(r.target_id))
        .map((r) => {
          const a = nodeMap.get(r.source_id);
          const b = nodeMap.get(r.target_id);
          return a && b ? { ...r, a, b } : null;
        })
        .filter(Boolean) as {
          id: string;
          relation: string;
          note?: string;
          a: GraphNode;
          b: GraphNode;
        }[],
    [relations, nodeMap, storyCharIds],
  );

  if (storyCharacters.length === 0) {
    return <EmptyHint text="当前作品还没有人物，先在「按人物」里新建角色" />;
  }

  return (
    <div className="flex flex-col h-full min-h-0 bg-[var(--bg-card)]">
      <div className="shrink-0 flex items-center gap-1 px-2.5 py-1.5 text-[10.5px] text-[var(--text-muted)]">
        <Icon name="link" size={11} />
        <span>
          {nodes.length} 人 · {edges.length} 条关系
        </span>
        <span className="ml-auto">悬停高亮连线</span>
      </div>

      <div className="shrink-0 px-1">
        <svg viewBox={`0 0 ${size} ${size}`} className="w-full h-auto" role="img" aria-label="人物关系图谱">
          {edges.map((e) => {
            const active = !hoverId || hoverId === e.a.id || hoverId === e.b.id;
            const mx = (e.a.x + e.b.x) / 2;
            const my = (e.a.y + e.b.y) / 2;
            const labelWidth = Math.max(30, Math.min(84, e.relation.length * 11));
            return (
              <g key={e.id} opacity={active ? 1 : 0.16}>
                <line
                  x1={e.a.x}
                  y1={e.a.y}
                  x2={e.b.x}
                  y2={e.b.y}
                  stroke="var(--an-ink-faint)"
                  strokeWidth={1.6}
                />
                <rect
                  x={mx - labelWidth / 2}
                  y={my - 8}
                  width={labelWidth}
                  height={16}
                  rx={8}
                  fill="var(--an-card)"
                  stroke="var(--an-ink-faint)"
                />
                <text
                  x={mx}
                  y={my + 3.5}
                  textAnchor="middle"
                  fontSize={9}
                  fill="var(--text-secondary)"
                >
                  {e.relation.length > 5 ? `${e.relation.slice(0, 5)}…` : e.relation}
                </text>
              </g>
            );
          })}

          {nodes.map((n) => {
            const connected =
              !hoverId ||
              n.id === hoverId ||
              edges.some(
                (e) =>
                  (e.a.id === hoverId && e.b.id === n.id) ||
                  (e.b.id === hoverId && e.a.id === n.id),
              );
            const avatar = avatarMap[n.id];
            return (
              <g
                key={n.id}
                opacity={connected ? 1 : 0.22}
                onMouseEnter={() => setHoverId(n.id)}
                onMouseLeave={() => setHoverId(null)}
                style={{ cursor: 'default' }}
              >
                <circle
                  cx={n.x}
                  cy={n.y}
                  r={17}
                  fill="var(--an-card)"
                  stroke="var(--an-pink)"
                  strokeWidth={hoverId === n.id ? 2.6 : 1.8}
                />
                {avatar ? (
                  <>
                    <defs>
                      <clipPath id={`rg-clip-${n.id}`}>
                        <circle cx={n.x} cy={n.y} r={14.5} />
                      </clipPath>
                    </defs>
                    <image
                      href={avatar}
                      x={n.x - 14.5}
                      y={n.y - 14.5}
                      width={29}
                      height={29}
                      clipPath={`url(#rg-clip-${n.id})`}
                      preserveAspectRatio="xMidYMid slice"
                    />
                  </>
                ) : (
                  <text
                    x={n.x}
                    y={n.y + 4}
                    textAnchor="middle"
                    fontSize={12}
                    fontWeight={700}
                    fill="var(--an-ink)"
                  >
                    {n.name.slice(0, 1)}
                  </text>
                )}
                <text
                  x={n.x}
                  y={n.y + 29}
                  textAnchor="middle"
                  fontSize={9.5}
                  fill="var(--text-primary)"
                >
                  {n.name.length > 5 ? `${n.name.slice(0, 5)}…` : n.name}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-2.5 pb-2 pt-1 space-y-1">
        {edges.length === 0 ? (
          <div className="text-[10.5px] text-[var(--text-muted)] px-1 py-2">
            还没有关系，切到「关系列表」新建一条
          </div>
        ) : (
          edges.map((e) => (
            <button
              key={e.id}
              type="button"
              onMouseEnter={() => setHoverId(e.a.id)}
              onMouseLeave={() => setHoverId(null)}
              className="w-full text-left text-[10.5px] leading-[1.5] px-2 py-1 rounded-[var(--an-radius-sm)] transition-colors"
              style={{ background: 'var(--an-paper)', border: '1px solid var(--an-ink-faint)' }}
            >
              <span className="text-[var(--text-primary)]">{e.a.name}</span>
              <span className="text-[var(--an-pink)] mx-1 font-semibold">{e.relation}</span>
              <span className="text-[var(--text-primary)]">{e.b.name}</span>
              {e.note ? (
                <span className="text-[var(--text-muted)]">（{e.note}）</span>
              ) : null}
            </button>
          ))
        )}
      </div>
    </div>
  );
}
