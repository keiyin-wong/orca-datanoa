import type {
  LiveTemplateDialectScope,
  LiveTemplateEntry,
  LiveTemplatesStoredState,
} from './protocol.js'

export const LIVE_TEMPLATE_ABBR_MAX: 48
export const LIVE_TEMPLATE_DESC_MAX: 160
export const LIVE_TEMPLATE_GROUP_MAX: 48
export const LIVE_TEMPLATE_BODY_MAX: 16000
export const MAX_CUSTOM_LIVE_TEMPLATES: 200

export const BUILTIN_LIVE_TEMPLATES: readonly LiveTemplateEntry[]

export type LiveTemplateAbbreviationValidationResult =
  | { ok: true; value: string }
  | { ok: false; reasonKey: string; reason: string }

export interface LiveTemplateDialectMatchResult {
  matched: boolean
  specificity: 0 | 1 | 2 | 3
}

export interface LiveTemplatePrefixMatch {
  entry: LiveTemplateEntry
  specificity: 1 | 2 | 3
  isExact: boolean
  boost: number
}

export interface LiveTemplateConflictCandidate {
  id?: string
  abbreviation: string
  dialects: readonly LiveTemplateDialectScope[]
  enabled?: boolean
}

export interface LiveTemplateCompileContext {
  activeSchema?: string
  activeTable?: string
  selection?: string
  now?: Date
  uuid?: () => string
}

export interface LiveTemplatePlaceholderMeta {
  order: number
  label: string
  isFinalCursor: boolean
}

export interface LiveTemplateMeta {
  placeholders: LiveTemplatePlaceholderMeta[]
  macros: string[]
}

export interface LiveTemplateCursorToken {
  from: number
  to: number
  token: string
}

export declare function validateLiveTemplateAbbreviation(
  raw: unknown
): LiveTemplateAbbreviationValidationResult

export declare function normalizeLiveTemplateDialects(
  raw: unknown
): LiveTemplateDialectScope[]

export declare function matchesLiveTemplateDialect(
  dialects: readonly LiveTemplateDialectScope[],
  activeDialect: string
): LiveTemplateDialectMatchResult

export declare function resolveEffectiveLiveTemplates(
  stored?: LiveTemplatesStoredState | null
): LiveTemplateEntry[]

export declare function findAbbreviationConflicts(
  entries: readonly LiveTemplateEntry[],
  candidate: LiveTemplateConflictCandidate
): LiveTemplateEntry[]

export declare function resolveExactLiveTemplateMatch(
  entries: readonly LiveTemplateEntry[],
  token: string,
  activeDialect: string
): LiveTemplateEntry | null

export declare function matchLiveTemplatesForPrefix(
  entries: readonly LiveTemplateEntry[],
  prefix: string,
  activeDialect: string,
  includeAllWhenEmpty?: boolean
): LiveTemplatePrefixMatch[]

export declare function compileLiveTemplateToCmSnippet(
  body: string,
  ctx?: LiveTemplateCompileContext
): string

export declare function parseLiveTemplateMeta(body: string): LiveTemplateMeta

export declare function normalizeTemplateBodyForCredentialScan(body: string): string

export declare function isCursorInsideSqlCommentOrString(
  docText: string,
  pos: number,
  dialect?: string
): boolean

export declare function extractLiveTemplateTokenAtCursor(
  docText: string,
  pos: number,
  dialect?: string
): LiveTemplateCursorToken | null
