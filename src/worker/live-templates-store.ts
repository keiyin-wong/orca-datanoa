import { randomUUID } from 'node:crypto'
import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import { detectRecognizableSqlCredential } from '../drivers/common/sql-credentials'
import {
  sanitizeJsonPayload,
  type LiveTemplateBuiltInOverride,
  type LiveTemplateDialectScope,
  type LiveTemplateEntry,
  type LiveTemplateSaveInput,
  type LiveTemplatesImportResult,
  type LiveTemplatesStoredState,
} from '../protocol'
import { LIVE_TEMPLATES_STORAGE_KEY } from '../shared-constants'
import {
  BUILTIN_LIVE_TEMPLATES,
  LIVE_TEMPLATE_BODY_MAX,
  LIVE_TEMPLATE_DESC_MAX,
  LIVE_TEMPLATE_GROUP_MAX,
  MAX_CUSTOM_LIVE_TEMPLATES,
  normalizeLiveTemplateDialects,
  normalizeTemplateBodyForCredentialScan,
  resolveEffectiveLiveTemplates,
  validateLiveTemplateAbbreviation,
} from '../shared-live-templates.js'
import {
  createHostError,
  isPlainRecord,
  measureJsonBytes,
  readHostConfigBackup,
  stripControlChars,
  stripDisallowedSqlControlChars,
  writeHostConfigBackupPatch,
} from './worker-utils'

export const MAX_LIVE_TEMPLATES_STORE_BYTES = 256_000
const MAX_IMPORT_ITEMS = 1000
const MAX_IMPORT_ERRORS = 50
const MAX_TEMPLATE_ID_LENGTH = 128
const CREDENTIAL_REJECT_MESSAGE =
  'Live templates cannot contain inline database passwords or credential URIs. Use placeholders such as ${1:password} instead.'

const BUILTIN_BY_ID: ReadonlyMap<string, LiveTemplateEntry> = new Map(
  BUILTIN_LIVE_TEMPLATES.map((entry) => [entry.id, entry])
)

export interface LiveTemplatesChangedEvent {
  revision: number
  count: number
}

export interface LiveTemplatesStoreOptions {
  orca: Pick<OrcaWorkerApi, 'storage' | 'host' | 'log'>
  beforeLoad?: () => Promise<void>
  isActive?: () => boolean
  onChanged?: (event: LiveTemplatesChangedEvent) => void
}

interface CleanTemplateFields {
  abbreviation: string
  description: string
  body: string
  dialects: LiveTemplateDialectScope[]
  group?: string
  enabled?: boolean
}

interface MutationOutcome<T> {
  value: T
  changed: boolean
}

function isUnsafeKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype'
}

function stripUnsafeKeys(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (!isUnsafeKey(key)) out[key] = value
  }
  return out
}

function createEmptyLiveTemplatesState(): LiveTemplatesStoredState {
  return { version: 1, custom: [], builtInOverrides: {} }
}

function readErrorMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return message.slice(0, 200)
}

/**
 * Credential-dialect ruling: always scan under the generic dual PG/ANSI + MySQL lexical rules
 * (`dialect` omitted, same as saved queries without a dialect), then additionally under every
 * concrete driver the template targets. Any hit rejects, so a template cannot dodge the guard by
 * picking a dialect whose lexer would hide the literal.
 */
function containsTemplateCredential(
  body: string,
  dialects: readonly LiveTemplateDialectScope[]
): boolean {
  const scanText = normalizeTemplateBodyForCredentialScan(body)
  if (!scanText) return false
  if (detectRecognizableSqlCredential(scanText) !== null) return true
  return dialects.some(
    (dialect) =>
      dialect !== 'all' &&
      dialect !== 'sql' &&
      detectRecognizableSqlCredential(scanText, dialect) !== null
  )
}

