// src/editor/mcp-presentations.ts
// Helpers and read-only result view for AI (MCP) presentations in Datanoa Studio.
// All external strings (title, SQL, error, database, connection name) are rendered strictly via textContent.

import type { McpPresentation } from '../protocol.js'
import { formatNumber, t, tp } from '../shared-i18n.js'

const MCP_PRESENTATION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
export const MCP_PRESENTATION_CLOSED_IDS_STORAGE_KEY = 'datanoa.mcpPresentationClosedIds'
export const MCP_PRESENTATION_READ_IDS_STORAGE_KEY = 'datanoa.mcpPresentationReadIds'
export const MCP_PRESENTATION_ACTIVE_IDS_STORAGE_KEY = 'datanoa.mcpPresentationActiveByScope'
const MAX_STORED_MCP_PRESENTATION_IDS = 100
const MAX_STORED_ACTIVE_SCOPES = 25
const DEFAULT_ACTIVE_SCOPE_KEY = '__default__'

export function isValidMcpPresentationId(raw: unknown): raw is string {
  return typeof raw === 'string' && MCP_PRESENTATION_ID_RE.test(raw)
}

function normalizePresentationIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!isValidMcpPresentationId(item) || seen.has(item)) continue
    seen.add(item)
    out.push(item)
  }
  return out.length > MAX_STORED_MCP_PRESENTATION_IDS
    ? out.slice(out.length - MAX_STORED_MCP_PRESENTATION_IDS)
    : out
}

export function readStoredMcpPresentationIdList(key: string): string[] {
  if (typeof window === 'undefined' || !window.localStorage) return []
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    return normalizePresentationIdList(parsed)
  } catch {
    return []
  }
}

function writeStoredMcpPresentationIdList(key: string, ids: readonly string[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    const bounded = normalizePresentationIdList(ids)
    window.localStorage.setItem(key, JSON.stringify(bounded))
  } catch {
    // Ignore storage quota / privacy errors
  }
}

export function hasStoredMcpPresentationId(
  key: string,
  localSet: ReadonlySet<string>,
  id: string
): boolean {
  if (localSet.has(id)) return true
  return readStoredMcpPresentationIdList(key).includes(id)
}

export function recordStoredMcpPresentationId(
  key: string,
  localSet: Set<string>,
  id: string
): void {
  if (!isValidMcpPresentationId(id)) return
  localSet.add(id)
  if (localSet.size > MAX_STORED_MCP_PRESENTATION_IDS) {
    const oldest = localSet.values().next().value
    if (oldest !== undefined) localSet.delete(oldest)
  }
  const existing = readStoredMcpPresentationIdList(key).filter((item) => item !== id)
  existing.push(id)
  writeStoredMcpPresentationIdList(key, existing)
  if (typeof window === 'undefined') return
  const storageApi = window.orca?.storage
  if (typeof storageApi?.set !== 'function') return
  void (async () => {
    try {
      const remoteRaw =
        typeof storageApi.get === 'function' ? await storageApi.get(key) : null
      const merged = normalizePresentationIdList([
        ...normalizePresentationIdList(remoteRaw),
        ...existing,
      ])
      await storageApi.set(key, merged)
    } catch {
      // Ignore host storage write errors
    }
  })()
}

export async function hydrateStoredMcpPresentationIdSet(
  key: string,
  localSet: Set<string>
): Promise<void> {
  const fromLocal = readStoredMcpPresentationIdList(key)
  for (const id of fromLocal) localSet.add(id)
  if (typeof window === 'undefined') return
  const storageApi = window.orca?.storage
  if (typeof storageApi?.get !== 'function') return
  try {
    const remoteRaw = await storageApi.get(key)
    const fromRemote = normalizePresentationIdList(remoteRaw)
    if (fromRemote.length > 0) {
      const merged = normalizePresentationIdList([...fromLocal, ...fromRemote])
      for (const id of merged) localSet.add(id)
      writeStoredMcpPresentationIdList(key, merged)
    }
  } catch {
    // Ignore host storage read errors
  }
}

function readActivePresentationMap(): Record<string, string> {
  if (typeof window === 'undefined' || !window.localStorage) return {}
  try {
    const raw = window.localStorage.getItem(MCP_PRESENTATION_ACTIVE_IDS_STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof k === 'string' && k.length > 0 && isValidMcpPresentationId(v)) {
        out[k] = v
      }
    }
    return out
  } catch {
    return {}
  }
}

export function readActiveMcpPresentationId(scopeKey?: string): string | null {
  const map = readActivePresentationMap()
  const key = scopeKey && scopeKey.trim() ? scopeKey.trim() : DEFAULT_ACTIVE_SCOPE_KEY
  return map[key] ?? null
}

