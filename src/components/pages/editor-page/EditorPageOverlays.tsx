import type { MutableRefObject, RefObject } from 'react';
import { Minimize2, Maximize2 } from 'lucide-react';
import type { Section, DiceBlockPayloadV2 } from '../../../types';
import type { StoryNgaLink } from '../../../types/nga';
import type { IncomingSection } from '../../../utils/ngaAppendSections';
import type { RichTextEditorCommands } from '../../../editor/tiptap/TiptapEditorPane';
import { Icon } from '../../common/Icon';
import { Modal } from '../../common/Modal';
import { CharacterPanel } from '../../character/CharacterEditor';
import { OutlineTree } from '../../outline/OutlineTree';
import { OutlineEditor } from '../../outline/OutlineEditor';
import { NgaLinkDialog } from '../../editor/NgaLinkDialog';
import { NgaSendDialog } from '../../editor/NgaSendDialog';
import { NgaUpdateDialog, type NgaUpdateMeta } from '../../editor/NgaUpdateDialog';
import { NgaScheduleDialog } from '../../editor/NgaScheduleDialog';
import { DiceConfigDialog } from '../../dice/DiceConfigDialog';
import { SyncDialog } from '../../common/SyncDialog';
import { VisualEditorPane } from '../../editor/VisualEditorPane';
import { BBCodeEditor } from '../../editor/BBCodeEditor';

type PanelKey = 'outline' | 'character';