function sanitizeLiveTemplateFields(raw: Record<string, unknown>): CleanTemplateFields {
  const abbrInput = typeof raw.abbreviation === 'string' ? raw.abbreviation.trim() : raw.abbreviation
  const abbr = validateLiveTemplateAbbreviation(abbrInput)
  if (!abbr.ok) throw createHostError('invalid_params', abbr.reason)
  if (typeof raw.body !== 'string') {
    throw createHostError('invalid_params', 'Live template body is required')
  }
  const body = stripDisallowedSqlControlChars(raw.body)
  if (!body.trim()) throw createHostError('invalid_params', 'Live template body cannot be empty')
  if (body.length > LIVE_TEMPLATE_BODY_MAX) {
    throw createHostError(
      'invalid_params',
      `Live template body exceeds ${LIVE_TEMPLATE_BODY_MAX} characters`
    )
  }
  const dialects = normalizeLiveTemplateDialects(raw.dialects)
  if (containsTemplateCredential(body, dialects)) {
    throw createHostError('invalid_params', CREDENTIAL_REJECT_MESSAGE)
  }
  const description =
    typeof raw.description === 'string'
      ? stripControlChars(raw.description).trim().slice(0, LIVE_TEMPLATE_DESC_MAX)
      : ''
  const group =
    typeof raw.group === 'string'
      ? stripControlChars(raw.group).trim().slice(0, LIVE_TEMPLATE_GROUP_MAX)
      : ''
  return {
    abbreviation: abbr.value,
    description,
    body,
    dialects,
    ...(group ? { group } : {}),
    ...(typeof raw.enabled === 'boolean' ? { enabled: raw.enabled } : {}),
  }
}

function withExistingFallbacks(
  raw: Record<string, unknown>,
  current: LiveTemplateEntry
): Record<string, unknown> {
  return {
    ...raw,
    description: raw.description ?? current.description,
    group: raw.group ?? current.group,
    enabled: raw.enabled ?? current.enabled,
  }
}

function buildCustomLiveTemplateEntry(
  id: string,
  clean: CleanTemplateFields,
  enabled: boolean,
  createdAt: number,
  updatedAt: number
): LiveTemplateEntry {
  return {
    id,
    abbreviation: clean.abbreviation,
    description: clean.description,
    body: clean.body,
    dialects: [...clean.dialects],
    ...(clean.group ? { group: clean.group } : {}),
    enabled,
    builtIn: false,
    isModified: false,
    createdAt,
    updatedAt,
  }
}

function isSameDialectList(
  a: readonly LiveTemplateDialectScope[],
  b: readonly LiveTemplateDialectScope[]
): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

function toDialectSetKey(dialects: readonly LiveTemplateDialectScope[]): string {
  return [...dialects].sort().join(',')
}

/** Stores only the fields that differ from the built-in, so catalog upgrades still flow through. */
function computeBuiltInOverrideDelta(
  builtin: LiveTemplateEntry,
  clean: CleanTemplateFields,
  enabled: boolean,
  updatedAt: number
): LiveTemplateBuiltInOverride | null {
  const delta: LiveTemplateBuiltInOverride = { updatedAt }
  if (clean.abbreviation !== builtin.abbreviation) delta.abbreviation = clean.abbreviation
  if (clean.description !== builtin.description) delta.description = clean.description
  if (clean.body !== builtin.body) delta.body = clean.body
  if (!isSameDialectList(clean.dialects, builtin.dialects)) delta.dialects = [...clean.dialects]
  if ((clean.group ?? '') !== (builtin.group ?? '')) delta.group = clean.group ?? ''
  if (enabled !== builtin.enabled) delta.enabled = enabled
  return Object.keys(delta).length > 1 ? delta : null
}

function readFiniteTimestamp(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : fallback
}

function normalizeStoredCustomEntries(raw: unknown): LiveTemplateEntry[] {
  if (!Array.isArray(raw)) return []
  const seenIds = new Set<string>()
  const out: LiveTemplateEntry[] = []
  for (const item of raw) {
    if (out.length >= MAX_CUSTOM_LIVE_TEMPLATES) break
    if (!isPlainRecord(item)) continue
    const record = stripUnsafeKeys(item)
    const id = typeof record.id === 'string' ? record.id.trim() : ''
    if (!id || id.length > MAX_TEMPLATE_ID_LENGTH || BUILTIN_BY_ID.has(id) || seenIds.has(id)) continue
    try {
      const clean = sanitizeLiveTemplateFields(record)
      const createdAt = readFiniteTimestamp(record.createdAt, 0)
      const updatedAt = readFiniteTimestamp(record.updatedAt, createdAt)
      out.push(buildCustomLiveTemplateEntry(id, clean, clean.enabled ?? true, createdAt, updatedAt))
      seenIds.add(id)
    } catch {
      // Drop corrupted or credential-bearing entries
    }
  }
  return out
}

