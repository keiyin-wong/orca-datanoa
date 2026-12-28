import type {
  ConnectionProfileInput,
  JumpServerImportNote,
  JumpServerImportResult,
} from '../../protocol'
import { createHostError, isPlainRecord } from '../worker-utils'
import { normalizeJumpServerUrl } from './account'

export const MAX_IMPORT_CHARS = 256_000
const MAX_IMPORT_CONNECTIONS = 500
const DEFAULT_PORT = { mysql: 3306, oracle: 1521 }
/** `host`, `host:port` or `host:port/service`. */
const EASY_CONNECT = /^(?:\/\/)?[A-Za-z0-9_.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9_.$#-]+)?$/
/** A TNS descriptor without quotes, paths or anything but plain names and numbers. */
const DESCRIPTOR = /^\([A-Za-z0-9_\s.$#()=,-]+\)$/
const DESCRIPTOR_FORBIDDEN = /SECURITY|WALLET|PROXY|PROGRAM|ARGV|\b(?:BEQ|IPC)\b/i

type OracleTarget = Partial<Pick<ConnectionProfileInput, 'host' | 'port' | 'database' | 'url'>>

/**
 * A connect string as the host, port and service the form shows. One that names more than that
 * (several addresses, a SID, options) stays a connect string.
 */
function oracleTarget(connectString: string): OracleTarget {
  const plain = /^(?:\/\/)?([^:/()]+)(?::(\d+))?\/(.+)$/.exec(connectString)
  if (plain) return { host: plain[1], port: Number(plain[2] || DEFAULT_PORT.oracle), database: plain[3] }
  const parts = [...connectString.matchAll(/([A-Z_]+)\s*=\s*([^()\s]+)/gi)]
  const found = new Map(parts.map((part) => [part[1].toUpperCase(), part[2]]))
  const simple = ['PROTOCOL', 'HOST', 'PORT', 'SERVICE_NAME', 'SERVER']
  const isSimple = parts.length === found.size && [...found.keys()].every((key) => simple.includes(key))
  const host = found.get('HOST')
  const database = found.get('SERVICE_NAME')
  const isDedicated = (found.get('SERVER') ?? 'DEDICATED').toUpperCase() === 'DEDICATED'
  const isTcp = (found.get('PROTOCOL') ?? 'TCP').toUpperCase() === 'TCP'
  if (!isSimple || !isDedicated || !isTcp || !host || !database) return { url: connectString, database: '' }
  return { host, port: Number(found.get('PORT') ?? DEFAULT_PORT.oracle), database }
}

export interface ImportedConnections {
  profiles: ConnectionProfileInput[]
  skipped: JumpServerImportNote[]
  leftOut: JumpServerImportNote[]
  jumpServerUrl: JumpServerImportResult['offeredBaseUrl']
}

type Entry = Record<string, unknown>

/** The first of `keys` that holds text or a number, on one line. */
function textAt(entry: Entry, ...keys: string[]): string {
  for (const key of keys) {
    const value = Object.hasOwn(entry, key) ? entry[key] : undefined
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
    if (typeof value === 'string' && value.trim()) {
      return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
    }
  }
  return ''
}

function describe(entry: Entry): string {
  const keywords = Array.isArray(entry.keywords)
    ? entry.keywords.filter((word): word is string => typeof word === 'string' && Boolean(word.trim()))
    : textAt(entry, 'keywords').split(',').filter(Boolean)
  const words = keywords.map((word) => word.trim()).join(', ')
  return [textAt(entry, 'description'), words && `Keywords: ${words}`].filter(Boolean).join(' - ')
}

function isPort(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 65535
}

/**
 * Reads the connections of an import file. Only the fields named here are used: a command, a
 * password, TLS or SSH file paths, driver options and MCP access never come from a file.
 */
export function readImportFile(text: string, existingNames: readonly string[]): ImportedConnections {
  if (text.length > MAX_IMPORT_CHARS) {
    throw createHostError('invalid_params', 'The import file is too large.')
  }
  let file: unknown
  try {
    file = JSON.parse(text)
  } catch {
    throw createHostError('invalid_params', 'The import file is not valid JSON.')
  }
  const root: Entry = Array.isArray(file) ? { connections: file } : isPlainRecord(file) ? file : {}
  const isOtherKind = root.kind !== undefined && root.kind !== 'orca-databases'
  if (isOtherKind || !Array.isArray(root.connections)) {
    throw createHostError('invalid_params', 'The import file holds no "connections" list.')
  }
  if (root.connections.length > MAX_IMPORT_CONNECTIONS) {
    throw createHostError('invalid_params', `The import file has more than ${MAX_IMPORT_CONNECTIONS} connections.`)
  }

  const taken = new Set(existingNames.map((name) => name.trim().toLowerCase()))
  const result: ImportedConnections = { profiles: [], skipped: [], leftOut: [], jumpServerUrl: null }
  root.connections.forEach((raw: unknown, index) => {
    const entry: Entry = isPlainRecord(raw) ? raw : {}
    const name = textAt(entry, 'name', 'key').slice(0, 128)
    const label = name || `#${index + 1}`
    const skip = (reason: JumpServerImportNote['reason']): void => {
      result.skipped.push({ name: label, reason })
    }
    const driver = textAt(entry, 'engine', 'driver').toLowerCase()
    if (driver !== 'mysql' && driver !== 'oracle') return skip('engine')
    if (!name) return skip('invalid')
    if (taken.has(name.toLowerCase())) return skip('exists')

    const connectString = driver === 'oracle' ? textAt(entry, 'connectString') : ''
    const host = textAt(entry, 'host')
    const oracle = connectString ? oracleTarget(connectString) : {}
    const port = oracle.port ?? Number(textAt(entry, 'port') || DEFAULT_PORT[driver])
    const isConnectStringSafe =
      !connectString ||
      EASY_CONNECT.test(connectString) ||
      (DESCRIPTOR.test(connectString) && !DESCRIPTOR_FORBIDDEN.test(connectString))
    const asset = textAt(entry, 'assetId', 'asset', 'jumperAsset', 'jumpServerAsset')
    const authType = textAt(entry, 'authType', 'login').toLowerCase()
    const isJumpServer = authType ? /^jump/.test(authType) : Boolean(asset)
    const account = textAt(entry, 'account', 'jumperAccount', 'jumpServerAccount')
    if (
      !isConnectStringSafe ||
      (!connectString && !/^[A-Za-z0-9_.:-]{1,255}$/.test(host)) ||
      !isPort(port) ||
      (isJumpServer && (!asset || !account))
    ) {
      return skip('invalid')
    }

    taken.add(name.toLowerCase())
    const description = describe(entry)
    const user = isJumpServer
      ? textAt(entry, 'inputUsername', 'jumperInputUsername')
      : textAt(entry, 'user')
    result.profiles.push({
      id: '',
      name,
      driver,
      database: textAt(entry, 'database'),
      port,
      ...(host ? { host } : {}),
      ...oracle,
      ...(user ? { user } : {}),
      ...(description ? { description } : {}),
      ...(entry.readOnly === true ? { readOnly: true } : {}),
      ...(isJumpServer
        ? { loginType: 'jumpserver' as const, jumpServerAsset: asset, jumpServerAccount: account }
        : {}),
    })
    if (entry.command || authType === 'command') result.leftOut.push({ name, reason: 'command' })
    if (['password', 'inputSecret', 'jumperInputSecret'].some((key) => entry[key])) {
      result.leftOut.push({ name, reason: 'secret' })
    }
  })

  try {
    result.jumpServerUrl =
      normalizeJumpServerUrl(textAt(root, 'jumpServerUrl', 'jumperBaseUrl', 'baseUrl')) || null
  } catch {
    // An address that could never be used is not offered
  }
  return result
}