export function EditorPageDialogs(props: {
  ngaLinkOpen: boolean;
  onCloseNgaLink: () => void;
  activeStoryId: string | null;
  ngaLink: StoryNgaLink | null;
  onChangeNgaLink: (link: StoryNgaLink | null) => void;

  panelModal: PanelKey | null;
  onClosePanelModal: () => void;
  commandsRef: MutableRefObject<RichTextEditorCommands | null>;
  onJumpToChapter: (chapterId: string) => void;
  onOpenStructureSync: (direction: 'directory' | 'outline') => void;

  isElectron: boolean;
  ngaSendOpen: boolean;
  onCloseNgaSend: () => void;
  volumes: any[];
  chapters: any[];
  sections: Section[];
  ngaSendSectionId: string | null;
  activeSectionId: string | null;
  ngaSending: boolean;
  onSendOpenLink: () => void;
  resolveBbcode: (sectionId: string) => Promise<string>;
  performSend: (sectionId: string, bbcode: string) => Promise<boolean>;

  ngaUpdateOpen: boolean;
  onCloseNgaUpdate: () => void;
  ngaCookies: string | null | undefined;
  onAppendCollectedSections: (incoming: IncomingSection[], meta: NgaUpdateMeta) => Promise<boolean>;

  ngaScheduleOpen: boolean;
  onCloseNgaSchedule: () => void;
  storyTitle: string;
  onScheduleOpenLink: () => void;

  toast: string | null;

  syncOpen: boolean;
  onSyncClose: () => void;
  syncSource: any;
  syncVolumeDiffs: any;
  syncChapterDiffs: any;
  onSyncConfirm: (...args: any[]) => any;
}) {
  const {
    ngaLinkOpen,
    onCloseNgaLink,
    activeStoryId,
    ngaLink,
    onChangeNgaLink,
    panelModal,
    onClosePanelModal,
    commandsRef,
    onJumpToChapter,
    onOpenStructureSync,
    ngaSendOpen,
    onCloseNgaSend,
    volumes,
    chapters,
    sections,
    ngaSendSectionId,
    activeSectionId,
    ngaSending,
    isElectron,
    onSendOpenLink,
    resolveBbcode,
    performSend,
    ngaUpdateOpen,
    onCloseNgaUpdate,
    ngaCookies,
    onAppendCollectedSections,
    ngaScheduleOpen,
    onCloseNgaSchedule,
    storyTitle,
    onScheduleOpenLink,
    toast,
    syncOpen,
    onSyncClose,
    syncSource,
    syncVolumeDiffs,
    syncChapterDiffs,
    onSyncConfirm,
  } = props;

  return (
    <>
      {/* 关联 NGA 帖子弹窗 */}
      <NgaLinkDialog
        open={ngaLinkOpen}
        onClose={onCloseNgaLink}
        storyId={activeStoryId}
        link={ngaLink}
        onChange={onChangeNgaLink}
      />

      {/* 大纲 / 人物角色 弹窗 */}
      <Modal
        open={panelModal !== null}
        onClose={onClosePanelModal}
        contentClassName="flex flex-col overflow-hidden w-[min(1120px,94vw)] h-[min(86vh,880px)] max-md:w-screen max-md:h-screen max-md:max-h-none max-md:rounded-none"
      >
        <header
          className="flex items-center justify-between px-3 md:px-4 py-2 md:py-2.5 shrink-0"
          style={{ background: 'var(--an-paper-2)', borderBottom: '3px solid var(--an-ink)' }}
        >
          <div className="text-[var(--an-ink)] flex items-center gap-1.5" style={{ fontFamily: 'var(--an-font-display)', fontSize: 16 }}>
            <Icon name={panelModal === 'outline' ? 'pen' : 'users'} size={16} />
            {panelModal === 'outline' ? '大纲' : '人物角色'}
          </div>
          <button
            aria-label="关闭面板"
            onClick={onClosePanelModal}
            className="w-8 h-8 flex items-center justify-center rounded-[10px] text-[var(--an-ink-soft)] hover:bg-[var(--an-pink-soft)] hover:text-[var(--an-ink)] transition-colors"
            title="关闭"
          >
            ✕
          </button>
        </header>
        <div className="flex-1 overflow-hidden min-h-0 flex flex-col md:flex-row">
          {panelModal === 'character' && (
            <CharacterPanel richTextEditorCommandsRef={commandsRef} />
          )}
          {panelModal === 'outline' && (
            <>
              <OutlineTree
                onJumpToChapter={(chapterId) => {
                  onJumpToChapter(chapterId);
                  onClosePanelModal();
                }}
              />
              <main className="bg-[var(--an-paper)] min-h-[0px] flex-1 flex flex-col overflow-hidden md:border-l-2 md:border-l-[color:var(--an-ink)]">
                <div
                  className="shrink-0 flex flex-wrap items-center justify-end gap-1.5 md:gap-2 px-2.5 md:px-4 py-2"
                  style={{ background: 'var(--an-paper-2)', borderBottom: '2px solid var(--an-ink)', borderTop: '2px solid var(--an-ink)' }}
                >
                  <button
                    onClick={() => onOpenStructureSync('outline')}
                    className="an-btn an-btn--sm an-btn--mint text-[11px] md:text-xs"
                  >
                    <span className="inline-flex items-center gap-1">
                      <Icon name="copy" size={13} />
                      大纲 → 目录
                    </span>
                  </button>
                  <button
                    onClick={() => onOpenStructureSync('directory')}
                    className="an-btn an-btn--sm an-btn--ghost text-[11px] md:text-xs"
                  >
                    <span className="inline-flex items-center gap-1">
                      <Icon name="copy" size={13} />
                      目录 → 大纲
                    </span>
                  </button>
                </div>
                <OutlineEditor />
              </main>
            </>
          )}
        </div>
      </Modal>

      {/* 发送至 NGA：选节 → BBCode 预览 → 二次确认 */}
      <NgaSendDialog
        open={ngaSendOpen}
        onClose={onCloseNgaSend}
        volumes={volumes}
        chapters={chapters}
        sections={sections}
        defaultSectionId={ngaSendSectionId ?? activeSectionId}
        ngaLink={ngaLink}
        sending={ngaSending}
        isElectron={isElectron}
        onOpenLink={onSendOpenLink}
        resolveBbcode={resolveBbcode}
        onSend={performSend}
      />

      {/* 从 NGA 更新：检测楼层 → 选范围/切分 → 追加到作品末尾 */}
      <NgaUpdateDialog
        open={ngaUpdateOpen}
        onClose={onCloseNgaUpdate}
        threadUrl={ngaLink?.thread?.url ?? null}
        cookies={ngaCookies ?? ''}
        onAppend={onAppendCollectedSections}
      />

      {/* 按时发布更新：选节 + 发布时间 → 到点自动发送至 NGA */}
      <NgaScheduleDialog
        open={ngaScheduleOpen}
        onClose={onCloseNgaSchedule}
        storyId={activeStoryId}
        storyTitle={storyTitle}
        volumes={volumes}
        chapters={chapters}
        sections={sections}
        ngaLink={ngaLink}
        defaultSectionId={activeSectionId}
        hasCookie={!!ngaCookies}
        isElectron={isElectron}
        onOpenLink={onScheduleOpenLink}
      />

      {/* Toast 提示 */}
      {toast && (
        <div
          className="bg-[var(--text-primary)] text-[var(--bg-card)] absolute left-1/2 top-6 z-50 -translate-x-1/2 px-4 py-2 rounded-lg shadow-lg text-xs font-medium"
        >
          {toast}
        </div>
      )}

      {/* 骰子配置弹窗 */}
      <DiceConfigDialog
        onSaveNew={(payload) => {
          commandsRef.current?.insertDice(payload as DiceBlockPayloadV2);
        }}
        onSaveEdit={(blockId, payload) => {
          commandsRef.current?.updateDiceBlock(blockId, payload);
        }}
      />

      {/* 同步对话框（支持大纲→目录 和 目录→大纲 两个方向） */}
      <SyncDialog
        open={syncOpen}
        onClose={onSyncClose}
        source={syncSource}
        volumeDiffs={syncVolumeDiffs}
        chapterDiffs={syncChapterDiffs}
        onConfirm={onSyncConfirm}
      />
    </>
  );
}