function normalizeStoredBuiltInOverrides(raw: unknown): Record<string, LiveTemplateBuiltInOverride> {
  const out: Record<string, LiveTemplateBuiltInOverride> = {}
  if (!isPlainRecord(raw)) return out
  for (const [id, rawOverride] of Object.entries(raw)) {
    const builtin = BUILTIN_BY_ID.get(id)
    if (isUnsafeKey(id) || !builtin || !isPlainRecord(rawOverride)) continue
    const override = stripUnsafeKeys(rawOverride)
    try {
      const clean = sanitizeLiveTemplateFields({
        abbreviation: override.abbreviation ?? builtin.abbreviation,
        description: override.description ?? builtin.description,
        body: override.body ?? builtin.body,
        dialects: override.dialects ?? builtin.dialects,
        group: override.group ?? builtin.group,
      })
      const enabled = typeof override.enabled === 'boolean' ? override.enabled : builtin.enabled
      const delta = computeBuiltInOverrideDelta(
        builtin,
        clean,
        enabled,
        readFiniteTimestamp(override.updatedAt, 0)
      )
      if (delta) out[id] = delta
    } catch {
      // Drop corrupted or credential-bearing overrides
    }
  }
  return out
}

function normalizeLiveTemplatesState(raw: unknown): LiveTemplatesStoredState {
  if (!isPlainRecord(raw)) return createEmptyLiveTemplatesState()
  const state: LiveTemplatesStoredState = {
    version: 1,
    custom: normalizeStoredCustomEntries(raw.custom),
    builtInOverrides: normalizeStoredBuiltInOverrides(raw.builtInOverrides),
  }
  while (state.custom.length > 0 && measureJsonBytes(state) > MAX_LIVE_TEMPLATES_STORE_BYTES) {
    state.custom.pop()
  }
  return state
}

function hasLiveTemplatesContent(state: LiveTemplatesStoredState): boolean {
  return state.custom.length > 0 || Object.keys(state.builtInOverrides).length > 0
}

/**
 * Persistent live templates store (`datanoa.liveTemplates`) holding only the delta over the
 * frozen built-in catalog, serialized through one op queue, mirrored to the desktop host backup.
 */
export class LiveTemplatesStore {
  private readonly orca: Pick<OrcaWorkerApi, 'storage' | 'host' | 'log'>
  private readonly beforeLoad?: () => Promise<void>
  private readonly isActive?: () => boolean
  private readonly onChanged?: (event: LiveTemplatesChangedEvent) => void
  private state: LiveTemplatesStoredState = createEmptyLiveTemplatesState()
  private revision = Date.now()
  private opQueue: Promise<void> = Promise.resolve()
  private loadPromise: Promise<void> | null = null
  private loaded = false
  private tearingDown = false
  private disposed = false

  constructor(options: LiveTemplatesStoreOptions) {
    this.orca = options.orca
    this.beforeLoad = options.beforeLoad
    this.isActive = options.isActive
    this.onChanged = options.onChanged
  }

  private isEvicted(): boolean {
    return this.disposed || this.tearingDown || Boolean(this.isActive && !this.isActive())
  }

  private isLiveDesktopHost(): boolean {
    return Boolean(this.orca.host && typeof this.orca.host.call === 'function')
  }

  private enqueueOp<T>(fn: () => Promise<T>): Promise<T> {
    const task = this.opQueue.then(fn)
    this.opQueue = task.then(
      () => undefined,
      () => undefined
    )
    return task
  }

  private resolveEntries(): LiveTemplateEntry[] {
    return resolveEffectiveLiveTemplates(this.state)
  }

