// 当前挂载的可视化编辑器实例桥（供搜索面板等外部组件访问 ProseMirror Editor）
import type { Editor } from '@tiptap/core'

let activeEditor: Editor | null = null

export function setActiveAnkeEditor(editor: Editor | null): void {
  activeEditor = editor
}

export function getActiveAnkeEditor(): Editor | null {
  return activeEditor
}