export function FocusModeOverlay(props: {
  isMobile: boolean;
  keyboardOpen: boolean;
  focusModeViewportHeight: number;
  focusElapsedSec: number;
  isFocusFullscreen: boolean;
  toggleFocusFullscreen: () => void | Promise<void>;
  onExit: () => void;
  volumeTitle: string;
  chapterTitle: string;
  sectionTitle: string;
  formatDuration: (sec: number) => string;

  editorMode: 'visual' | 'bbcode';
  commandsRef: MutableRefObject<RichTextEditorCommands | null>;
  visualEditorRef: RefObject<HTMLDivElement | null>;
  bbcodeTextareaRef: RefObject<HTMLTextAreaElement | null>;
  bbcodeDraft: string;
  onDiceRolled: (payload: DiceBlockPayloadV2) => void;
  onEditDiceBlock: (blockId: string, payload: DiceBlockPayloadV2) => void;
  onImageSelected: (image: { width: number; height: number; src?: string; dataSize?: string } | null) => void;
  onShowToast: (message: string | null) => void;
  onSearchOpen: () => void;
  onBbcodeChange: (value: string) => void;
  onBbcodeDebouncedChange: (value: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onSwitchToPropertiesTab: () => void;
}) {
  const {
    isMobile,
    keyboardOpen,
    focusModeViewportHeight,
    focusElapsedSec,
    isFocusFullscreen,
    toggleFocusFullscreen,
    onExit,
    volumeTitle,
    chapterTitle,
    sectionTitle,
    formatDuration,
    editorMode,
    commandsRef,
    visualEditorRef,
    bbcodeTextareaRef,
    bbcodeDraft,
    onDiceRolled,
    onEditDiceBlock,
    onImageSelected,
    onShowToast,
    onSearchOpen,
    onBbcodeChange,
    onBbcodeDebouncedChange,
    onUndo,
    onRedo,
    onSwitchToPropertiesTab,
  } = props;

  return (
    <div
      className="fixed top-0 left-0 right-0 z-50 flex flex-col"
      style={{
        // 键盘弹出时 fixed 浮层不随根容器收缩，需要自行减去键盘高度
        height: keyboardOpen
          ? 'calc(100dvh - var(--keyboard-height, 0px))'
          : isMobile
            ? focusModeViewportHeight
            : '100dvh',
        background: 'var(--bg-page)',
      }}
    >
      <header
        className="bg-[var(--bg-card)] border-b border-b-[color:var(--border-color)] shrink-0 flex items-center gap-2 px-3 py-2"
      >
        <button
          onClick={() => void toggleFocusFullscreen()}
          className="text-[var(--an-ink-soft)] shrink-0 w-8 h-8 flex items-center justify-center rounded-[10px] transition-all duration-150 hover:bg-[var(--an-pink-soft)] hover:text-[var(--an-ink)] active:scale-90 active:bg-[var(--an-pink)] active:text-[#fff]"
          title={isFocusFullscreen ? '退出全屏' : '进入全屏'}
          aria-label={isFocusFullscreen ? '退出全屏' : '进入全屏'}
        >
          {isFocusFullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </button>
        <div className="flex-1 min-w-0">
          <div className="text-[var(--text-primary)] text-sm font-semibold truncate">
            {volumeTitle} - {chapterTitle} - {sectionTitle}
          </div>
        </div>
        <span
          className="shrink-0 inline-flex items-center gap-1.5 px-2.5 h-8 rounded-lg text-[16px] font-bold tabular-nums select-none pointer-events-none"
          style={{ color: '#e5484d' }}
          title="本次专注计时（每次进入专注模式从 0 开始）"
          aria-label={`本次专注时长 ${formatDuration(focusElapsedSec)}`}
        >
          <Icon name="clock" size={18} />
          {formatDuration(focusElapsedSec)}
        </span>
        <button aria-label="退出专注模式"
          onClick={onExit}
          className="text-[var(--an-ink-soft)] shrink-0 w-8 h-8 flex items-center justify-center rounded-[10px] transition-all duration-150 hover:bg-[var(--an-pink-soft)] hover:text-[var(--an-ink)] active:scale-90 active:bg-[var(--an-pink)] active:text-[#fff]"
          title="退出专注模式"
        >
          <Icon name="x" size={14} />
        </button>
      </header>
      <div className="flex-1 flex flex-col overflow-hidden min-h-0">
        {editorMode === 'visual' ? (
          <VisualEditorPane
            commandsRef={commandsRef}
            editorRef={visualEditorRef}
            onDiceRolled={onDiceRolled}
            onEditDiceBlock={onEditDiceBlock}
            onImageSelected={onImageSelected}
            onShowToast={onShowToast}
            onSearchOpen={onSearchOpen}
          />
        ) : (
          <BBCodeEditor
            value={bbcodeDraft}
            onChange={onBbcodeChange}
            onDebouncedChange={onBbcodeDebouncedChange}
            onUndo={onUndo}
            onRedo={onRedo}
            textareaRef={bbcodeTextareaRef}
            onSearchOpen={onSwitchToPropertiesTab}
          />
        )}
      </div>
    </div>
  );
}
