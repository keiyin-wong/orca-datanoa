import type { DatabaseDriverType, LiveTemplateEntry } from './protocol.js'

export interface OpenSharedLiveTemplatesModalOptions {
  requestPlugin: <T = unknown>(
    method: string,
    payload?: Record<string, unknown>
  ) => Promise<T>
  activeDialect?: DatabaseDriverType
  liveTemplatesEnabled?: boolean
  liveTemplatesExpandOnTab?: boolean
  onSettingsChanged?: (next: { enabled: boolean; expandOnTab: boolean }) => void
  onTemplatesChanged?: (entries: LiveTemplateEntry[], revision: number) => void
  onInsertTemplate?: (template: LiveTemplateEntry) => void
  mountModal?: (
    modalEl: HTMLElement,
    canClose?: () => boolean,
    onDismiss?: () => void
  ) => HTMLElement | null
  closeModal?: () => void
  onStatus?: (message: string) => void
  selectedSql?: string
}

export interface SharedLiveTemplatesModalHandle {
  close: () => void
  isOpen: () => boolean
  isBusy: () => boolean
  refreshLocale: () => void
}

export function openSharedLiveTemplatesModal(
  options: OpenSharedLiveTemplatesModalOptions
): SharedLiveTemplatesModalHandle
