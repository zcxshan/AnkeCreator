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
import { useSettingStore } from '../../store/settingStore';
import { Icon } from '../common/Icon';
import { toDisplaySrc } from '../../utils/imageStorage';
import { AttributeCopyDialog } from './AttributeCopyDialog';
import {
  ATTRIBUTE_GRADES,
  normalizeAttributeSValue,
  resolveAttributeGrade,
  type AttributeGrade,
} from '../../utils/attributeGrades';

// ============================================================
// 属性面板（单选角色 + 固定大小多边形雷达图）
// 雷达图按 E-D-C-B-A-S 等级刻度显示；S 阈值由用户设置，数值可超过 S。
// ============================================================

interface Dimension {
  key: string;
  raw: string;
  ratio: number;
  grade: AttributeGrade;
  numeric: number | null;
}

const GRADE_COLOR: Record<AttributeGrade, string> = {
  E: 'var(--an-ink-soft)',
  D: '#6b8fb5',
  C: '#4c9a86',
  B: '#5b78c7',
  A: '#9b6bd1',
  S: '#e2557a',
};

const GRADE_HINT: Record<AttributeGrade, string> = {
  E: '低于 20% S',
  D: '20% S 以上',
  C: '40% S 以上',
  B: '60% S 以上',
  A: '80% S 以上',
  S: '达到或超过 S',
};

