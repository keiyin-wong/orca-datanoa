import type { ConnectionProfile, ConnectionProfileInput, JumpServerStatus } from './protocol.js'
import type { I18nKey } from './shared-i18n.js'

type RequestPlugin = <T = unknown>(
  method: string,
  payload?: Record<string, unknown>,
  options?: { timeoutMs?: number }
) => Promise<T>

export interface JumpServerLoginFieldsOptions {
  requestPlugin: RequestPlugin
  userInput: HTMLInputElement
  passwordInput: HTMLInputElement
  userLabel: Element | null
  passwordLabel: Element | null
  userLabelKey: I18nKey
  passwordLabelKey: I18nKey
  /** Another login, asset or account: a stored password no longer belongs to the form. */
  onTargetChanged: () => void
  onEdited?: () => void
  classes?: { field?: string; label?: string; input?: string; select?: string }
}

export interface JumpServerLoginFields {
  root: HTMLElement
  controls: Array<HTMLInputElement | HTMLSelectElement>
  setDriver: (driver: string, applyDefaults?: boolean) => void
  load: (profile: Partial<ConnectionProfile> | null, isSaved?: boolean) => void
  usePassword: () => void
  draft: () => Record<string, string>
  restore: (draft: unknown) => void
  apply: (profile: ConnectionProfileInput) => void
  validate: () => string | null
  refreshLocale: () => void
  dispose: () => void
}

export function createJumpServerLoginFields(
  options: JumpServerLoginFieldsOptions
): JumpServerLoginFields

export function describeJumpServerStatus(status: JumpServerStatus | null): {
  text: string
  tone: '' | 'error'
}

export function openSharedJumpServerModal(options: {
  requestPlugin: RequestPlugin
  onClose?: () => void
}): { close: () => void; refreshLocale: () => void }
