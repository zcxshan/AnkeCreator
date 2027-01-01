import { useEffect, useMemo, useState } from 'react';
import { Modal } from '../common/Modal';
import { Icon } from '../common/Icon';
import { useMetaStore } from '../../store/metaStore';
import { useStoryStore } from '../../store/storyStore';
import { useToastStore } from '../../store/toastStore';

/**
 * 属性复刻弹窗：选择来源角色和多个目标角色，把来源角色的全部属性快速复制给目标角色。
 */
export function AttributeCopyDialog({
  open,
  sourceId,
  onClose,
}: {
  open: boolean;
  sourceId: string;
  onClose: () => void;
}) {
  const characters = useMetaStore((s) => s.characters);
  const updateCharacter = useMetaStore((s) => s.updateCharacter);
  const activeStoryId = useStoryStore((s) => s.activeStoryId);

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

  const [source, setSource] = useState(sourceId);
  const [targetIds, setTargetIds] = useState<string[]>([]);

  useEffect(() => {
    if (!open) return;
    setSource(sourceId || list[0]?.id || '');
    setTargetIds([]);
  }, [open, sourceId, list]);

  const sourceChar = list.find((c) => c.id === source) || null;
  const sourceAttrs = sourceChar?.attributes || {};
  const attrCount = Object.keys(sourceAttrs).length;

  const toggleTarget = (id: string) => {
    if (id === source) return;
    setTargetIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const selectAllOthers = () => {
    const others = list.filter((c) => c.id !== source).map((c) => c.id);
    setTargetIds((prev) => (prev.length === others.length ? [] : others));
  };

  const handleConfirm = () => {
    if (!sourceChar || attrCount === 0 || targetIds.length === 0) return;
    const copied = { ...sourceAttrs };
    targetIds.forEach((id) => {
      updateCharacter(id, { attributes: { ...copied } });
    });
    useToastStore
      .getState()
      .showToast(
        `已将「${sourceChar.name || '未命名'}」的 ${attrCount} 项属性复刻给 ${targetIds.length} 个角色`,
        'success',
      );
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      contentClassName="w-[min(460px,92vw)] max-h-[84vh] overflow-hidden flex flex-col"
    >
      <div
        className="px-4 py-3 flex items-center justify-between shrink-0"
        style={{ background: 'var(--an-pink-soft)', borderBottom: '2px solid var(--an-ink)' }}
      >
        <div
          className="font-bold inline-flex items-center gap-1.5 text-[var(--an-ink)]"
          style={{ fontFamily: 'var(--an-font-display)', fontSize: 15 }}
        >
          <Icon name="copy" size={15} /> 复刻人物属性
        </div>
        <button
          aria-label="关闭"
          onClick={onClose}
          className="w-8 h-8 flex items-center justify-center rounded-[10px] text-[var(--an-ink-soft)] hover:bg-[var(--an-card)] hover:text-[var(--an-ink)]"
        >
          <Icon name="x" size={16} />
        </button>
      </div>

      <div className="p-4 space-y-3 overflow-y-auto">
        <div className="text-[12px] text-[var(--an-ink-soft)] leading-relaxed">
          选择要复制的来源角色，再勾选需要同步属性的其他角色。确定后会用来源角色的全部属性覆盖目标角色当前属性。
        </div>

        <div>
          <label className="an-field-label">来源角色</label>
          <select
            value={source}
            onChange={(e) => {
              setSource(e.target.value);
              setTargetIds((prev) => prev.filter((id) => id !== e.target.value));
            }}
            className="an-input"
          >
            {list.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name || '（未命名）'}（{Object.keys(c.attributes || {}).length} 项属性）
              </option>
            ))}
          </select>
          {sourceChar && attrCount === 0 && (
            <div className="text-[11.5px] text-[var(--danger)] mt-1.5">
              来源角色还没有属性，请先为 TA 添加属性。
            </div>
          )}
        </div>

        <div>
          <div className="flex items-center justify-between mb-1.5">
            <span className="an-field-label !mb-0">复刻到（可多选）</span>
            <button
              type="button"
              onClick={selectAllOthers}
              disabled={list.length < 2}
              className="an-chip"
              title="选择/取消除来源角色外的全部角色"
            >
              {targetIds.length === Math.max(0, list.length - 1) && list.length > 1
                ? '取消全选'
                : '全选其他'}
            </button>
          </div>
          <div
            className="rounded-[10px] max-h-[220px] overflow-y-auto p-1.5 space-y-1"
            style={{ background: 'var(--an-paper)', border: '1.5px solid var(--an-ink-faint)' }}
          >
            {list.length < 2 ? (
              <div className="text-[11.5px] text-[var(--text-muted)] px-1 py-2">
                当前作品只有 1 个角色，至少需要两个角色才能复刻。
              </div>
            ) : (
              list.map((c) => {
                const isSource = c.id === source;
                const checked = targetIds.includes(c.id);
                return (
                  <label
                    key={c.id}
                    className="flex items-center gap-2 px-2 py-1.5 rounded-[8px] cursor-pointer"
                    style={{
                      background: checked ? 'var(--an-pink-soft)' : 'transparent',
                      opacity: isSource ? 0.5 : 1,
                      cursor: isSource ? 'not-allowed' : 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={isSource ? true : checked}
                      disabled={isSource}
                      onChange={() => toggleTarget(c.id)}
                    />
                    <span className="text-[12.5px] text-[var(--text-primary)] truncate flex-1">
                      {c.name || '（未命名）'}
                    </span>
                    <span className="text-[10.5px] text-[var(--text-muted)] shrink-0">
                      {isSource
                        ? '来源'
                        : `${Object.keys(c.attributes || {}).length} 项属性`}
                    </span>
                  </label>
                );
              })
            )}
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="an-btn an-btn--sm an-btn--ghost">
            取消
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={!sourceChar || attrCount === 0 || targetIds.length === 0}
            className="an-btn an-btn--sm an-btn--pink"
            style={{
              opacity: !sourceChar || attrCount === 0 || targetIds.length === 0 ? 0.5 : 1,
              cursor:
                !sourceChar || attrCount === 0 || targetIds.length === 0
                  ? 'not-allowed'
                  : 'pointer',
            }}
          >
            {targetIds.length > 0 ? `复刻给 ${targetIds.length} 个角色` : '复刻属性'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
