import { useState } from 'react';
import type { RichTextEditorCommands } from '../../editor/tiptap/TiptapEditorPane';
import { usePresetLayoutStore } from '../../store/presetLayoutStore';
import { bbcodeToHtml } from '../../utils/ngaBBCodeToHtml';
import { Icon } from '../common/Icon';

/**
 * 右栏「预制排版」面板：
 * - 用户可新增 / 编辑 / 删除自己的 BBCode 排版模板（持久化到本地）
 * - 点击某条模板右侧的「+」把模板转换为富文本并插入到编辑器光标处
 */
export function PresetLayoutPanel({
  richTextEditorCommandsRef,
  onShowToast,
}: {
  richTextEditorCommandsRef: React.MutableRefObject<RichTextEditorCommands | null>;
  onShowToast?: (msg: string) => void;
}) {
  const items = usePresetLayoutStore((s) => s.items);
  const add = usePresetLayoutStore((s) => s.add);
  const update = usePresetLayoutStore((s) => s.update);
  const remove = usePresetLayoutStore((s) => s.remove);

  const [collapsed, setCollapsed] = useState(false);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');

  const handleAdd = () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      onShowToast?.('请输入排版内容');
      return;
    }
    const item = add(trimmed);
    if (!item) return;
    setDraft('');
    setAdding(false);
    onShowToast?.('已添加预制排版');
  };

  const handleSaveEdit = (id: string) => {
    const trimmed = editDraft.trim();
    if (!trimmed) {
      onShowToast?.('排版内容不能为空');
      return;
    }
    update(id, trimmed);
    setEditingId(null);
    setEditDraft('');
  };

  const handleInsert = (content: string) => {
    const cmd = richTextEditorCommandsRef.current;
    if (!cmd) {
      onShowToast?.('没有可用的编辑器');
      return;
    }
    const html = bbcodeToHtml(content);
    if (!html) {
      onShowToast?.('排版内容为空');
      return;
    }
    cmd.insertHtml(html);
    onShowToast?.('已插入预制排版');
  };

  return (
    <div className="border-[color:var(--border-color)] pt-3 border-t">
      <button
        type="button"
        onClick={() => setCollapsed((v) => !v)}
        aria-expanded={!collapsed}
        title={collapsed ? '展开预制排版' : '折叠预制排版'}
        className="text-[var(--text-primary)] text-[12px] font-semibold mb-2 w-full flex items-center justify-between"
      >
        <span className="inline-flex items-center gap-1">
          <Icon name="layoutGrid" size={14} />
          预制排版
        </span>
        <Icon name={collapsed ? 'chevronRight' : 'chevronDown'} size={13} />
      </button>

      {!collapsed && (
        <div className="space-y-2">
          {items.length === 0 && !adding && (
            <div className="text-[var(--text-secondary)] text-[12px] leading-relaxed px-1">
              还没有预制排版。点击下方「新增排版」，例如填写
              <code className="mx-1 px-1 rounded bg-[var(--bg-hover)]">[b]名称[/b]：[i]台词[/i]</code>
              ，之后点「+」即可插入光标处。
            </div>
          )}

          {items.map((item) => {
            const isEditing = editingId === item.id;
            return (
              <div
                key={item.id}
                className="border-[color:var(--border-color)] bg-[var(--bg-base)] rounded-lg border p-2"
              >
                {isEditing ? (
                  <div className="space-y-1.5">
                    <textarea
                      value={editDraft}
                      onChange={(e) => setEditDraft(e.target.value)}
                      rows={2}
                      className="w-full px-2 py-1.5 text-xs rounded-md border border-[color:var(--border-color)] bg-[var(--bg-input)] text-[var(--text-primary)] outline-none resize-y"
                      placeholder="[b]名称[/b]：[i]台词[/i]"
                    />
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => { setEditingId(null); setEditDraft(''); }}
                        className="anke-btn text-[12px] px-2 h-7 inline-flex items-center"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSaveEdit(item.id)}
                        className="text-[12px] px-2.5 h-7 inline-flex items-center rounded-md font-medium border"
                        style={{ background: 'var(--accent)', color: 'var(--text-on-accent)', borderColor: 'var(--accent)' }}
                      >
                        保存
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start gap-2">
                    <div
                      className="flex-1 min-w-0 text-[12px] text-[var(--text-primary)] leading-relaxed break-all font-mono"
                      title={item.content}
                    >
                      {item.content}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleInsert(item.content)}
                        title="插入到光标处"
                        aria-label="插入预制排版"
                        className="w-7 h-7 inline-flex items-center justify-center rounded-md border"
                        style={{ background: 'var(--accent)', color: 'var(--text-on-accent)', borderColor: 'var(--accent)' }}
                      >
                        <Icon name="plus" size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() => { setEditingId(item.id); setEditDraft(item.content); }}
                        title="编辑排版"
                        aria-label="编辑排版"
                        className="w-7 h-7 inline-flex items-center justify-center rounded-md border border-[color:var(--border-color)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      >
                        <Icon name="pen" size={12} />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          remove(item.id);
                          onShowToast?.('已删除预制排版');
                        }}
                        title="删除排版"
                        aria-label="删除排版"
                        className="w-7 h-7 inline-flex items-center justify-center rounded-md border border-[color:var(--border-color)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        onMouseEnter={(e) => { e.currentTarget.style.color = 'var(--danger)'; }}
                        onMouseLeave={(e) => { e.currentTarget.style.color = 'var(--text-secondary)'; }}
                      >
                        <Icon name="trash" size={12} />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}

          {adding ? (
            <div className="space-y-1.5">
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                rows={2}
                autoFocus
                className="w-full px-2 py-1.5 text-xs rounded-md border border-[color:var(--border-color)] bg-[var(--bg-input)] text-[var(--text-primary)] outline-none resize-y"
                placeholder="[b]名称[/b]：[i]台词[/i]"
              />
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[11px] text-[var(--text-secondary)]">
                  支持 [b] [i] [u] [color=red] 等 BBCode
                </span>
                <div className="flex gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => { setAdding(false); setDraft(''); }}
                    className="anke-btn text-[12px] px-2 h-7 inline-flex items-center"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={handleAdd}
                    className="text-[12px] px-2.5 h-7 inline-flex items-center rounded-md font-medium border"
                    style={{ background: 'var(--accent)', color: 'var(--text-on-accent)', borderColor: 'var(--accent)' }}
                  >
                    添加
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setAdding(true)}
              className="anke-btn w-full text-[12px] h-8 inline-flex items-center justify-center gap-1 rounded-md"
            >
              <Icon name="plus" size={13} />
              新增排版
            </button>
          )}
        </div>
      )}
    </div>
  );
}