export function CharacterAttributesPanel() {
  const characters = useMetaStore((s) => s.characters);
  const activeStoryId = useStoryStore((s) => s.activeStoryId);
  const editingCharacterId = useMetaStore((s) => s.editingCharacterId);
  const attributeSValue = useSettingStore((s) => s.attributeSValue);
  const setAttributeSValue = useSettingStore((s) => s.setAttributeSValue);
  const [sDraft, setSDraft] = useState(String(attributeSValue));
  const [copyOpen, setCopyOpen] = useState(false);

  useEffect(() => {
    setSDraft(String(attributeSValue));
  }, [attributeSValue]);

  const commitSValue = () => {
    const n = parseFloat(sDraft);
    if (Number.isFinite(n) && n > 0) {
      const next = normalizeAttributeSValue(n);
      setAttributeSValue(next);
      setSDraft(String(next));
    } else {
      setSDraft(String(attributeSValue));
    }
  };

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
      .map(([key, raw]) => {
        const res = resolveAttributeGrade(raw, attributeSValue);
        return res
          ? { key, raw: res.raw, ratio: res.ratio, grade: res.grade, numeric: res.numeric }
          : null;
      })
      .filter((d): d is Dimension => d !== null);
    // 雷达图最多 8 维：取数值维度前 8 个，避免轴太多看不清
    return parsed.slice(0, 8);
  }, [entries, attributeSValue]);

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
          <span className="text-[10px] text-[var(--text-muted)]">{list.length} 人</span>
          <button
            type="button"
            onClick={() => setCopyOpen(true)}
            disabled={!current || list.length < 2}
            className="an-chip ml-auto"
            style={{
              opacity: !current || list.length < 2 ? 0.45 : 1,
              cursor: !current || list.length < 2 ? 'not-allowed' : 'pointer',
            }}
            title="把指定角色的属性快速复刻给其他角色"
          >
            <Icon name="copy" size={11} /> 复刻属性
          </button>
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
            {/* S 级阈值：用户自定义，所有角色共用；属性值允许超过 S */}
            <div className="mt-1 flex items-center gap-2 px-1 flex-wrap">
              <label
                className="text-[11px] text-[var(--text-secondary)] inline-flex items-center gap-1"
                htmlFor="attribute-s-value"
              >
                S 级阈值
              </label>
              <input
                id="attribute-s-value"
                type="number"
                min={1}
                step="any"
                value={sDraft}
                onChange={(e) => setSDraft(e.target.value)}
                onBlur={commitSValue}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                }}
                className="an-input !py-0.5 !px-2 !text-[11px] w-[76px]"
                title="S 级对应的属性数值；超过该值仍显示为 S，雷达图固定按 S 封顶"
              />
              <span className="text-[10px] text-[var(--text-muted)]">
                数值可超过 S，雷达图按 S 封顶
              </span>
            </div>

            <div
              className="mt-1 rounded-[var(--an-radius-sm)] px-1 pt-1 pb-2"
              style={{ background: 'var(--an-paper)', border: '1px solid var(--an-ink-faint)' }}
            >
              <AttributeRadar
                dims={dims}
                characterName={current.name}
                sValue={attributeSValue}
              />
            </div>

            {/* 数值属性：带进度条（与雷达图同一 S 刻度） */}
            {dims.length > 0 && (
              <div className="mt-2 space-y-1">
                {dims.map((d) => {
                  const pct = Math.max(4, Math.min(100, Math.round(d.ratio * 100)));
                  return (
                    <div key={d.key} className="px-1">
                      <div className="flex items-center justify-between text-[11px] mb-[2px]">
                        <span className="text-[var(--text-secondary)] truncate">{d.key}</span>
                        <span className="inline-flex items-center gap-1 shrink-0 ml-1">
                          <span className="text-[var(--an-ink)] font-semibold">{d.raw}</span>
                          <span
                            className="px-1 rounded-[4px] text-[10px] font-bold leading-[15px]"
                            style={{
                              color: GRADE_COLOR[d.grade],
                              border: `1px solid ${GRADE_COLOR[d.grade]}`,
                              background: 'var(--an-card)',
                            }}
                            title={`${d.grade} 级（${GRADE_HINT[d.grade]}）`}
                          >
                            {d.grade}
                          </span>
                        </span>
                      </div>
                      <div
                        className="h-[6px] rounded-full overflow-hidden"
                        style={{ background: 'var(--an-paper-2)', border: '1px solid var(--an-ink-faint)' }}
                      >
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${pct}%`, background: GRADE_COLOR[d.grade] }}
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

      <AttributeCopyDialog
        open={copyOpen}
        sourceId={current?.id || selectedId}
        onClose={() => setCopyOpen(false)}
      />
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
function AttributeRadar({
  dims,
  characterName,
  sValue,
}: {
  dims: Dimension[];
  characterName?: string;
  sValue: number;
}) {
  const size = 240;
  const center = size / 2;
  const radius = 80;
  const RING_RATIOS = [0.2, 0.4, 0.6, 0.8, 1];
  const RING_LABELS: AttributeGrade[] = ['D', 'C', 'B', 'A', 'S'];

  const gradeLegend = (
    <div className="flex items-center justify-center gap-1 flex-wrap px-1 mt-0.5">
      {ATTRIBUTE_GRADES.map((g) => (
        <span
          key={g}
          title={`${g}：${GRADE_HINT[g]}`}
          className="px-1 rounded-[4px] text-[10px] font-bold leading-[15px]"
          style={{
            color: GRADE_COLOR[g],
            border: `1px solid ${GRADE_COLOR[g]}`,
            background: 'var(--an-card)',
          }}
        >
          {g}
        </span>
      ))}
      <span className="text-[9.5px] text-[var(--text-muted)] ml-1">S = {sValue}</span>
    </div>
  );

  if (dims.length < 3) {
    return (
      <div className="flex flex-col items-center justify-center py-5 gap-1">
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
        {gradeLegend}
      </div>
    );
  }

  const n = dims.length;
  const angleOf = (i: number) => (Math.PI * 2 * i) / n - Math.PI / 2;
  const pointAt = (i: number, ratio: number) => {
    const a = angleOf(i);
    return [center + radius * ratio * Math.cos(a), center + radius * ratio * Math.sin(a)] as const;
  };

  const dataPoints = dims
    .map((d, i) => {
      const [x, y] = pointAt(i, d.ratio);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <div className="flex flex-col items-center">
      {/* 固定 260×260 显示尺寸；S 阈值刻度固定，数值超过 S 时多边形封顶在外环 */}
      <svg
        width={260}
        height={260}
        viewBox="-30 -30 300 300"
        className="block shrink-0 w-[260px] h-[260px]"
        role="img"
        aria-label={`${characterName || '角色'}的属性雷达图`}
      >
        {/* 等级网格环：20% D / 40% C / 60% B / 80% A / 100% S */}
        {RING_RATIOS.map((r) => (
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
            strokeWidth={r === 1 ? 1.5 : 1}
            strokeDasharray={r === 1 ? undefined : '3 3'}
          />
        ))}
        {/* 等级刻度字母（沿正上方轴标注） */}
        {RING_RATIOS.map((r, idx) => (
          <text
            key={`ring-label-${r}`}
            x={center - 5}
            y={center - radius * r + 10}
            textAnchor="end"
            fontSize={8.5}
            fontWeight={700}
            fill={GRADE_COLOR[RING_LABELS[idx]]}
            stroke="var(--an-paper)"
            strokeWidth={2.5}
            paintOrder="stroke"
          >
            {RING_LABELS[idx]}
          </text>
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
          const [x, y] = pointAt(i, d.ratio);
          return (
            <circle
              key={`dot-${d.key}`}
              cx={x}
              cy={y}
              r={2.6}
              fill={GRADE_COLOR[d.grade]}
              stroke="var(--an-card)"
              strokeWidth={1}
            />
          );
        })}
        {/* 维度标签：名称 + 原始数值与等级，按方位对齐 */}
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
                fontWeight={700}
                fill={GRADE_COLOR[d.grade]}
              >
                {d.grade}·{d.raw.length > 5 ? `${d.raw.slice(0, 5)}…` : d.raw}
              </text>
            </g>
          );
        })}
      </svg>
      {gradeLegend}
    </div>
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