export function writeActiveMcpPresentationId(
  scopeKey: string | undefined,
  presentationId: string | null
): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    const map = readActivePresentationMap()
    const key = scopeKey && scopeKey.trim() ? scopeKey.trim() : DEFAULT_ACTIVE_SCOPE_KEY
    if (presentationId && isValidMcpPresentationId(presentationId)) {
      delete map[key]
      map[key] = presentationId
    } else {
      delete map[key]
    }
    const entries = Object.entries(map)
    const bounded =
      entries.length > MAX_STORED_ACTIVE_SCOPES
        ? Object.fromEntries(entries.slice(entries.length - MAX_STORED_ACTIVE_SCOPES))
        : map
    window.localStorage.setItem(MCP_PRESENTATION_ACTIVE_IDS_STORAGE_KEY, JSON.stringify(bounded))
  } catch {
    // Ignore storage quota / privacy errors
  }
}

export type McpResultPresentation = Extract<McpPresentation, { kind: 'result' }>

export interface McpResultPanelOptions {
  onOpenInSqlConsole: (entry: McpResultPresentation) => void
}

export class McpResultPanelController {
  public readonly element: HTMLElement
  private readonly badgeEl: HTMLSpanElement
  private readonly titleEl: HTMLSpanElement
  private readonly metaEl: HTMLDivElement
  private readonly statsEl: HTMLDivElement
  private readonly openSqlBtn: HTMLButtonElement
  private readonly sqlWrapEl: HTMLDivElement
  private readonly sqlLabelEl: HTMLSpanElement
  private readonly sqlCodeEl: HTMLElement
  private readonly errorBoxEl: HTMLDivElement
  private readonly errorTitleEl: HTMLDivElement
  private readonly errorTextEl: HTMLPreElement

  private currentEntry: McpResultPresentation | null = null
  private currentConnectionName = ''

  constructor(options: McpResultPanelOptions) {
    const root = document.createElement('section')
    root.className = 'datanoa-ai-result-panel'
    root.hidden = true
    root.setAttribute('aria-label', t('studio.mcpPresentation.badge'))

    const head = document.createElement('div')
    head.className = 'datanoa-ai-result-head'

    const titleGroup = document.createElement('div')
    titleGroup.className = 'datanoa-ai-result-title-group'

    const badgeEl = document.createElement('span')
    badgeEl.className = 'datanoa-ai-result-badge'
    badgeEl.textContent = t('studio.mcpPresentation.badge')

    const titleEl = document.createElement('span')
    titleEl.className = 'datanoa-ai-result-title'

    const metaEl = document.createElement('div')
    metaEl.className = 'datanoa-ai-result-meta'

    titleGroup.appendChild(badgeEl)
    titleGroup.appendChild(titleEl)
    titleGroup.appendChild(metaEl)

    const actionsGroup = document.createElement('div')
    actionsGroup.className = 'datanoa-ai-result-actions'

    const statsEl = document.createElement('div')
    statsEl.className = 'datanoa-ai-result-stats'

    const openSqlBtn = document.createElement('button')
    openSqlBtn.type = 'button'
    openSqlBtn.className = 'datanoa-btn datanoa-btn-sm datanoa-btn-primary datanoa-ai-result-open-sql-btn'
    openSqlBtn.textContent = t('studio.mcpPresentation.openInSqlConsole')
    openSqlBtn.addEventListener('click', () => {
      if (this.currentEntry) {
        options.onOpenInSqlConsole(this.currentEntry)
      }
    })

    actionsGroup.appendChild(statsEl)
    actionsGroup.appendChild(openSqlBtn)

    head.appendChild(titleGroup)
    head.appendChild(actionsGroup)

    const sqlWrapEl = document.createElement('div')
    sqlWrapEl.className = 'datanoa-ai-result-sql-wrap'

    const sqlLabelEl = document.createElement('span')
    sqlLabelEl.className = 'datanoa-ai-result-sql-label'
    sqlLabelEl.textContent = t('studio.mcpPresentation.sqlLabel')

    const sqlPreEl = document.createElement('pre')
    sqlPreEl.className = 'datanoa-ai-result-sql'
    const sqlCodeEl = document.createElement('code')
    sqlPreEl.appendChild(sqlCodeEl)

    sqlWrapEl.appendChild(sqlLabelEl)
    sqlWrapEl.appendChild(sqlPreEl)

    const errorBoxEl = document.createElement('div')
    errorBoxEl.className = 'datanoa-ai-result-error'
    errorBoxEl.setAttribute('role', 'alert')
    errorBoxEl.hidden = true

    const errorTitleEl = document.createElement('div')
    errorTitleEl.className = 'datanoa-ai-result-error-title'
    errorTitleEl.textContent = t('studio.mcpPresentation.queryError')

    const errorTextEl = document.createElement('pre')
    errorTextEl.className = 'datanoa-ai-result-error-text'

    errorBoxEl.appendChild(errorTitleEl)
    errorBoxEl.appendChild(errorTextEl)

    root.appendChild(head)
    root.appendChild(sqlWrapEl)
    root.appendChild(errorBoxEl)

    this.element = root
    this.badgeEl = badgeEl
    this.titleEl = titleEl
    this.metaEl = metaEl
    this.statsEl = statsEl
    this.openSqlBtn = openSqlBtn
    this.sqlWrapEl = sqlWrapEl
    this.sqlLabelEl = sqlLabelEl
    this.sqlCodeEl = sqlCodeEl
    this.errorBoxEl = errorBoxEl
    this.errorTitleEl = errorTitleEl
    this.errorTextEl = errorTextEl
  }

