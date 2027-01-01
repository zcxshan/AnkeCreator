import { ArrowLeft, ArrowLeftRight, ArrowRight } from 'lucide-react';
import { NGA_IMAGE_SIZES } from '../../../types';
import type { AnkeToolbarCommands } from '../../../editor/tiptap/toolbarCommands';
import { popoverInput, popoverPanel, ToolbarBtn } from './toolbarPrimitives';

export function ImageSizePopover(props: {
  value: string;
  onChange: (size: string) => void;
  ttCmd: AnkeToolbarCommands | null;
  onUseUrl: () => void;
}) {
  const { value, onChange, ttCmd, onUseUrl } = props;
  return (
    <div className="tb-popover" style={{ ...popoverPanel, top: 30, left: 0, minWidth: 220 }}>
      <div className="text-[12px] text-[var(--text-secondary)]">
        插入尺寸（等比例缩放，导出时拼到 URL 后缀）
      </div>
      <div className="flex flex-col gap-[4px]">
        {NGA_IMAGE_SIZES.map((s) => (
          <label
            key={s.value}
            className="flex items-center gap-[6px] text-[12px] text-[var(--text-primary)] cursor-pointer"
          >
            <input
              type="radio"
              name="image-size"
              checked={value === s.value}
              onChange={() => onChange(s.value)}
            />
            {s.label}
            {s.suffix && (
              <code className="text-[12px] text-[var(--text-secondary)]">
                {s.suffix}
              </code>
            )}
          </label>
        ))}
      </div>
      {/* 对齐方式 */}
      <div className="mt-[8px] pt-[8px] border-t border-t-[color:var(--border-color)]">
        <div className="text-[12px] text-[var(--text-secondary)] mb-[6px]">
          对齐方式（作用于选中图片）
        </div>
        <div className="flex gap-[4px]">
          <ToolbarBtn
            onClick={() => {
              if (ttCmd) {
                ttCmd.setImageAlign('left');
                return;
              }
            }}
            title="左对齐"
          >
            <ArrowLeft size={14} />
          </ToolbarBtn>
          <ToolbarBtn
            onClick={() => {
              if (ttCmd) {
                ttCmd.setImageAlign('center');
                return;
              }
            }}
            title="居中"
          >
            <ArrowLeftRight size={14} />
          </ToolbarBtn>
          <ToolbarBtn
            onClick={() => {
              if (ttCmd) {
                ttCmd.setImageAlign('right');
                return;
              }
            }}
            title="右对齐"
          >
            <ArrowRight size={14} />
          </ToolbarBtn>
        </div>
      </div>
      <div className="flex gap-[4px] justify-end mt-[8px]">
        <ToolbarBtn onClick={onUseUrl}>
          用 URL
        </ToolbarBtn>
      </div>
    </div>
  );
}

export function CollapsePopover(props: {
  title: string;
  onTitleChange: (value: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { title, onTitleChange, onConfirm, onCancel } = props;
  return (
    <div className="tb-popover" style={{ ...popoverPanel, top: 30, left: 0 }}>
      <div className="text-[12px] text-[var(--text-secondary)]">
        折叠标题（可空）
      </div>
      <input
        autoFocus
        value={title}
        onChange={(e) => onTitleChange(e.target.value)}
        placeholder="标题"
        style={popoverInput}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onConfirm();
        }}
      />
      <div className="flex gap-[4px] justify-end">
        <ToolbarBtn onClick={onConfirm}>插入</ToolbarBtn>
        <ToolbarBtn onClick={onCancel}>取消</ToolbarBtn>
      </div>
    </div>
  );
}

