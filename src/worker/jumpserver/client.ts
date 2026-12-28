import { request } from 'node:https'
import type { IncomingHttpHeaders } from 'node:http'
import { isPlainRecord } from '../worker-utils'
import { TOTP_STEP_SECONDS, totp } from './totp'

// JumpServer's built-in default organization, the same on every installation.
const DEFAULT_ORGANIZATION = '00000000-0000-0000-0000-000000000002'
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
const REQUEST_TIMEOUT_MS = 30_000
/** What a 403 says when it is about the token and not the asset. */
const NO_LOGIN_CODES = new Set(['not_authenticated', 'authentication_failed'])
const MAX_REPLY_CHARS = 1_000_000

export type JumpServerEngine = 'mysql' | 'oracle'

export type JumpServerCredentials = {
  baseUrl: string
  username: string
  password: string
  otpSeed: string | null
}
export type JumpServerTarget = {
  engine: JumpServerEngine
  asset: string
  account: string
  inputUsername: string
  inputSecret: string
}
export type JumpServerToken = { token: string; expiresAt: string | null }
export type TemporaryLogin = { user: string; password: string; expiresAt: string | null }

/** `network`: the server could not be reached or broke. `refused`: it answered no. */
export class JumpServerError extends Error {
  constructor(
    readonly kind: 'network' | 'refused',
    message: string
  ) {
    super(message)
  }
}

/** The bearer token is not accepted (any more). */
export class JumpServerTokenRefusedError extends Error {}

export type JumpServerClientOptions = {
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** Trusted certificates besides Node's own. */
  ca?: string
}

type Reply = { status: number; headers: IncomingHttpHeaders; body: Record<string, unknown> }

/** Gets temporary database logins from a JumpServer through its REST API. */
export class JumpServerClient {
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>

  constructor(private readonly options: JumpServerClientOptions = {}) {
    this.now = options.now ?? Date.now
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  }

  async login(account: JumpServerCredentials, signal?: AbortSignal): Promise<JumpServerToken> {
    const { baseUrl, username, password } = account
    const secrets = [password, account.otpSeed]
    const authenticate = (session: string | null): Promise<Reply> => {
      signal?.throwIfAborted()
      return this.call(
        baseUrl,
        'POST',
        'authentication/auth/',
        secrets,
        { username, password },
        session ? { cookie: `jms_sessionid=${session}` } : {}
      )
    }

    const first = await authenticate(null)
    const direct = tokenOf(first)
    if (direct) {
      return direct
    }
    const session = sessionOf(first)
    const { error } = first.body
    if (!session || (error && error !== 'mfa_required')) {
      throw refusal('JumpServer refused the login', first, secrets)
    }
    if (!account.otpSeed) {
      throw new JumpServerError(
        'refused',
        'JumpServer asks for a 6-digit code, but no OTP seed is saved in the JumpServer account.'
      )
    }
    let challenge = await this.answerChallenge(account, account.otpSeed, session, signal)
    if (challenge.status !== 200 && challenge.body.error === 'mfa_failed') {
      // A code works once, so one used moments ago is refused: try the next.
      await this.sleep(this.untilNextCode())
      challenge = await this.answerChallenge(account, account.otpSeed, session, signal)
    }
    if (challenge.status !== 200) {
      throw refusal(
        "JumpServer refused the 6-digit code; check the OTP seed and this computer's clock",
        challenge,
        secrets
      )
    }
    const last = await authenticate(sessionOf(challenge) ?? session)
    const token = tokenOf(last)
    if (!token) {
      throw refusal('JumpServer gave no token', last, secrets)
    }
    return token
  }

  /** A database user and password that work on one asset for a while. */
  async connectionLogin(
    baseUrl: string,
    token: string,
    target: JumpServerTarget
  ): Promise<TemporaryLogin> {
    const secrets = [token, target.inputSecret]
    const headers = { authorization: `Bearer ${token}` }
    const created = await this.call(
      baseUrl,
      'POST',
      'authentication/connection-token/',
      secrets,
      {
        asset: target.asset,
        account: target.account,
        protocol: target.engine,
        input_username: target.inputUsername,
        input_secret: target.inputSecret,
        connect_method: 'db_guide',
        connect_options: {
          charset: 'default',
          disableautohash: false,
          resolution: '1920x1080',
          backspaceAsCtrlH: false,
          appletConnectMethod: 'web',
          reusable: false
        }
      },
      headers
    )
    if (created.status === 401 || NO_LOGIN_CODES.has(String(created.body.code))) {
      throw new JumpServerTokenRefusedError('JumpServer no longer accepts its own login.')
    }
    if (created.status === 403) {
      throw refusal(
        'JumpServer does not let this account use this asset; check both in the connection',
        created,
        secrets
      )
    }
    const { id, value, date_expired: expires } = created.body
    if (!isSuccess(created) || typeof id !== 'string' || typeof value !== 'string') {
      throw refusal('JumpServer gave no database login', created, secrets)
    }
    // The pool opens several connections with one login.
    const reuse = await this.call(
      baseUrl,
      'PATCH',
      `authentication/connection-token/${encodeURIComponent(id)}/reuse/`,
      [...secrets, value],
      { is_reusable: true },
      headers
    )
    if (!isSuccess(reuse)) {
      throw refusal('JumpServer did not make the login reusable', reuse, [...secrets, value])
    }
    return { user: id, password: value, expiresAt: parseJumpServerDate(expires) }
  }

