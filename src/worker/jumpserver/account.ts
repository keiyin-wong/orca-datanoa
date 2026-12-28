import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import { guardLiveSecrets } from '../../drivers/common/live-secrets'
import type { JumpServerAccountInput, JumpServerStatus } from '../../protocol'
import { createHostError, isPlainRecord } from '../worker-utils'
import { JumpServerError, type JumpServerClient } from './client'
import { totp } from './totp'

export const LOGIN_EARLY_MS = 2 * 60_000
const REFUSED_PAUSE_MS = 10 * 60_000
const NETWORK_PAUSE_MS = 60_000
const UNKNOWN_TOKEN_LIFE_MS = 23 * 60 * 60_000

/** Address and secrets share one keyring entry, so a secret is never paired with another address. */
export const ACCOUNT_SECRET_KEY = 'jumpserver_account'
export const TOKEN_SECRET_KEY = 'jumpserver_token'
/** Outside the keyring: a restart must not end the pause. */
export const PAUSE_STORAGE_KEY = 'datanoa.jumpserver.pause'

export interface JumpServerSession {
  baseUrl: string
  token: string
  expiresAt: number
  issuedAt: number
}

export interface JumpServerSessionRequest {
  /** A person asked: log in even during the pause. */
  manual?: boolean
  /** A token JumpServer just refused. */
  refusedToken?: string
  /** Do not reuse a token older than this. */
  maxAgeMs?: number
}

interface Account {
  baseUrl: string
  username: string
  password: string
  otpSeed: string
}

interface LoginFlight {
  session: Promise<JumpServerSession>
  stop: AbortController
}

export interface JumpServerAccountOptions {
  orca: Pick<OrcaWorkerApi, 'storage' | 'secrets' | 'log'>
  client: Pick<JumpServerClient, 'login'>
  assertSecureStorage: () => Promise<void>
  beforeLoad?: () => Promise<void>
  now?: () => number
  onChanged?: (status: JumpServerStatus) => void
  /** Another account may not reach the same databases. */
  onAccountReplaced?: () => void
}

const NO_ACCOUNT: Account = { baseUrl: '', username: '', password: '', otpSeed: '' }

/** The account was edited during a login, which then goes on with the new one. */
class AccountChangedError extends Error {}

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '')

export function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason)
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

/** The origin of a JumpServer address, which must be https and carry no credentials. */
export function normalizeJumpServerUrl(raw: string): string {
  const text = raw.trim()
  if (!text) return ''
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw createHostError('invalid_params', 'The JumpServer address is not a valid URL.')
  }
  if (url.protocol !== 'https:') {
    throw createHostError('invalid_params', 'The JumpServer address must start with https://.')
  }
  if (url.username || url.password) {
    throw createHostError('invalid_params', 'The JumpServer address must not contain a user or password.')
  }
  return url.origin
}

/**
 * The one JumpServer account: its settings, its cached bearer token, and the pause after a
 * failure. Memory is the source of truth and is written through, so that every decision between
 * two awaits sees the newest state: two callers must never both start a login.
 */
export class JumpServerAccount {
  private account: Account = NO_ACCOUNT
  private token: JumpServerSession | null = null
  private pausedUntil = 0
  private lastError: string | null = null
  private login: LoginFlight | null = null
  private loading: Promise<void> | null = null
  private writes: Promise<void> = Promise.resolve()
  private closed = false
  private readonly now: () => number

  constructor(private readonly options: JumpServerAccountOptions) {
    this.now = options.now ?? Date.now
  }

  async status(): Promise<JumpServerStatus> {
    await this.load()
    return this.currentStatus()
  }