  public getCurrentEntry(): McpResultPresentation | null {
    return this.currentEntry
  }

  public show(entry: McpResultPresentation, connectionName: string): void {
    this.currentEntry = entry
    this.currentConnectionName = connectionName
    this.renderCurrent()
    this.element.hidden = false
  }

  public hide(): void {
    this.currentEntry = null
    this.element.hidden = true
  }

  public refreshLocale(): void {
    this.badgeEl.textContent = t('studio.mcpPresentation.badge')
    this.element.setAttribute('aria-label', t('studio.mcpPresentation.badge'))
    this.openSqlBtn.textContent = t('studio.mcpPresentation.openInSqlConsole')
    this.sqlLabelEl.textContent = t('studio.mcpPresentation.sqlLabel')
    this.errorTitleEl.textContent = t('studio.mcpPresentation.queryError')
    if (this.currentEntry) {
      this.renderCurrent()
    }
  }

  private renderCurrent(): void {
    const entry = this.currentEntry
    if (!entry) return

    this.badgeEl.textContent = t('studio.mcpPresentation.badge')
    this.titleEl.textContent = entry.title || t('studio.mcpPresentation.badge')
    this.titleEl.title = entry.title || ''

    this.metaEl.textContent = ''
    if (this.currentConnectionName) {
      const connChip = document.createElement('span')
      connChip.className = 'datanoa-ai-result-chip'
      connChip.textContent = this.currentConnectionName
      this.metaEl.appendChild(connChip)
    }
    if (entry.database && entry.database.trim()) {
      const dbChip = document.createElement('span')
      dbChip.className = 'datanoa-ai-result-chip'
      dbChip.textContent = t('studio.mcpPresentation.databaseLabel', {
        database: entry.database.trim(),
      })
      this.metaEl.appendChild(dbChip)
    }
    if (entry.result && typeof entry.result.elapsedMs === 'number' && Number.isFinite(entry.result.elapsedMs)) {
      const msChip = document.createElement('span')
      msChip.className = 'datanoa-ai-result-chip'
      msChip.textContent = t('studio.mcpPresentation.elapsedMs', {
        ms: formatNumber(Math.max(0, Math.round(entry.result.elapsedMs))),
      })
      this.metaEl.appendChild(msChip)
    }

    this.statsEl.textContent = ''
    if (entry.result) {
      const rowsLen = Array.isArray(entry.result.rows) ? entry.result.rows.length : 0
      const rawRowCount =
        typeof entry.result.rowCount === 'number' && Number.isFinite(entry.result.rowCount)
          ? Math.max(0, Math.floor(entry.result.rowCount))
          : rowsLen
      const shownCount = rowsLen > 0 ? rowsLen : rawRowCount

      const countChip = document.createElement('span')
      countChip.className = 'datanoa-ai-result-stat-chip'
      countChip.textContent = tp('studio.result.rowsCount', rawRowCount)
      this.statsEl.appendChild(countChip)

      if (entry.result.truncated) {
        const truncChip = document.createElement('span')
        truncChip.className = 'datanoa-ai-result-stat-chip is-truncated'
        truncChip.textContent = t('studio.mcpPresentation.firstNRowsOnly', {
          count: formatNumber(shownCount),
        })
        this.statsEl.appendChild(truncChip)
      }

      const roChip = document.createElement('span')
      roChip.className = 'datanoa-ai-result-stat-chip is-readonly'
      roChip.textContent = t('studio.mcpPresentation.readOnly')
      this.statsEl.appendChild(roChip)
    }

    const sqlText = typeof entry.sql === 'string' ? entry.sql : ''
    this.sqlCodeEl.textContent = sqlText
    this.sqlWrapEl.hidden = sqlText.length === 0
    this.openSqlBtn.disabled = sqlText.trim().length === 0

    const errText = typeof entry.error === 'string' ? entry.error.trim() : ''
    if (errText) {
      this.errorTextEl.textContent = errText
      this.errorBoxEl.hidden = false
    } else {
      this.errorTextEl.textContent = ''
      this.errorBoxEl.hidden = true
    }
  }
}
