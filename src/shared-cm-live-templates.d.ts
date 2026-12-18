import type {
  CompletionSource,
  EditorState,
  EditorView,
  Extension,
} from '../vendor/codemirror.js'
import type { LiveTemplateEntry } from './protocol.js'

export interface LiveTemplateEditorContext {
  activeSchema?: string
  activeTable?: string
  selection?: string
  now?: Date
  uuid?: () => string
}

export interface LiveTemplateCompletionOptions {
  getTemplates: () => readonly LiveTemplateEntry[]
  getDialect: () => string
  getEnabled?: () => boolean
  getContext?: () => LiveTemplateEditorContext | undefined
  onBeforeExpand?: (view: EditorView) => void
}

export interface LiveTemplateTabExpandOptions extends LiveTemplateCompletionOptions {
  getExpandOnTab?: () => boolean
  isModalMode?: (view: EditorView) => boolean
}

export declare function hasActiveLiveTemplateSnippet(
  state: EditorState | null | undefined
): boolean

export declare function createLiveTemplateCompletionSource(
  options: LiveTemplateCompletionOptions
): CompletionSource

export declare function tryExpandExactLiveTemplateAtCursor(
  view: EditorView,
  options: LiveTemplateTabExpandOptions
): boolean

export declare function expandLiveTemplateInView(
  view: EditorView,
  template: Pick<LiveTemplateEntry, 'body'>,
  context?: LiveTemplateEditorContext,
  range?: { from: number; to: number }
): boolean

export declare function createCmLiveTemplatesExtension(
  options?: LiveTemplateTabExpandOptions
): Extension
