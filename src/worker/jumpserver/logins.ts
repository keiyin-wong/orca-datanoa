import { createHash } from 'node:crypto'
import { guardLiveSecrets, scrubLiveSecrets } from '../../drivers/common/live-secrets'
import type { DatabaseLogin } from '../../drivers/common/temporary-login'
import type { ConnectionProfile } from '../../protocol'
import { createHostError } from '../worker-utils'
import { LOGIN_EARLY_MS, untilAborted, type JumpServerAccount } from './account'
import {
  JumpServerError,
  JumpServerTokenRefusedError,
  type JumpServerClient,
  type JumpServerTarget,
  type TemporaryLogin,
} from './client'

/** A token this young was not refused for its age, so logging in again would not help. */
const FRESH_SESSION_MS = 10 * 60_000
const MANUAL_REUSE_MS = 60_000

export interface TemporaryLoginRequest {
  /** A person asked: fetch a new one, even during the pause after a failure. */
  manual?: boolean
  /** A login the database just turned down: any other one will do. */
  refused?: DatabaseLogin
}

/** A login being fetched, shared by everyone who needs it. */
interface Flight {
  login: Promise<DatabaseLogin>
  manual: boolean
}

export function jumpServerTarget(profile: ConnectionProfile, inputSecret?: string): JumpServerTarget {
  const asset = profile.jumpServerAsset?.trim()
  const account = profile.jumpServerAccount?.trim()
  if (profile.driver !== 'mysql' && profile.driver !== 'oracle') {
    throw createHostError('invalid_params', 'JumpServer logins work with MySQL and Oracle only.')
  }
  if (!asset || !account) {
    throw createHostError(
      'invalid_params',
      `"${profile.name}" has no JumpServer asset or account yet. Fill it in on the connection.`
    )
  }
  return {
    engine: profile.driver,
    asset,
    account,
    inputUsername: profile.user?.trim() ?? '',
    inputSecret: inputSecret ?? '',
  }
}

/** Temporary database logins, kept in memory only and shared by connections with the same target. */
export class JumpServerLogins {
  private readonly saved = new Map<string, TemporaryLogin>()
  private readonly flights = new Map<string, Flight>()
  private readonly stop = new AbortController()

  constructor(
    private readonly account: JumpServerAccount,
    private readonly client: Pick<JumpServerClient, 'connectionLogin'>,
    private readonly now: () => number = Date.now
  ) {}

  async login(target: JumpServerTarget, request: TemporaryLoginRequest = {}): Promise<DatabaseLogin> {
    const { manual = false, refused } = request
    const key = createHash('sha256').update(JSON.stringify(target)).digest('hex')
    for (;;) {
      this.stop.signal.throwIfAborted()
      const saved = this.saved.get(key)
      if (saved && (this.isExpired(saved) || saved.password === refused?.password)) {
        this.saved.delete(key)
      } else if (saved && !manual) {
        return { user: saved.user, password: saved.password }
      }
      const running = this.flights.get(key)
      if (running && manual && !running.manual) {
        // It may only fail because of the pause, which a person's own try ignores.
        await running.login.catch(() => {})
        continue
      }
      const flight = running ?? this.start(key, target, manual)
      return await untilAborted(flight.login, this.stop.signal)
    }
  }

  /** Another account may not reach the same databases. */
  forgetAll(): void {
    this.saved.clear()
    this.flights.clear()
  }

  close(): void {
    this.stop.abort(new Error('Datanoa is shutting down.'))
    this.forgetAll()
  }

  private isExpired({ expiresAt }: TemporaryLogin): boolean {
    return expiresAt !== null && Date.parse(expiresAt) - LOGIN_EARLY_MS <= this.now()
  }

  private start(key: string, target: JumpServerTarget, manual: boolean): Flight {
    const login = this.fetch(target, manual).then((fetched) => {
      // Someone who changed the account meanwhile must not get this one from memory.
      if (this.flights.get(key) === flight) this.saved.set(key, fetched)
      return { user: fetched.user, password: fetched.password }
    })
    const flight: Flight = { login, manual }
    this.flights.set(key, flight)
    const settled = (): void => {
      if (this.flights.get(key) === flight) this.flights.delete(key)
    }
    login.then(settled, settled)
    return flight
  }

  private async fetch(target: JumpServerTarget, manual: boolean): Promise<TemporaryLogin> {
    guardLiveSecrets(target.inputSecret)
    let session = await this.account.session(manual ? { manual, maxAgeMs: MANUAL_REUSE_MS } : {})
    for (;;) {
      try {
        const login = await this.client.connectionLogin(session.baseUrl, session.token, target)
        guardLiveSecrets(login.user, login.password)
        this.account.endPause(session)
        return login
      } catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error))
        if (!(failure instanceof JumpServerTokenRefusedError)) {
          if (failure instanceof JumpServerError && failure.kind === 'network') {
            this.account.pauseAfter(session, failure)
          }
          throw createHostError('unavailable', scrubLiveSecrets(failure.message))
        }
        const isFresh = this.now() - session.issuedAt < FRESH_SESSION_MS
        if (isFresh) this.account.pauseAfter(session, failure)
        this.account.forget(session)
        if (isFresh) throw failure
        session = await this.account.session({ manual, refusedToken: session.token })
      }
    }
  }
}
