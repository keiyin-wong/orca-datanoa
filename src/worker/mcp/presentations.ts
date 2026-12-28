import { randomUUID } from 'node:crypto'
import { clearTimeout, setTimeout } from 'node:timers'
import type { McpPresentation, McpPresentationSummary } from '../../protocol'
import { McpToolError } from './transport'

const MAX_ENTRIES = 20
const MAX_TOTAL_BYTES = 4 * 1024 * 1024
// One entry travels in one panel response, which Orca limits to about 1 MB
const MAX_ENTRY_BYTES = 900_000
const VIEW_TIMEOUT_MS = 1_500

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
export type McpPresentationDraft = DistributiveOmit<McpPresentation, 'id' | 'createdAt'>

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

/** What agents asked Datanoa to show: the latest few, in worker memory only. */
export class McpPresentationStore {
  private readonly entries = new Map<string, { entry: McpPresentation; bytes: number }>()
  private readonly waiting = new Map<string, () => void>()

  add(draft: McpPresentationDraft): McpPresentation {
    let entry: McpPresentation = { ...draft, id: randomUUID(), createdAt: new Date().toISOString() }
    let bytes = jsonBytes(entry)
    while (bytes > MAX_ENTRY_BYTES && entry.kind === 'result' && entry.result?.rows.length) {
      const rows = entry.result.rows.slice(0, Math.floor(entry.result.rows.length / 2))
      entry = { ...entry, result: { ...entry.result, rows, rowCount: rows.length, truncated: true } }
      bytes = jsonBytes(entry)
    }
    if (bytes > MAX_ENTRY_BYTES) throw new McpToolError('presentation_too_large', 'This is too large to show in Datanoa')
    this.entries.set(entry.id, { entry, bytes })
    let total = [...this.entries.values()].reduce((sum, item) => sum + item.bytes, 0)
    for (const [id, item] of this.entries) {
      if (this.entries.size <= MAX_ENTRIES && total <= MAX_TOTAL_BYTES) break
      this.entries.delete(id)
      total -= item.bytes
    }
    return entry
  }

  list(): McpPresentationSummary[] {
    return [...this.entries.values()].map(({ entry: { id, createdAt, connectionId, title, kind } }) =>
      ({ id, createdAt, connectionId, title, kind }))
  }

  /** For a view that is about to show the entry. */
  open(id: string): McpPresentation | null {
    const entry = this.entries.get(id)?.entry ?? null
    if (entry) this.waiting.get(id)?.()
    return entry
  }

  /**
   * Whether an open view fetched the entry. Orca does not tell a worker which of its views are
   * open, so the fetch that follows `mcp.presentation.added` is the only proof.
   */
  waitForView(id: string, signal: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
      const finish = (shown: boolean) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
        this.waiting.delete(id)
        resolve(shown)
      }
      const cancel = () => finish(false)
      const timer = setTimeout(cancel, VIEW_TIMEOUT_MS)
      timer.unref()
      signal.addEventListener('abort', cancel, { once: true })
      this.waiting.set(id, () => finish(true))
      if (signal.aborted) cancel()
    })
  }

  deleteConnection(connectionId: string): void {
    for (const [id, { entry }] of this.entries) if (entry.connectionId === connectionId) this.entries.delete(id)
  }

  clear(): void {
    this.entries.clear()
  }
}
