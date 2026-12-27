import { Icon } from '../common/Icon';

/** 分类分组标题（可点击折叠/展开） */
export function VariantGroupHeader({
  label,
  count,
  collapsed,
  onToggle,
}: {
  label: string;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={!collapsed}
      className="w-full flex items-center gap-1.5 px-2 py-1 text-left text-[11.5px] font-semibold rounded-[8px] transition-colors"
      style={{
        background: 'var(--an-paper-2, var(--bg-toolbar))',
        color: 'var(--an-ink, var(--text-primary))',
        border: '1.5px solid var(--an-ink-faint, var(--border-color))',
      }}
      title={collapsed ? `展开「${label}」分类` : `折叠「${label}」分类`}
    >
      <Icon name={collapsed ? 'chevronRight' : 'chevronDown'} size={12} />
      <span className="truncate flex-1">{label}</span>
      <span className="font-normal opacity-70 shrink-0">{count} 个</span>
    </button>
  );
}
