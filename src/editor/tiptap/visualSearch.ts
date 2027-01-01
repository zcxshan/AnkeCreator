// 可视化视图搜索/替换（基于 ProseMirror 文档模型与事务）
// 支持跨行内标记匹配（如 <b>苹</b>果 中查找「苹果」），替换继承起点格式且可撤销。
// 搜索结果通过 ProseMirror Decoration 渲染：搜索框保持焦点时也能持续可见。
import { Extension, type Editor } from '@tiptap/core'
import type { Node as ProseNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

export interface VisualMatch {
  from: number
  to: number
}

interface TextSegment {
  text: string
  pos: number
}

interface TextRun {
  text: string
  segments: TextSegment[]
}

function collectRuns(parent: ProseNode, contentStart: number, out: TextRun[]): void {
  let current: TextRun | null = null
  const flush = () => {
    if (current && current.text.length > 0) out.push(current)
    current = null
  }
  parent.forEach((child, offset) => {
    const pos = contentStart + offset
    if (child.isText) {
      const text = child.text ?? ''
      if (!text) return
      if (!current) current = { text: '', segments: [] }
      current.segments.push({ text, pos })
      current.text += text
      return
    }
    // 行内原子节点（换行 / 行内图片）与块级叶节点都会打断文本连续性
    if (child.isInline || child.isLeaf) {
      flush()
      return
    }
    flush()
    collectRuns(child, pos + 1, out)
  })
  flush()
}

function mapOffset(run: TextRun, offset: number): number {
  let cum = 0
  for (const seg of run.segments) {
    const end = cum + seg.text.length
    if (offset < end) return seg.pos + (offset - cum)
    if (offset === end) return seg.pos + seg.text.length
    cum = end
  }
  const last = run.segments[run.segments.length - 1]
  return last ? last.pos + last.text.length : 0
}

const SEARCH_MATCH_CLASS = 'anke-search-match'
const SEARCH_MATCH_ACTIVE_CLASS = 'anke-search-match-active'

export const visualSearchPluginKey = new PluginKey<VisualSearchState>('ankeVisualSearch')

interface VisualSearchState {
  query: string
  activeIndex: number
  matches: VisualMatch[]
  decorations: DecorationSet
}

function findMatchesInDoc(doc: ProseNode, query: string): VisualMatch[] {
  if (!query) return []
  const runs: TextRun[] = []
  collectRuns(doc, 0, runs)
  const matches: VisualMatch[] = []
  for (const run of runs) {
    let idx = run.text.indexOf(query)
    while (idx >= 0) {
      matches.push({ from: mapOffset(run, idx), to: mapOffset(run, idx + query.length) })
      idx = run.text.indexOf(query, idx + query.length)
    }
  }
  return matches
}

function createVisualSearchState(doc: ProseNode, query: string, activeIndex: number): VisualSearchState {
  const q = query.trim()
  if (!q) {
    return { query: '', activeIndex: -1, matches: [], decorations: DecorationSet.empty }
  }
  const matches = findMatchesInDoc(doc, q)
  const resolvedActive =
    matches.length === 0 || activeIndex < 0 || activeIndex >= matches.length ? -1 : activeIndex
  const decorations = matches.map((m, idx) =>
    Decoration.inline(m.from, m.to, {
      class: idx === resolvedActive ? `${SEARCH_MATCH_CLASS} ${SEARCH_MATCH_ACTIVE_CLASS}` : SEARCH_MATCH_CLASS,
    }),
  )
  return {
    query: q,
    activeIndex: resolvedActive,
    matches,
    decorations: decorations.length > 0 ? DecorationSet.create(doc, decorations) : DecorationSet.empty,
  }
}

const visualSearchPlugin = new Plugin<VisualSearchState>({
  key: visualSearchPluginKey,
  state: {
    init: () => ({ query: '', activeIndex: -1, matches: [], decorations: DecorationSet.empty }),
    apply(tr, prev, _oldState, newState) {
      const meta = tr.getMeta(visualSearchPluginKey) as
        | { query?: string; activeIndex?: number }
        | undefined
      if (meta) {
        const query = meta.query !== undefined ? meta.query : prev.query
        const activeIndex = meta.activeIndex !== undefined ? meta.activeIndex : prev.activeIndex
        return createVisualSearchState(newState.doc, query, activeIndex)
      }
      if (tr.docChanged && prev.query) {
        return createVisualSearchState(newState.doc, prev.query, prev.activeIndex)
      }
      return prev
    },
  },
  props: {
    decorations(state: EditorState) {
      return visualSearchPluginKey.getState(state)?.decorations ?? DecorationSet.empty
    },
  },
})

/** 更新当前可视化搜索关键词与当前激活匹配（-1 表示仅高亮全部匹配，不标记当前项） */
export function setVisualSearch(editor: Editor, query: string, activeIndex = -1): void {
  if (!editor || editor.isDestroyed) return
  editor.view.dispatch(
    editor.state.tr.setMeta(visualSearchPluginKey, { query, activeIndex }),
  )
}

/** 清除搜索高亮 */
export function clearVisualSearch(editor: Editor): void {
  setVisualSearch(editor, '', -1)
}

/** 挂到编辑器扩展中，提供搜索高亮 Decoration */
export const AnkeSearchHighlight = Extension.create({
  name: 'ankeSearchHighlight',
  addProseMirrorPlugins() {
    return [visualSearchPlugin]
  },
})

/** 在工作区文档中查找 query 的全部匹配（按文档顺序、非重叠） */
export function findVisualMatches(editor: Editor, query: string): VisualMatch[] {
  return findMatchesInDoc(editor.state.doc, query)
}

/** 选中第 index 个匹配并滚动到可见位置（不抢走搜索框焦点） */
export function selectVisualMatch(editor: Editor, matches: VisualMatch[], index: number): void {
  if (matches.length === 0) return
  const m = matches[Math.max(0, Math.min(index, matches.length - 1))]
  if (!m) return
  const tr = editor.state.tr.setSelection(TextSelection.create(editor.state.doc, m.from, m.to))
  tr.scrollIntoView()
  editor.view.dispatch(tr)
}

/** 替换第 index 个匹配（继承匹配起点的行内格式），返回是否成功 */
export function replaceVisualMatch(
  editor: Editor,
  query: string,
  replacement: string,
  index: number,
): boolean {
  const matches = findVisualMatches(editor, query)
  if (index < 0 || index >= matches.length) return false
  const m = matches[index]
  const { state } = editor
  const tr = state.tr
  if (replacement) {
    const node = state.doc.nodeAt(m.from)
    const marks = node?.marks ?? state.doc.resolve(m.from).marks()
    tr.replaceWith(m.from, m.to, state.schema.text(replacement, marks))
  } else {
    tr.delete(m.from, m.to)
  }
  editor.view.dispatch(tr)
  return true
}

/** 一次性替换全部匹配（单事务，可整体撤销），返回替换次数 */
export function replaceAllVisualMatches(editor: Editor, query: string, replacement: string): number {
  const matches = findVisualMatches(editor, query)
  if (matches.length === 0) return 0
  const { state } = editor
  const tr = state.tr
  // 从后往前替换：前面匹配的位置不受后面替换影响
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    const m = matches[i]
    if (replacement) {
      const node = state.doc.nodeAt(m.from)
      const marks = node?.marks ?? state.doc.resolve(m.from).marks()
      tr.replaceWith(m.from, m.to, state.schema.text(replacement, marks))
    } else {
      tr.delete(m.from, m.to)
    }
  }
  editor.view.dispatch(tr)
  return matches.length
}
