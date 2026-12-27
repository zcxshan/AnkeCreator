import { useEffect, useId, useState } from 'react';
import { Modal } from '../common/Modal';
import { Icon } from '../common/Icon';

/** 差分分类弹窗：输入/选择分类名，配合勾选差分完成归类 */
export function VariantCategoryDialog({
  open,
  categories,
  selectedCount,
  onConfirm,
  onClose,
}: {
  open: boolean;
  categories: string[];
  selectedCount: number;
  /** category 为空字符串表示移回未分类 */
  onConfirm: (category: string) => void;
  onClose: () => void;
}) {
  const listId = useId();
  const [draft, setDraft] = useState('');

  useEffect(() => {
    if (open) setDraft('');
  }, [open]);

  const submit = () => onConfirm(draft.trim());

  return (
    <Modal
      open={open}
      onClose={onClose}
      contentClassName="w-[min(440px,92vw)] max-h-[82vh] overflow-hidden flex flex-col"
    >
      <div
        className="px-4 py-3 flex items-center justify-between shrink-0"
        style={{ background: 'var(--an-pink-soft)', borderBottom: '2px solid var(--an-ink)' }}
      >
        <div
          className="font-bold inline-flex items-center gap-1.5 text-[var(--an-ink)]"
          style={{ fontFamily: 'var(--an-font-display)', fontSize: 15 }}
        >
          <Icon name="folder" size={15} /> 差分分类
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
          {selectedCount > 0
            ? `将把已勾选的 ${selectedCount} 个差分放入下面填写的分类。`
            : '输入分类名并点「确定」后，再在列表中勾选要放入该分类的差分。'}
        </div>

        <div>
          <label className="an-field-label" htmlFor="variant-category-name">
            分类名称
          </label>
          <input
            id="variant-category-name"
            list={listId}
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                submit();
              }
            }}
            placeholder="例如：表情、服装、姿势（留空 = 移回未分类）"
            className="an-input"
          />
          <datalist id={listId}>
            {categories.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </div>

        {categories.length > 0 && (
          <div>
            <div className="text-[11.5px] text-[var(--an-ink-soft)] mb-1.5">已有分类</div>
            <div className="flex flex-wrap gap-1.5">
              {categories.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setDraft(c)}
                  className={`an-chip ${draft === c ? 'is-active' : ''}`}
                >
                  {c}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setDraft('')}
                className={`an-chip ${draft === '' ? 'is-active' : ''}`}
                title="清空分类名，确定后移回未分类"
              >
                未分类
              </button>
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="an-btn an-btn--sm an-btn--ghost">
            取消
          </button>
          <button type="button" onClick={submit} className="an-btn an-btn--sm an-btn--pink">
            {draft.trim() ? '确定' : '移回未分类'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