  /** Secrets that are undefined keep what is saved, unless the address changes. */
  async save(input: JumpServerAccountInput): Promise<JumpServerStatus> {
    await this.load()
    const baseUrl = normalizeJumpServerUrl(textOf(input.baseUrl))
    const username = textOf(input.username).trim()
    const otpSeed = input.otpSeed?.replace(/\s+/g, '')
    if (otpSeed) totp(otpSeed, this.now())
    if (input.password || otpSeed) await this.options.assertSecureStorage()
    return await this.enqueue(async () => {
      const before = this.account
      const isSameServer = baseUrl === before.baseUrl
      const next: Account = {
        baseUrl,
        username,
        password: input.password ?? (isSameServer ? before.password : ''),
        otpSeed: otpSeed ?? (isSameServer ? before.otpSeed : ''),
      }
      const isSame =
        isSameServer &&
        username === before.username &&
        input.password === undefined &&
        otpSeed === undefined
      // Saving nothing new does not end the pause.
      if (isSame) return this.currentStatus()
      const { secrets } = this.options.orca
      if (baseUrl || username) await secrets.set(ACCOUNT_SECRET_KEY, JSON.stringify(next))
      else await secrets.delete(ACCOUNT_SECRET_KEY)
      this.account = next
      this.options.onAccountReplaced?.()
      guardLiveSecrets(next.password, next.otpSeed)
      this.token = null
      this.pausedUntil = 0
      this.lastError = null
      this.login?.stop.abort(new AccountChangedError())
      this.login = null
      this.changed()
      await this.writeToken()
      await this.writePause()
      return this.currentStatus()
    })
  }

  async session(request: JumpServerSessionRequest = {}): Promise<JumpServerSession> {
    await this.load()
    for (;;) {
      if (this.closed) throw new Error('Datanoa is shutting down.')
      const saved = this.savedSession(request)
      if (!this.login && !request.manual && this.isPaused()) throw this.pauseError()
      if (saved) return saved
      const { session, stop } = (this.login ??= this.startLogin())
      try {
        return await untilAborted(session, stop.signal)
      } catch (error) {
        if (!(error instanceof AccountChangedError)) throw error
      }
    }
  }

  /** JumpServer refused the token of `session`, so it is never sent again. */
  forget(session: JumpServerSession): void {
    if (this.token !== session) return
    this.token = null
    this.persist(() => this.writeToken())
  }

  /** A request with `session` failed in a way that would repeat, so the next ones wait. */
  pauseAfter(session: JumpServerSession, error: Error): void {
    if (this.token === session) this.pause(error)
  }

  /** A person's own try worked, so nothing has to wait any more. */
  endPause(session: JumpServerSession): void {
    if (this.token !== session || (!this.pausedUntil && !this.lastError)) return
    this.pausedUntil = 0
    this.lastError = null
    this.persist(() => this.writePause())
    this.changed()
  }

  async close(): Promise<void> {
    this.closed = true
    this.login?.stop.abort(new Error('Datanoa is shutting down.'))
    this.login = null
    await this.writes
  }

  private currentStatus(): JumpServerStatus {
    const { baseUrl, username, password, otpSeed } = this.account
    return {
      baseUrl,
      username,
      hasPassword: Boolean(password),
      hasOtpSeed: Boolean(otpSeed),
      blockedUntil: this.isPaused() ? new Date(this.pausedUntil).toISOString() : null,
      lastError: this.lastError,
    }
  }

  private load(): Promise<void> {
    this.loading ??= this.readSaved().catch((error: unknown) => {
      this.loading = null
      throw error
    })
    return this.loading
  }

  private async readSaved(): Promise<void> {
    await this.options.beforeLoad?.()
    const { storage, secrets } = this.options.orca
    const [account, token, pause] = await Promise.all([
      secrets.get(ACCOUNT_SECRET_KEY),
      secrets.get(TOKEN_SECRET_KEY),
      storage.get(PAUSE_STORAGE_KEY),
    ])
    const savedAccount = parseRecord(account)
    this.account = {
      baseUrl: textOf(savedAccount.baseUrl),
      username: textOf(savedAccount.username),
      password: textOf(savedAccount.password),
      otpSeed: textOf(savedAccount.otpSeed),
    }
    guardLiveSecrets(this.account.password, this.account.otpSeed)
    const saved = parseRecord(token)
    if (
      saved.baseUrl === this.account.baseUrl &&
      saved.username === this.account.username &&
      typeof saved.token === 'string' &&
      typeof saved.expiresAt === 'number' &&
      typeof saved.issuedAt === 'number'
    ) {
      guardLiveSecrets(saved.token)
      this.token = {
        baseUrl: this.account.baseUrl,
        token: saved.token,
        expiresAt: saved.expiresAt,
        issuedAt: saved.issuedAt,
      }
    }
    if (isPlainRecord(pause)) {
      // Never longer than a pause set now, whatever the clock did in between.
      const until = typeof pause.until === 'number' ? pause.until : 0
      this.pausedUntil = Math.min(until, this.now() + REFUSED_PAUSE_MS)
      this.lastError = textOf(pause.lastError) || null
    }
  }

