import { useEffect, useRef, useState } from 'react';
import { Icon } from '../common/Icon';

export interface AttributeRow {
  id: string;
  name: string;
  value: string;
}

interface AttributeTableProps {
  /** 当前属性（键值对） */
  attributes?: Record<string, string | number>;
  /** 变更回调 —— 返回新的 attributes（统一以 string 存储） */
  onChange: (next: Record<string, string>) => void;
}

/** 生成稳定的唯一 ID，不依赖属性名，避免输入时 key 变化导致 input 重建失焦 */
let _attrIdCounter = 0;
function stableId(): string {
  return `__attr_${Date.now()}_${++_attrIdCounter}`;
}

/**
 * 把 attributes 序列化为可比较字符串。
 * 仅在父组件传入的对象引用对应的字符串与本地最新一次发出的字符串不同时才同步。
 */
function serializeAttrsState(attributes: Record<string, string | number>): string {
  const attrPairs = Object.keys(attributes)
    .sort()
    .map((k) => `${k}=${String(attributes[k] ?? '')}`);
  return `A|${attrPairs.join(',')}`;
}

function toRows(attributes: Record<string, string | number>): AttributeRow[] {
  const rows: AttributeRow[] = [];
  for (const [name, rawValue] of Object.entries(attributes)) {
    rows.push({
      id: stableId(),
      name,
      value: String(rawValue),
    });
  }
  return rows;
}

function rowsToState(rows: AttributeRow[]): {
  attrs: Record<string, string>;
} {
  const attrs: Record<string, string> = {};
  rows.forEach((r) => {
    if (!r.name.trim()) return;
    attrs[r.name] = r.value;  // 统一存为 string（不再支持 number 类型）
  });
  return { attrs };
}

/**
 * 动态属性表格
 *
 *   | 属性名   | 值       | 操作 |
 *   | 好感度   | 50       | 删除 |
 *   | HP       | 100      | 删除 |
 *   | [+添加]  |          |      |
 *
 * - 支持随时添加/删除行
 * - 值统一存为 string（不再支持「类型」列的文本/数字切换）
 * - 历史数据中如果是 number 值，toRows 时通过 String() 转为文本显示
 * - 变更实时通过 onChange 回调通知父组件
 */
export function AttributeTable({ attributes, onChange }: AttributeTableProps) {
  const [rows, setRows] = useState<AttributeRow[]>(() => toRows(attributes ?? {}));

  /**
   * 记录本地最近一次通过 onChange 发出的 attributes 序列化值。
   * 父组件会把这个状态存进 store 再以新引用回传，我们用 lastEmittedRef 来识别
   * "这次是回流的自己"还是"外部真的改了"——前者不同步（避免 input 重建失焦），
   * 后者同步（例如切换到另一个角色 / 模板导入 / 程序化更新）。
   */
  const lastEmittedRef = useRef<string>('');
  // 记录上次主动 setRows 时对应的序列化值（用于"重置回原始"）
  const lastSyncedRef = useRef<string>('');

  // 外部传入变更时同步。判断标准：序列化后的状态与"上一次本地发出"和"上一次同步"都不同。
  useEffect(() => {
    const sig = serializeAttrsState(attributes ?? {});
    // 本次就是我们刚刚 emit 的回流 → 跳过
    if (sig === lastEmittedRef.current) return;
    // 跟上次同步的状态一致 → 也不需要重新 setRows
    if (sig === lastSyncedRef.current) return;
    lastSyncedRef.current = sig;
    setRows(toRows(attributes ?? {}));
  }, [attributes]);

  const updateRow = (id: string, patch: Partial<AttributeRow>) => {
    const next = rows.map((r) => (r.id === id ? { ...r, ...patch } : r));
    setRows(next);
    const { attrs } = rowsToState(next);
    // 同步更新 lastEmittedRef，避免父组件回流时 useEffect 误以为是外部修改
    lastEmittedRef.current = serializeAttrsState(attrs);
    onChange(attrs);
  };

  const deleteRow = (id: string) => {
    const next = rows.filter((r) => r.id !== id);
    setRows(next);
    const { attrs } = rowsToState(next);
    lastEmittedRef.current = serializeAttrsState(attrs);
    onChange(attrs);
  };

  const addRow = () => {
    const next = [...rows, { id: `__new_${Date.now()}`, name: '', value: '' }];
    setRows(next);
  };

  return (
    <div
      className="overflow-hidden"
      style={{ background: 'var(--an-card)', border: '1px solid var(--an-ink-faint)', borderRadius: 12 }}
    >
      {/* 表头（3 列：属性名 | 值 | 操作） */}
      <div
        className="grid grid-cols-[1.2fr_1fr_56px] gap-2 px-3 py-1.5 text-[10.5px] font-semibold tracking-wide"
        style={{ color: 'var(--an-ink-soft)', background: 'var(--an-paper)', borderBottom: '1px solid var(--an-ink-faint)' }}
      >
        <div>属性名</div>
        <div>值</div>
        <div className="text-center">操作</div>
      </div>

      {/* 行 */}
      <div>
        {rows.length === 0 && (
          <div className="px-3 py-4 text-[11px] italic text-center" style={{ color: 'var(--an-ink-soft)' }}>
            暂无属性，点下方「+ 添加属性」或「批量添加」
          </div>
        )}

        {rows.map((r, i) => (
          <div
            key={r.id}
            className="grid grid-cols-[1.2fr_1fr_56px] gap-2 px-3 py-[5px] items-center"
            style={{ borderTop: i === 0 ? 'none' : '1px solid var(--an-paper-2)' }}
          >
            <input
              value={r.name}
              onChange={(e) => updateRow(r.id, { name: e.target.value })}
              placeholder="属性名，如 好感度 / HP"
              className="an-input !py-[3px] !text-[11.5px]"
            />
            <input
              value={r.value}
              type="text"
              onChange={(e) => updateRow(r.id, { value: e.target.value })}
              placeholder="值"
              className="an-input !py-[3px] !text-[11.5px]"
            />
            <div className="text-center">
              <button aria-label="删除此属性"
                onClick={() => deleteRow(r.id)}
                className="text-[var(--danger)] opacity-70 hover:opacity-100"
                title="删除此属性"
              >
                <Icon name="trash" size={12} />
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* 底部添加按钮 */}
      <div
        className="px-3 py-1.5"
        style={{ background: 'var(--an-paper)', borderTop: '1px solid var(--an-ink-faint)' }}
      >
        <button onClick={addRow} className="an-chip">
          + 添加属性
        </button>
      </div>
    </div>
  );
}