  private async answerChallenge(
    { baseUrl, password }: JumpServerCredentials,
    otpSeed: string,
    session: string,
    signal?: AbortSignal
  ): Promise<Reply> {
    // A code about to change is likely refused on arrival.
    if (this.untilNextCode() < 6_000) {
      await this.sleep(this.untilNextCode())
    }
    signal?.throwIfAborted()
    const code = totp(otpSeed, this.now())
    return this.call(
      baseUrl,
      'POST',
      'authentication/mfa/challenge/',
      [password, otpSeed, code],
      { type: 'otp', code },
      { cookie: `jms_sessionid=${session}` }
    )
  }

  private untilNextCode(): number {
    const step = TOTP_STEP_SECONDS * 1000
    return step - (this.now() % step) + 1000
  }

  private call(
    baseUrl: string,
    method: 'POST' | 'PATCH',
    path: string,
    secrets: readonly (string | null)[],
    body: unknown,
    headers: Record<string, string>
  ): Promise<Reply> {
    const url = new URL(`/api/v1/${path}`, baseUrl)
    if (url.protocol !== 'https:') {
      throw new JumpServerError('refused', 'The JumpServer address must start with https://.')
    }
    const text = JSON.stringify(body)
    const { ca } = this.options
    return new Promise((resolve, reject) => {
      const fail = (error: Error): void =>
        reject(
          new JumpServerError(
            'network',
            `JumpServer could not be reached at ${url.origin}: ${scrubSecrets(error.message, secrets)}`
          )
        )
      const outgoing = request(
        url,
        {
          method,
          timeout: REQUEST_TIMEOUT_MS,
          ...(ca ? { ca } : {}),
          headers: {
            accept: 'application/json, text/plain, */*',
            'content-type': 'application/json',
            'content-length': String(Buffer.byteLength(text)),
            'x-jms-org': DEFAULT_ORGANIZATION,
            origin: url.origin,
            referer: `${url.origin}/luna/`,
            'user-agent': USER_AGENT,
            ...headers
          }
        },
        (incoming) => {
          let reply = ''
          incoming.setEncoding('utf8')
          incoming.on('data', (chunk: string) => {
            reply += chunk
            if (reply.length > MAX_REPLY_CHARS) {
              incoming.destroy(new Error('the reply is too long'))
            }
          })
          incoming.on('error', fail)
          incoming.on('end', () => {
            const status = incoming.statusCode ?? 0
            if (status >= 500) {
              fail(new Error(`HTTP ${status}`))
              return
            }
            resolve({ status, headers: incoming.headers, body: parseReply(reply) })
          })
        }
      )
      outgoing.on('timeout', () => outgoing.destroy(new Error('no answer in 30 s')))
      outgoing.on('error', fail)
      outgoing.end(text)
    })
  }
}

/** JumpServer writes "2026/05/16 16:07:07 +0800". ISO 8601 in UTC, or null when it is not a date. */
export function parseJumpServerDate(value: unknown): string | null {
  if (typeof value !== 'string' || !value) {
    return null
  }
  const parts =
    /^(\d{4})[/-](\d{2})[/-](\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d+)?\s*([+-]\d{2}):?(\d{2})?$/.exec(
      value.trim()
    )
  const date = new Date(
    parts ? `${parts[1]}-${parts[2]}-${parts[3]}T${parts[4]}${parts[5]}:${parts[6] ?? '00'}` : value
  )
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function toRecord(value: unknown): Record<string, unknown> {
  return isPlainRecord(value) ? value : {}
}

/** Secrets of two characters or fewer would blank out half of any message, and guard nothing. */
function scrubSecrets(message: string, secrets: readonly (string | null)[]): string {
  let text = message
  for (const secret of secrets) {
    if (!secret || secret.length <= 2) continue
    for (const form of [secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)]) {
      text = text.replaceAll(form, '***')
    }
  }
  return text
}

function parseReply(text: string): Record<string, unknown> {
  try {
    return toRecord(JSON.parse(text))
  } catch {
    return {}
  }
}

const isSuccess = ({ status }: Reply): boolean => status >= 200 && status < 300

function tokenOf({ body }: Reply): JumpServerToken | null {
  return typeof body.token === 'string' && body.token
    ? { token: body.token, expiresAt: parseJumpServerDate(body.date_expired) }
    : null
}

function sessionOf({ headers }: Reply): string | null {
  for (const cookie of headers['set-cookie'] ?? []) {
    const session = /^jms_sessionid=([^;]+)/.exec(cookie)?.[1]
    if (session) {
      return session
    }
  }
  return null
}

/** Quotes only JumpServer's own explanation: the rest of a reply can carry a token. */
function refusal(what: string, reply: Reply, secrets: readonly (string | null)[]): JumpServerError {
  const { msg, detail, error } = reply.body
  const reason = [msg, detail, error].find((part) => typeof part === 'string' && part)
  const suffix =
    typeof reason === 'string' ? `: ${scrubSecrets(reason, secrets).slice(0, 200)}` : ''
  return new JumpServerError('refused', `${what} (HTTP ${reply.status})${suffix}`)
}