export function TablePopover(props: {
  rows: number;
  cols: number;
  onRowsChange: (rows: number) => void;
  onColsChange: (cols: number) => void;
  onConfirm: () => void;
  onCancel: () => void;
  isInTable: boolean;
  ttCmd: AnkeToolbarCommands | null;
}) {
  const { rows, cols, onRowsChange, onColsChange, onConfirm, onCancel, isInTable, ttCmd } = props;
  return (
    <div className="tb-popover" style={{ ...popoverPanel, top: 30, left: 0, minWidth: 220 }}>
      <div className="text-[12px] text-[var(--text-secondary)]">
        行 / 列（默认 3×3）
      </div>
      <div className="flex gap-[8px] items-center">
        <label className="text-[12px]">行</label>
        <input
          type="number"
          min={1}
          max={20}
          value={rows}
          onChange={(e) =>
            onRowsChange(
              Math.max(1, Math.min(20, parseInt(e.target.value, 10) || 1)),
            )
          }
          style={{ ...popoverInput, width: 60 }}
        />
        <label className="text-[12px]">列</label>
        <input
          type="number"
          min={1}
          max={20}
          value={cols}
          onChange={(e) =>
            onColsChange(
              Math.max(1, Math.min(20, parseInt(e.target.value, 10) || 1)),
            )
          }
          style={{ ...popoverInput, width: 60 }}
        />
      </div>
      <div className="flex gap-[4px] justify-end">
        <ToolbarBtn onClick={onConfirm}>插入</ToolbarBtn>
        <ToolbarBtn onClick={onCancel}>取消</ToolbarBtn>
      </div>
      {isInTable && (
        <div
          className="flex flex-col gap-[4px] pt-[6px] mt-[2px]"
          style={{ borderTop: '1px dashed var(--an-ink-faint)' }}
        >
          <div className="text-[12px] text-[var(--text-secondary)]">当前表格</div>
          <div className="flex gap-[4px] flex-wrap">
            <ToolbarBtn
              title="在光标所在行上方插入一行"
              onClick={() => {
                ttCmd?.addTableRow('above');
                onCancel();
              }}
            >
              上方加行
            </ToolbarBtn>
            <ToolbarBtn
              title="在光标所在行下方插入一行"
              onClick={() => {
                ttCmd?.addTableRow('below');
                onCancel();
              }}
            >
              下方加行
            </ToolbarBtn>
            <ToolbarBtn
              title="删除光标所在行"
              onClick={() => {
                ttCmd?.deleteTableRow();
                onCancel();
              }}
            >
              删除行
            </ToolbarBtn>
          </div>
          <div className="flex gap-[4px] flex-wrap">
            <ToolbarBtn
              title="在光标所在列左侧插入一列"
              onClick={() => {
                ttCmd?.addTableColumn('left');
                onCancel();
              }}
            >
              左侧加列
            </ToolbarBtn>
            <ToolbarBtn
              title="在光标所在列右侧插入一列"
              onClick={() => {
                ttCmd?.addTableColumn('right');
                onCancel();
              }}
            >
              右侧加列
            </ToolbarBtn>
            <ToolbarBtn
              title="删除光标所在列"
              onClick={() => {
                ttCmd?.deleteTableColumn();
                onCancel();
              }}
            >
              删除列
            </ToolbarBtn>
          </div>
        </div>
      )}
    </div>
  );
}

export function LinkPopover(props: {
  url: string;
  label: string;
  onUrlChange: (value: string) => void;
  onLabelChange: (value: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { url, label, onUrlChange, onLabelChange, onConfirm, onCancel } = props;
  return (
    <div className="tb-popover" style={{ ...popoverPanel, top: 30, left: 0 }}>
      <div className="text-[12px] text-[var(--text-secondary)]">链接地址</div>
      <input
        autoFocus
        value={url}
        onChange={(e) => onUrlChange(e.target.value)}
        placeholder="https://..."
        style={popoverInput}
      />
      <div className="text-[12px] text-[var(--text-secondary)]">显示文字（可空）</div>
      <input
        value={label}
        onChange={(e) => onLabelChange(e.target.value)}
        placeholder="显示文字（空则用 URL）"
        style={popoverInput}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onConfirm();
        }}
      />
      <div className="flex gap-[4px] justify-end">
        <ToolbarBtn onClick={onConfirm}>插入</ToolbarBtn>
        <ToolbarBtn onClick={onCancel}>取消</ToolbarBtn>
      </div>
    </div>
  );
}