  private savedSession(request: JumpServerSessionRequest): JumpServerSession | null {
    const { token } = this
    const isUsable =
      token !== null &&
      token.token !== request.refusedToken &&
      token.expiresAt - LOGIN_EARLY_MS > this.now() &&
      this.now() - token.issuedAt <= (request.maxAgeMs ?? Infinity)
    return isUsable ? token : null
  }

  private isPaused(): boolean {
    return this.pausedUntil > this.now()
  }

  private pauseError(): Error {
    const until = new Date(this.pausedUntil).toLocaleTimeString()
    return createHostError(
      'unavailable',
      `The last JumpServer login failed: ${this.lastError ?? 'Unknown reason.'} Nothing is sent to JumpServer until ${until}. To try now, choose "Log in again" in the JumpServer settings.`
    )
  }

  private startLogin(): LoginFlight {
    const stop = new AbortController()
    const session = this.logIn(stop.signal).finally(() => {
      if (this.login?.stop === stop) this.login = null
    })
    return { session, stop }
  }

  private async logIn(signal: AbortSignal): Promise<JumpServerSession> {
    const { baseUrl, username, password, otpSeed } = this.account
    if (!baseUrl || !username || !password) {
      throw createHostError(
        'invalid_params',
        'The JumpServer address, user or password is not set. Enter it in the JumpServer settings.'
      )
    }
    guardLiveSecrets(password, otpSeed)
    try {
      const { token, expiresAt } = await this.options.client.login(
        { baseUrl, username, password, otpSeed: otpSeed || null },
        signal
      )
      guardLiveSecrets(token)
      signal.throwIfAborted()
      const issuedAt = this.now()
      const session: JumpServerSession = {
        baseUrl,
        token,
        issuedAt,
        expiresAt: expiresAt ? Date.parse(expiresAt) : issuedAt + UNKNOWN_TOKEN_LIFE_MS,
      }
      this.token = session
      this.pausedUntil = 0
      this.lastError = null
      this.persist(async () => {
        await this.writeToken()
        await this.writePause()
      })
      this.changed()
      return session
    } catch (error) {
      if (!signal.aborted) this.pause(error)
      throw error
    }
  }

  private pause(error: unknown): void {
    const isNetwork = error instanceof JumpServerError && error.kind === 'network'
    this.pausedUntil = this.now() + (isNetwork ? NETWORK_PAUSE_MS : REFUSED_PAUSE_MS)
    this.lastError = `${error instanceof Error ? error.message : String(error)}`
      .replace(/\.*$/, '.')
      .slice(0, 300)
    this.persist(() => this.writePause())
    this.changed()
  }

  private changed(): void {
    this.options.onChanged?.(this.currentStatus())
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.writes.then(work)
    this.writes = run.then(
      () => {},
      () => {}
    )
    return run
  }

  /** Memory already has the change, so a failed write only costs one login after a restart. */
  private persist(write: () => Promise<void>): void {
    this.enqueue(write).catch(() => {
      this.options.orca.log?.('[JumpServer] Could not save the login state')
    })
  }

  private async writeToken(): Promise<void> {
    const { secrets } = this.options.orca
    if (this.token) {
      const { username } = this.account
      await secrets.set(TOKEN_SECRET_KEY, JSON.stringify({ ...this.token, username }))
    } else {
      await secrets.delete(TOKEN_SECRET_KEY)
    }
  }

  private async writePause(): Promise<void> {
    const { storage } = this.options.orca
    const state: JsonValue = { until: this.pausedUntil, lastError: this.lastError }
    await storage.set(PAUSE_STORAGE_KEY, state)
  }
}

function parseRecord(text: unknown): Record<string, unknown> {
  if (typeof text !== 'string' || !text) return {}
  try {
    const value: unknown = JSON.parse(text)
    return isPlainRecord(value) ? value : {}
  } catch {
    return {}
  }
}