  private async persistState(state: LiveTemplatesStoredState): Promise<void> {
    const payload = sanitizeJsonPayload(state)
    await this.orca.storage.set(LIVE_TEMPLATES_STORAGE_KEY, payload as unknown as JsonValue)
    if (this.disposed || !this.isLiveDesktopHost()) return
    await writeHostConfigBackupPatch({ liveTemplates: payload })
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded || this.disposed) return
    if (this.loadPromise) return await this.loadPromise
    this.loadPromise = (async () => {
      if (this.beforeLoad) await this.beforeLoad().catch(() => {})
      if (this.disposed) return
      const rawStore = await this.orca.storage.get(LIVE_TEMPLATES_STORAGE_KEY).catch(() => null)
      if (isPlainRecord(rawStore)) {
        this.state = normalizeLiveTemplatesState(rawStore)
      } else if (this.isLiveDesktopHost()) {
        const backup = await readHostConfigBackup()
        const restored = normalizeLiveTemplatesState(backup?.liveTemplates)
        if (hasLiveTemplatesContent(restored) && !this.disposed) {
          await this.orca.storage.set(
            LIVE_TEMPLATES_STORAGE_KEY,
            sanitizeJsonPayload(restored) as unknown as JsonValue
          )
          this.state = restored
        }
      }
      if (this.disposed) return
      this.loaded = true
    })()
    try {
      await this.loadPromise
    } finally {
      this.loadPromise = null
    }
  }

  private assertWritable(): void {
    if (this.isEvicted()) {
      throw createHostError('unavailable', 'Live templates store is not active')
    }
  }

  /** Applies `fn` to a cloned draft, persists it, bumps the revision and broadcasts the change. */
  private async mutate<T>(
    fn: (draft: LiveTemplatesStoredState) => MutationOutcome<T>
  ): Promise<{ value: T; entries: LiveTemplateEntry[]; revision: number }> {
    this.assertWritable()
    return await this.enqueueOp(async () => {
      await this.ensureLoaded()
      if (this.disposed) throw createHostError('unavailable', 'Live templates store is not active')
      const draft = structuredClone(this.state)
      const outcome = fn(draft)
      if (outcome.changed) {
        if (measureJsonBytes(draft) > MAX_LIVE_TEMPLATES_STORE_BYTES) {
          throw createHostError(
            'too_large',
            `Live templates exceed the ${MAX_LIVE_TEMPLATES_STORE_BYTES} byte storage limit`
          )
        }
        await this.persistState(draft)
        this.state = draft
        this.revision = Math.max(this.revision + 1, Date.now())
      }
      const entries = this.resolveEntries()
      if (outcome.changed) this.emitChanged(entries.length)
      return { value: outcome.value, entries: sanitizeJsonPayload(entries), revision: this.revision }
    })
  }

  private emitChanged(count: number): void {
    try {
      this.onChanged?.({ revision: this.revision, count })
    } catch {
      // Broadcast is best-effort
    }
  }

  private findEntryOrThrow(entries: readonly LiveTemplateEntry[], id: string): LiveTemplateEntry {
    const entry = entries.find((candidate) => candidate.id === id)
    if (!entry) throw createHostError('invalid_params', 'Live template not found')
    return entry
  }

  async list(): Promise<{ entries: LiveTemplateEntry[]; revision: number }> {
    return await this.enqueueOp(async () => {
      await this.ensureLoaded()
      return { entries: sanitizeJsonPayload(this.resolveEntries()), revision: this.revision }
    })
  }

  async save(input: LiveTemplateSaveInput): Promise<{
    ok: true
    entry: LiveTemplateEntry
    entries: LiveTemplateEntry[]
    revision: number
  }> {
    if (!isPlainRecord(input)) throw createHostError('invalid_params', 'Live template payload is required')
    const raw = stripUnsafeKeys(input)
    const id = typeof raw.id === 'string' ? raw.id.trim() : ''
    const result = await this.mutate((draft) => {
      const now = Date.now()
      const builtin = id ? BUILTIN_BY_ID.get(id) : undefined
      if (builtin) {
        const current = this.findEntryOrThrow(resolveEffectiveLiveTemplates(draft), id)
        const clean = sanitizeLiveTemplateFields(withExistingFallbacks(raw, current))
        const delta = computeBuiltInOverrideDelta(builtin, clean, clean.enabled ?? current.enabled, now)
        if (delta) draft.builtInOverrides[id] = delta
        else delete draft.builtInOverrides[id]
        return { value: id, changed: true }
      }
      if (id) {
        const index = draft.custom.findIndex((entry) => entry.id === id)
        if (index < 0) throw createHostError('invalid_params', 'Live template not found')
        const current = draft.custom[index]
        const clean = sanitizeLiveTemplateFields(withExistingFallbacks(raw, current))
        draft.custom[index] = buildCustomLiveTemplateEntry(
          id,
          clean,
          clean.enabled ?? current.enabled,
          current.createdAt,
          now
        )
        return { value: id, changed: true }
      }
      if (draft.custom.length >= MAX_CUSTOM_LIVE_TEMPLATES) {
        throw createHostError('invalid_params', `Live template limit reached (${MAX_CUSTOM_LIVE_TEMPLATES})`)
      }
      const clean = sanitizeLiveTemplateFields(raw)
      const newId = `custom.${randomUUID()}`
      draft.custom.push(buildCustomLiveTemplateEntry(newId, clean, clean.enabled ?? true, now, now))
      return { value: newId, changed: true }
    })
    const entry = this.findEntryOrThrow(result.entries, result.value)
    return { ok: true, entry, entries: result.entries, revision: result.revision }
  }

  async toggle(input: { id: string; enabled: boolean }): Promise<{
    ok: true
    entry: LiveTemplateEntry
    revision: number
  }> {
    const id = typeof input?.id === 'string' ? input.id.trim() : ''
    if (!id || typeof input?.enabled !== 'boolean') {
      throw createHostError('invalid_params', 'Live template toggle requires id and boolean enabled')
    }
    const enabled = input.enabled
    const result = await this.mutate((draft) => {
      const now = Date.now()
      const builtin = BUILTIN_BY_ID.get(id)
      if (builtin) {
        const current = this.findEntryOrThrow(resolveEffectiveLiveTemplates(draft), id)
        const delta = computeBuiltInOverrideDelta(builtin, current, enabled, now)
        if (delta) draft.builtInOverrides[id] = delta
        else delete draft.builtInOverrides[id]
        return { value: id, changed: true }
      }
      const index = draft.custom.findIndex((entry) => entry.id === id)
      if (index < 0) throw createHostError('invalid_params', 'Live template not found')
      draft.custom[index] = { ...draft.custom[index], enabled, updatedAt: now }
      return { value: id, changed: true }
    })
    return { ok: true, entry: this.findEntryOrThrow(result.entries, id), revision: result.revision }
  }

  async delete(input: { id: string }): Promise<{ ok: true; revision: number }> {
    const id = typeof input?.id === 'string' ? input.id.trim() : ''
    if (!id) throw createHostError('invalid_params', 'Live template id is required')
    if (BUILTIN_BY_ID.has(id)) {
      throw createHostError(
        'invalid_params',
        'Built-in live templates cannot be deleted; disable or reset them instead'
      )
    }
    const result = await this.mutate((draft) => {
      const index = draft.custom.findIndex((entry) => entry.id === id)
      if (index < 0) throw createHostError('invalid_params', 'Live template not found')
      draft.custom.splice(index, 1)
      return { value: id, changed: true }
    })
    return { ok: true, revision: result.revision }
  }

  async resetBuiltIns(input?: { id?: string }): Promise<{
    ok: true
    entries: LiveTemplateEntry[]
    revision: number
  }> {
    const hasId = isPlainRecord(input) && input.id !== undefined
    const id = hasId && typeof input?.id === 'string' ? input.id.trim() : ''
    if (hasId && !BUILTIN_BY_ID.has(id)) {
      throw createHostError('invalid_params', 'Unknown built-in live template id')
    }
    const result = await this.mutate((draft) => {
      if (id) delete draft.builtInOverrides[id]
      else draft.builtInOverrides = {}
      return { value: true, changed: true }
    })
    return { ok: true, entries: result.entries, revision: result.revision }
  }

  async importTemplates(input: {
    templates: unknown[]
    mode?: 'merge' | 'replace-custom'
  }): Promise<LiveTemplatesImportResult> {
    if (!isPlainRecord(input) || !Array.isArray(input.templates)) {
      throw createHostError('invalid_params', 'Live templates import requires a templates array')
    }
    const mode = input.mode ?? 'merge'
    if (mode !== 'merge' && mode !== 'replace-custom') {
      throw createHostError('invalid_params', `Unsupported live templates import mode: ${String(mode)}`)
    }
    const templates = input.templates
    const result = await this.mutate((draft) => {
      const report = { imported: 0, skipped: 0, errors: [] as string[] }
      const custom = mode === 'replace-custom' ? [] : draft.custom
      draft.custom = custom
      const recordError = (index: number, err: unknown) => {
        report.skipped += 1
        if (report.errors.length < MAX_IMPORT_ERRORS) {
          report.errors.push(`Item ${index + 1}: ${readErrorMessage(err)}`)
        }
      }
      templates.slice(0, MAX_IMPORT_ITEMS).forEach((item, index) => {
        try {
          this.applyImportedTemplate(draft, custom, item)
          report.imported += 1
        } catch (err: unknown) {
          recordError(index, err)
        }
      })
      if (templates.length > MAX_IMPORT_ITEMS) {
        report.skipped += templates.length - MAX_IMPORT_ITEMS
        report.errors.push(`Items beyond ${MAX_IMPORT_ITEMS} were ignored`)
      }
      // Never apply an import that produced nothing (protects replace-custom from wiping data)
      return { value: report, changed: report.imported > 0 }
    })
    return { ok: true, ...result.value, entries: result.entries, revision: result.revision }
  }

  private applyImportedTemplate(
    draft: LiveTemplatesStoredState,
    custom: LiveTemplateEntry[],
    item: unknown
  ): void {
    if (!isPlainRecord(item)) throw createHostError('invalid_params', 'Template must be an object')
    const safeItem = stripUnsafeKeys(item)
    const clean = sanitizeLiveTemplateFields(safeItem)
    const now = Date.now()
    const dialectKey = toDialectSetKey(clean.dialects)
    const lowerAbbr = clean.abbreviation.toLowerCase()
    const isOverBudget = () => measureJsonBytes(draft) > MAX_LIVE_TEMPLATES_STORE_BYTES
    const budgetError = () =>
      createHostError('too_large', `Live templates exceed the ${MAX_LIVE_TEMPLATES_STORE_BYTES} byte storage limit`)

    const rawId = typeof safeItem.id === 'string' ? safeItem.id.trim() : ''
    const matchedBuiltin =
      (rawId ? BUILTIN_BY_ID.get(rawId) : undefined) ??
      BUILTIN_LIVE_TEMPLATES.find(
        (entry) =>
          entry.abbreviation.toLowerCase() === lowerAbbr &&
          toDialectSetKey(entry.dialects) === dialectKey
      )
    if (matchedBuiltin) {
      const prevOverride = draft.builtInOverrides[matchedBuiltin.id]
      const nextEnabled = clean.enabled ?? prevOverride?.enabled ?? matchedBuiltin.enabled
      const delta = computeBuiltInOverrideDelta(matchedBuiltin, clean, nextEnabled, now)
      if (delta) {
        draft.builtInOverrides[matchedBuiltin.id] = delta
      } else {
        delete draft.builtInOverrides[matchedBuiltin.id]
      }
      if (isOverBudget()) {
        if (prevOverride) draft.builtInOverrides[matchedBuiltin.id] = prevOverride
        else delete draft.builtInOverrides[matchedBuiltin.id]
        throw budgetError()
      }
      return
    }

    const index = custom.findIndex(
      (entry) =>
        entry.abbreviation.toLowerCase() === lowerAbbr &&
        toDialectSetKey(entry.dialects) === dialectKey
    )
    if (index >= 0) {
      const previous = custom[index]
      custom[index] = buildCustomLiveTemplateEntry(
        previous.id,
        clean,
        clean.enabled ?? previous.enabled,
        previous.createdAt,
        now
      )
      if (isOverBudget()) {
        custom[index] = previous
        throw budgetError()
      }
      return
    }
    if (custom.length >= MAX_CUSTOM_LIVE_TEMPLATES) {
      throw createHostError('invalid_params', `Live template limit reached (${MAX_CUSTOM_LIVE_TEMPLATES})`)
    }
    custom.push(buildCustomLiveTemplateEntry(`custom.${randomUUID()}`, clean, clean.enabled ?? true, now, now))
    if (isOverBudget()) {
      custom.pop()
      throw budgetError()
    }
  }

  beginTeardown(): void {
    this.tearingDown = true
  }

  async flush(): Promise<void> {
    await this.opQueue.catch(() => {})
  }

  dispose(): void {
    this.tearingDown = true
    this.disposed = true
    this.state = createEmptyLiveTemplatesState()
  }
}
