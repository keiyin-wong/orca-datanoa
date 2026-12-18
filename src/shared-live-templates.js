// Pure worker-safe Live Templates core: built-in catalog, validation, dialect specificity,
// DataGrip/CM6 snippet compiler, credential scan normalizer, and SQL context lexer.
// MUST remain free of CodeMirror, DOM, i18n, and Node.js built-ins.

import {
  advanceMongoJsToken,
  getDialectLexerRules,
  isDashLineCommentStart,
  isPostgresEscapeStringStart,
  matchDollarQuoteTag,
  matchMysqlExecCommentPrefix,
  scanBlockCommentWithState,
  scanBracketIdentEnd,
  scanLineCommentEnd,
  scanOracleQuoteEnd,
  scanQuotedSegmentEnd,
} from './shared-sql-core.js'

export const LIVE_TEMPLATE_ABBR_MAX = 48
export const LIVE_TEMPLATE_DESC_MAX = 160
export const LIVE_TEMPLATE_GROUP_MAX = 48
export const LIVE_TEMPLATE_BODY_MAX = 16000
export const MAX_CUSTOM_LIVE_TEMPLATES = 200

const VALID_ABBR_RE = /^[A-Za-z0-9_$][A-Za-z0-9_$-]{0,47}$/
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/

const ALL_DRIVERS = Object.freeze([
  'sqlite',
  'postgres',
  'mysql',
  'mariadb',
  'cockroachdb',
  'clickhouse',
  'redis',
  'libsql',
  'd1',
  'mssql',
  'oracle',
  'mongodb',
])

const VALID_DIALECT_SCOPES = new Set(['all', 'sql', ...ALL_DRIVERS])
const NON_SQL_ENGINES = new Set(['mongodb', 'redis', 'elasticsearch', 'neo4j'])

const DIALECT_ALIASES = Object.freeze(
  Object.assign(Object.create(null), {
    sqlserver: 'mssql',
    tsql: 'mssql',
    't-sql': 'mssql',
    postgresql: 'postgres',
    pg: 'postgres',
    oracledb: 'oracle',
    plsql: 'oracle',
    mongo: 'mongodb',
    mql: 'mongodb',
    sqlite3: 'sqlite',
    cockroach: 'cockroachdb',
  })
)

const DYNAMIC_MACROS = new Set([
  'DATE',
  'TIME',
  'DATETIME',
  'UUID',
  'SELECTION',
  'SCHEMA',
  'TABLE',
])

function freezeTemplateEntry(entry) {
  return Object.freeze({
    ...entry,
    dialects: Object.freeze([...entry.dialects]),
  })
}

export const BUILTIN_LIVE_TEMPLATES = Object.freeze(
  [
    // Generic SQL (13)
    {
      id: 'builtin.sql.sel',
      abbreviation: 'sel',
      description: 'Select all columns from a table',
      body: 'SELECT * FROM ${1:table_name}${0};',
      dialects: ['sql'],
      group: 'Queries',
      enabled: true,
      builtIn: true,
      isModified: false,
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'builtin.sql.selw',
      abbreviation: 'selw',
      description: 'Select rows with a WHERE condition',
      body: 'SELECT ${1:*}\nFROM ${2:table_name}\nWHERE ${3:condition}${0};',
      dialects: ['sql'],
      group: 'Queries',
      enabled: true,
      builtIn: true,
      isModified: false,
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'builtin.sql.selo',
      abbreviation: 'selo',
      description: 'Select rows ordered with LIMIT',
      body: 'SELECT ${1:*}\nFROM ${2:table_name}\nORDER BY ${3:id} ${4:DESC}\nLIMIT ${5:100}${0};',
      dialects: ['sql'],
      group: 'Queries',
      enabled: true,
      builtIn: true,
      isModified: false,
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'builtin.sql.selc',
      abbreviation: 'selc',
      description: 'Count matching rows in a table',
      body: 'SELECT COUNT(*) AS ${1:row_count}\nFROM ${2:table_name}\nWHERE ${3:1 = 1}${0};',
      dialects: ['sql'],
      group: 'Queries',
      enabled: true,
      builtIn: true,
      isModified: false,
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'builtin.sql.selg',
      abbreviation: 'selg',
      description: 'Group by column and count rows',
      body: 'SELECT ${1:column_name}, COUNT(*) AS ${2:row_count}\nFROM ${3:table_name}\nGROUP BY ${1:column_name}\nORDER BY ${2:row_count} DESC${0};',
      dialects: ['sql'],
      group: 'Queries',
      enabled: true,
      builtIn: true,
      isModified: false,
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'builtin.sql.ins',
      abbreviation: 'ins',
      description: 'Insert a row into a table',
      body: 'INSERT INTO ${1:table_name} (${2:col1, col2})\nVALUES (${3:val1, val2})${0};',
      dialects: ['sql'],
      group: 'DML',
      enabled: true,
      builtIn: true,
      isModified: false,
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'builtin.sql.upd',
      abbreviation: 'upd',
      description: 'Update rows matching a condition',
      body: 'UPDATE ${1:table_name}\nSET ${2:column_name} = ${3:value}\nWHERE ${4:id = 1}${0};',
      dialects: ['sql'],
      group: 'DML',
      enabled: true,
      builtIn: true,
      isModified: false,
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'builtin.sql.del',
      abbreviation: 'del',
      description: 'Delete rows matching a condition',
      body: 'DELETE FROM ${1:table_name}\nWHERE ${2:id = 1}${0};',
      dialects: ['sql'],
      group: 'DML',
      enabled: true,
      builtIn: true,
      isModified: false,
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'builtin.sql.cte',
      abbreviation: 'cte',
      description: 'Common Table Expression (WITH)',
      body: 'WITH ${1:cte_name} AS (\n  SELECT ${2:*}\n  FROM ${3:table_name}\n  WHERE ${4:1 = 1}\n)\nSELECT *\nFROM ${1:cte_name}${0};',
      dialects: ['sql'],
      group: 'Queries',
      enabled: true,
      builtIn: true,
      isModified: false,
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'builtin.sql.join',
      abbreviation: 'join',
      description: 'Select with INNER JOIN',
      body: 'SELECT ${1:a.*}, ${2:b.*}\nFROM ${3:table_a} ${4:a}\nINNER JOIN ${5:table_b} ${6:b} ON ${6:b}.${7:a_id} = ${4:a}.${8:id}${0};',
      dialects: ['sql'],
      group: 'Joins',
      enabled: true,
      builtIn: true,
      isModified: false,
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'builtin.sql.ljoin',
      abbreviation: 'ljoin',
      description: 'Select with LEFT JOIN',
      body: 'SELECT ${1:a.*}, ${2:b.*}\nFROM ${3:table_a} ${4:a}\nLEFT JOIN ${5:table_b} ${6:b} ON ${6:b}.${7:a_id} = ${4:a}.${8:id}${0};',
      dialects: ['sql'],
      group: 'Joins',
      enabled: true,
      builtIn: true,
      isModified: false,
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'builtin.sql.ctbl',
      abbreviation: 'ctbl',
      description: 'Create a new table',
      body: 'CREATE TABLE ${1:table_name} (\n  ${2:id} ${3:INTEGER} PRIMARY KEY,\n  ${4:name} ${5:VARCHAR(255)} NOT NULL${0}\n);',
      dialects: ['sql'],
      group: 'DDL',
      enabled: true,
      builtIn: true,
      isModified: false,
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'builtin.sql.cidx',
      abbreviation: 'cidx',
      description: 'Create an index on a table',
      body: 'CREATE INDEX ${1:idx_table_col} ON ${2:table_name} (${3:column_name})${0};',
      dialects: ['sql'],
      group: 'DDL',
      enabled: true,
      builtIn: true,
      isModified: false,
      createdAt: 0,
      updatedAt: 0,
    },
    // MSSQL (5)
    {
      id: 'builtin.mssql.top',
      abbreviation: 'top',
      description: 'T-SQL SELECT TOP (N) rows',
      body: 'SELECT TOP (${1:100}) ${2:*} FROM ${3:dbo}.${4:table_name}${0};',
      dialects: ['mssql'],
      group: 'T-SQL',
      enabled: true,
      builtIn: true,
      isModified: false,
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'builtin.mssql.selo',
      abbreviation: 'selo',
      description: 'T-SQL SELECT TOP (100) ordered',
      body: 'SELECT TOP (${1:100}) ${2:*}\nFROM ${3:dbo}.${4:table_name}\nORDER BY ${5:id} ${6:DESC}${0};',
      dialects: ['mssql'],
      group: 'T-SQL',
      enabled: true,
      builtIn: true,
      isModified: false,
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'builtin.mssql.pag',
      abbreviation: 'pag',
      description: 'T-SQL OFFSET ... FETCH NEXT paging',
      body: 'SELECT ${1:*}\nFROM ${2:dbo}.${3:table_name}\nORDER BY ${4:id} ${5:ASC}\nOFFSET ${6:0} ROWS FETCH NEXT ${7:50} ROWS ONLY${0};',
      dialects: ['mssql'],
      group: 'T-SQL',
      enabled: true,
      builtIn: true,
      isModified: false,
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'builtin.mssql.nolock',
      abbreviation: 'nolock',
      description: 'T-SQL WITH (NOLOCK) table hint',
      body: 'WITH (NOLOCK)${0}',
      dialects: ['mssql'],
      group: 'T-SQL',
      enabled: true,
      builtIn: true,
      isModified: false,
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'builtin.mssql.tryc',
      abbreviation: 'tryc',
      description: 'T-SQL TRY/CATCH transaction block',
      body: 'BEGIN TRY\n  BEGIN TRAN;\n  ${1:-- SQL statements}\n  COMMIT TRAN;\nEND TRY\nBEGIN CATCH\n  IF @@TRANCOUNT > 0 ROLLBACK TRAN;\n  THROW;\nEND CATCH${0}',
      dialects: ['mssql'],
      group: 'T-SQL',
      enabled: true,
      builtIn: true,
      isModified: false,
      createdAt: 0,
      updatedAt: 0,
    },
    // Oracle (1)
    {
      id: 'builtin.oracle.selor',
      abbreviation: 'selor',
      description: 'Oracle ordered FETCH FIRST rows',
      body: 'SELECT ${1:*}\nFROM ${2:table_name}\nORDER BY ${3:id} ${4:DESC}\nFETCH FIRST ${5:100} ROWS ONLY${0};',
      dialects: ['oracle'],
      group: 'Oracle',
      enabled: true,
      builtIn: true,
      isModified: false,
      createdAt: 0,
      updatedAt: 0,
    },
    // MongoDB (2)
    {
      id: 'builtin.mongodb.mfi',
      abbreviation: 'mfi',
      description: 'MongoDB find documents with limit',
      body: "db.getCollection('${1:collection}').find({ ${2:field}: ${3:value} }).limit(${4:50})${0}",
      dialects: ['mongodb'],
      group: 'MongoDB',
      enabled: true,
      builtIn: true,
      isModified: false,
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'builtin.mongodb.magg',
      abbreviation: 'magg',
      description: 'MongoDB aggregation pipeline',
      body: "db.getCollection('${1:collection}').aggregate([\n  { $match: { ${2:field}: ${3:value} } },\n  { $group: { _id: '$${4:group_field}', count: { $sum: 1 } } },\n  { $sort: { count: -1 } },\n  { $limit: ${5:50} }\n])${0}",
      dialects: ['mongodb'],
      group: 'MongoDB',
      enabled: true,
      builtIn: true,
      isModified: false,
      createdAt: 0,
      updatedAt: 0,
    },
    // Redis (1)
    {
      id: 'builtin.redis.rscan',
      abbreviation: 'rscan',
      description: 'Redis cursor-based key scan',
      body: 'SCAN ${1:0} MATCH ${2:*} COUNT ${3:100}${0}',
      dialects: ['redis'],
      group: 'Redis',
      enabled: true,
      builtIn: true,
      isModified: false,
      createdAt: 0,
      updatedAt: 0,
    },
  ].map(freezeTemplateEntry)
)

const BUILTIN_BY_ID = new Map(BUILTIN_LIVE_TEMPLATES.map((entry) => [entry.id, entry]))

function normalizeDialectToken(raw) {
  if (typeof raw !== 'string') return ''
  const lower = raw.trim().toLowerCase()
  if (!lower) return ''
  return Object.hasOwn(DIALECT_ALIASES, lower) ? DIALECT_ALIASES[lower] : lower
}

export function validateLiveTemplateAbbreviation(raw) {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return {
      ok: false,
      reasonKey: 'shared.liveTemplates.validation.abbrEmpty',
      reason: 'Abbreviation is required',
    }
  }
  if (CONTROL_CHAR_RE.test(raw)) {
    return {
      ok: false,
      reasonKey: 'shared.liveTemplates.validation.abbrControlChars',
      reason: 'Abbreviation cannot contain control characters',
    }
  }
  if (/\s/.test(raw)) {
    return {
      ok: false,
      reasonKey: 'shared.liveTemplates.validation.abbrWhitespace',
      reason: 'Abbreviation cannot contain whitespace',
    }
  }
  if (raw.length > LIVE_TEMPLATE_ABBR_MAX) {
    return {
      ok: false,
      reasonKey: 'shared.liveTemplates.validation.abbrTooLong',
      reason: `Abbreviation must be ${LIVE_TEMPLATE_ABBR_MAX} characters or fewer`,
    }
  }
  if (raw.includes('--')) {
    return {
      ok: false,
      reasonKey: 'shared.liveTemplates.validation.abbrDoubleDash',
      reason: 'Abbreviation cannot contain "--"',
    }
  }
  if (raw.endsWith('-')) {
    return {
      ok: false,
      reasonKey: 'shared.liveTemplates.validation.abbrTrailingDash',
      reason: 'Abbreviation cannot end with "-"',
    }
  }
  if (!VALID_ABBR_RE.test(raw)) {
    return {
      ok: false,
      reasonKey: 'shared.liveTemplates.validation.abbrInvalidChars',
      reason:
        'Abbreviation may only use letters, numbers, "_", "$", or "-" and cannot start with "-"',
    }
  }
  return { ok: true, value: raw }
}

export function normalizeLiveTemplateDialects(raw) {
  const inputList = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : []
  const seen = new Set()
  const out = []

  for (const item of inputList) {
    const token = normalizeDialectToken(item)
    if (!token || !VALID_DIALECT_SCOPES.has(token)) continue
    if (token === 'all') {
      return ['all']
    }
    if (!seen.has(token)) {
      seen.add(token)
      out.push(token)
    }
  }

  return out.length > 0 ? out : ['sql']
}

export function matchesLiveTemplateDialect(dialects, activeDialect) {
  if (!Array.isArray(dialects) || dialects.length === 0) {
    return { matched: false, specificity: 0 }
  }
  const active = normalizeDialectToken(activeDialect)
  let best = 0

  for (const rawScope of dialects) {
    const scope = normalizeDialectToken(rawScope)
    if (!scope || !VALID_DIALECT_SCOPES.has(scope)) continue
    if (active && scope === active && scope !== 'all' && scope !== 'sql') {
      best = Math.max(best, 3)
    } else if (scope === 'sql' && active && !NON_SQL_ENGINES.has(active)) {
      best = Math.max(best, 2)
    } else if (scope === 'all') {
      best = Math.max(best, 1)
    }
  }

  return best > 0 ? { matched: true, specificity: best } : { matched: false, specificity: 0 }
}

function sameStringArray(a, b) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function normalizeStoredCustomEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (!id || BUILTIN_BY_ID.has(id)) return null
  const abbrCheck = validateLiveTemplateAbbreviation(raw.abbreviation)
  if (!abbrCheck.ok) return null
  if (typeof raw.body !== 'string' || raw.body.length === 0 || raw.body.length > LIVE_TEMPLATE_BODY_MAX) {
    return null
  }
  const description =
    typeof raw.description === 'string' ? raw.description.slice(0, LIVE_TEMPLATE_DESC_MAX) : ''
  const group = typeof raw.group === 'string' ? raw.group.slice(0, LIVE_TEMPLATE_GROUP_MAX) : undefined
  const dialects = normalizeLiveTemplateDialects(raw.dialects)
  const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : true
  const createdAt = typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : 0
  const updatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt

  return {
    id,
    abbreviation: abbrCheck.value,
    description,
    body: raw.body,
    dialects,
    ...(group ? { group } : {}),
    enabled,
    builtIn: false,
    isModified: false,
    createdAt,
    updatedAt,
  }
}

export function resolveEffectiveLiveTemplates(stored) {
  const overrides =
    stored && typeof stored === 'object' && stored.builtInOverrides && typeof stored.builtInOverrides === 'object'
      ? stored.builtInOverrides
      : null

  const resolved = []
  for (const builtin of BUILTIN_LIVE_TEMPLATES) {
    const ov = overrides && Object.hasOwn(overrides, builtin.id) ? overrides[builtin.id] : null
    if (!ov || typeof ov !== 'object' || Array.isArray(ov)) {
      resolved.push({
        ...builtin,
        dialects: [...builtin.dialects],
        builtIn: true,
        isModified: false,
      })
      continue
    }

    const abbrCheck =
      typeof ov.abbreviation === 'string' ? validateLiveTemplateAbbreviation(ov.abbreviation) : null
    const abbreviation = abbrCheck && abbrCheck.ok ? abbrCheck.value : builtin.abbreviation
    const description =
      typeof ov.description === 'string'
        ? ov.description.slice(0, LIVE_TEMPLATE_DESC_MAX)
        : builtin.description
    const body =
      typeof ov.body === 'string' && ov.body.length > 0 && ov.body.length <= LIVE_TEMPLATE_BODY_MAX
        ? ov.body
        : builtin.body
    const dialects =
      ov.dialects !== undefined ? normalizeLiveTemplateDialects(ov.dialects) : [...builtin.dialects]
    const group =
      typeof ov.group === 'string'
        ? ov.group.slice(0, LIVE_TEMPLATE_GROUP_MAX) || undefined
        : builtin.group
    const enabled = typeof ov.enabled === 'boolean' ? ov.enabled : builtin.enabled
    const updatedAt =
      typeof ov.updatedAt === 'number' && Number.isFinite(ov.updatedAt)
        ? ov.updatedAt
        : builtin.updatedAt

    const isModified =
      abbreviation !== builtin.abbreviation ||
      description !== builtin.description ||
      body !== builtin.body ||
      !sameStringArray(dialects, builtin.dialects) ||
      (group ?? '') !== (builtin.group ?? '') ||
      enabled !== builtin.enabled

    resolved.push({
      id: builtin.id,
      abbreviation,
      description,
      body,
      dialects,
      ...(group ? { group } : {}),
      enabled,
      builtIn: true,
      isModified,
      createdAt: builtin.createdAt,
      updatedAt,
    })
  }

  const seenCustomIds = new Set()
  const rawCustom = stored && typeof stored === 'object' && Array.isArray(stored.custom) ? stored.custom : []
  for (const item of rawCustom) {
    const normalized = normalizeStoredCustomEntry(item)
    if (!normalized || seenCustomIds.has(normalized.id)) continue
    seenCustomIds.add(normalized.id)
    resolved.push(normalized)
  }

  return resolved
}

function doDialectScopesOverlap(dialectsA, dialectsB) {
  for (const driver of ALL_DRIVERS) {
    if (
      matchesLiveTemplateDialect(dialectsA, driver).matched &&
      matchesLiveTemplateDialect(dialectsB, driver).matched
    ) {
      return true
    }
  }
  return false
}

export function findAbbreviationConflicts(entries, candidate) {
  if (!Array.isArray(entries) || !candidate || typeof candidate !== 'object') return []
  if (candidate.enabled === false) return []
  const candAbbr =
    typeof candidate.abbreviation === 'string' ? candidate.abbreviation.trim().toLowerCase() : ''
  if (!candAbbr) return []
  const candDialects = normalizeLiveTemplateDialects(candidate.dialects)
  const candId = typeof candidate.id === 'string' ? candidate.id : ''

  const conflicts = []
  for (const entry of entries) {
    if (!entry || entry.enabled === false) continue
    if (candId && entry.id === candId) continue
    if (typeof entry.abbreviation !== 'string' || entry.abbreviation.toLowerCase() !== candAbbr) {
      continue
    }
    if (doDialectScopesOverlap(entry.dialects, candDialects)) {
      conflicts.push(entry)
    }
  }
  return conflicts
}

function isPreferredTemplateCandidate(next, current, token) {
  if (next.specificity !== current.specificity) {
    return next.specificity > current.specificity
  }
  const nextExactCase = next.entry.abbreviation === token
  const curExactCase = current.entry.abbreviation === token
  if (nextExactCase !== curExactCase) return nextExactCase
  const nextCustom = !next.entry.builtIn
  const curCustom = !current.entry.builtIn
  if (nextCustom !== curCustom) return nextCustom
  return (next.entry.updatedAt || 0) > (current.entry.updatedAt || 0)
}

export function resolveExactLiveTemplateMatch(entries, token, activeDialect) {
  if (!Array.isArray(entries) || typeof token !== 'string') return null
  if (!token || /\s/.test(token)) return null
  const needle = token.toLowerCase()
  let best = null

  for (const entry of entries) {
    if (!entry || entry.enabled === false || typeof entry.abbreviation !== 'string') continue
    if (entry.abbreviation.toLowerCase() !== needle) continue
    const dm = matchesLiveTemplateDialect(entry.dialects, activeDialect)
    if (!dm.matched) continue
    const cand = { entry, specificity: dm.specificity }
    if (!best || isPreferredTemplateCandidate(cand, best, token)) {
      best = cand
    }
  }

  return best ? best.entry : null
}

export function matchLiveTemplatesForPrefix(
  entries,
  prefix,
  activeDialect,
  includeAllWhenEmpty = false
) {
  if (!Array.isArray(entries)) return []
  const rawPrefix = typeof prefix === 'string' ? prefix : ''
  const needle = rawPrefix.toLowerCase()
  if (!needle && !includeAllWhenEmpty) return []

  const bestByAbbr = new Map()
  for (const entry of entries) {
    if (!entry || entry.enabled === false || typeof entry.abbreviation !== 'string') continue
    const abbrLower = entry.abbreviation.toLowerCase()
    let isExact = false
    if (needle.length > 0) {
      if (abbrLower === needle) {
        isExact = true
      } else if (!abbrLower.startsWith(needle)) {
        continue
      }
    }

    const dm = matchesLiveTemplateDialect(entry.dialects, activeDialect)
    if (!dm.matched) continue

    const isDialectSpecific = dm.specificity === 3
    const boost = isExact
      ? isDialectSpecific
        ? 96
        : 92
      : isDialectSpecific
        ? 82
        : 76

    const cand = {
      entry,
      specificity: dm.specificity,
      isExact,
      boost,
    }
    const prev = bestByAbbr.get(abbrLower)
    if (!prev || isPreferredTemplateCandidate(cand, prev, rawPrefix)) {
      bestByAbbr.set(abbrLower, cand)
    }
  }

  return Array.from(bestByAbbr.values()).sort((a, b) => {
    if (b.boost !== a.boost) return b.boost - a.boost
    if (b.specificity !== a.specificity) return b.specificity - a.specificity
    if (a.isExact !== b.isExact) return a.isExact ? -1 : 1
    const cmpAbbr = a.entry.abbreviation.localeCompare(b.entry.abbreviation)
    if (cmpAbbr !== 0) return cmpAbbr
    return a.entry.id.localeCompare(b.entry.id)
  })
}

function pad2(n) {
  return String(n).padStart(2, '0')
}

function formatDateMacro(now) {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
}

function formatTimeMacro(now) {
  return `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`
}

function generateFallbackUuid() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID()
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16)
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

function escapeCmSnippetBraces(text) {
  return String(text).replace(/[{}]/g, (ch) => `\\${ch}`)
}

function sanitizeCmDefaultValue(raw) {
  return String(raw).replace(/[{}]/g, '').trim()
}

function findClosingBraceOnLine(text, openBraceIdx) {
  let i = openBraceIdx + 1
  const len = text.length
  while (i < len) {
    const ch = text[i]
    if (ch === '\n' || ch === '\r') return -1
    if (ch === '\\' && i + 1 < len && (text[i + 1] === '{' || text[i + 1] === '}')) {
      i += 2
      continue
    }
    if (ch === '}') return i
    i += 1
  }
  return -1
}

function findMaxNumberedPlaceholder(body) {
  let maxNum = 0
  let i = 0
  const len = body.length
  while (i < len) {
    if (body[i] === '\\' && i + 1 < len) {
      i += 2
      continue
    }
    if (body[i] === '$' && i + 1 < len && body[i + 1] === '{') {
      const closeIdx = findClosingBraceOnLine(body, i + 1)
      if (closeIdx > i + 1) {
        const inner = body.slice(i + 2, closeIdx)
        const numMatch = /^(\d+)(?::[\s\S]*)?$/.exec(inner)
        if (numMatch) {
          const n = Number.parseInt(numMatch[1], 10)
          if (Number.isFinite(n) && n > maxNum) maxNum = n
        }
        i = closeIdx + 1
        continue
      }
    }
    i += 1
  }
  return maxNum
}

function resolveMacroValue(name, state) {
  switch (name) {
    case 'END':
      return '${0}'
    case 'DATE':
      return formatDateMacro(state.now)
    case 'TIME':
      return formatTimeMacro(state.now)
    case 'DATETIME':
      return `${formatDateMacro(state.now)} ${formatTimeMacro(state.now)}`
    case 'UUID':
      return state.uuid()
    case 'SELECTION':
      return escapeCmSnippetBraces(state.selection)
    case 'SCHEMA': {
      if (state.schemaTabIdx === null) {
        state.schemaTabIdx = state.nextTabIdx++
      }
      const def = sanitizeCmDefaultValue(state.activeSchema) || 'schema_name'
      return `\${${state.schemaTabIdx}:${def}}`
    }
    case 'TABLE': {
      if (state.tableTabIdx === null) {
        state.tableTabIdx = state.nextTabIdx++
      }
      const def = sanitizeCmDefaultValue(state.activeTable) || 'table_name'
      return `\${${state.tableTabIdx}:${def}}`
    }
    default:
      return null
  }
}

export function compileLiveTemplateToCmSnippet(body, ctx = {}) {
  if (typeof body !== 'string' || body.length === 0) return ''
  const now =
    ctx?.now instanceof Date && !Number.isNaN(ctx.now.getTime()) ? ctx.now : new Date()
  const uuidFn = typeof ctx?.uuid === 'function' ? ctx.uuid : generateFallbackUuid
  const state = {
    now,
    uuid: uuidFn,
    selection: typeof ctx?.selection === 'string' ? ctx.selection : '',
    activeSchema: typeof ctx?.activeSchema === 'string' ? ctx.activeSchema.trim() : '',
    activeTable: typeof ctx?.activeTable === 'string' ? ctx.activeTable.trim() : '',
    nextTabIdx: findMaxNumberedPlaceholder(body) + 1,
    schemaTabIdx: null,
    tableTabIdx: null,
  }

  let out = ''
  let i = 0
  const len = body.length

  while (i < len) {
    const ch = body[i]

    if (ch === '\\' && i + 1 < len) {
      const next = body[i + 1]
      if (next === '$') {
        if (i + 2 < len && body[i + 2] === '{') {
          const closeIdx = findClosingBraceOnLine(body, i + 2)
          if (closeIdx > i + 2) {
            out += `$\\{${body.slice(i + 3, closeIdx)}\\}`
            i = closeIdx + 1
            continue
          }
          out += '$\\{'
          i += 3
          continue
        }
        out += '$'
        i += 2
        continue
      }
      if (next === '\\') {
        out += '\\\\'
        i += 2
        continue
      }
      if (next === '{' || next === '}') {
        out += `\\${next}`
        i += 2
        continue
      }
    }

    if (ch === '#' && i + 1 < len && body[i + 1] === '{') {
      const closeIdx = findClosingBraceOnLine(body, i + 1)
      if (closeIdx > i + 1) {
        out += `#\\{${body.slice(i + 2, closeIdx)}\\}`
        i = closeIdx + 1
        continue
      }
      out += '#\\{'
      i += 2
      continue
    }

    if (ch === '$' && i + 1 < len && body[i + 1] === '{') {
      const closeIdx = findClosingBraceOnLine(body, i + 1)
      if (closeIdx > i + 1) {
        const inner = body.slice(i + 2, closeIdx)
        const macroReplacement = resolveMacroValue(inner, state)
        if (macroReplacement !== null) {
          out += macroReplacement
        } else {
          out += `\${${inner}}`
        }
        i = closeIdx + 1
        continue
      }
      out += '$\\{'
      i += 2
      continue
    }

    if (ch === '$') {
      const rest = body.slice(i)
      const dollarVarMatch = /^\$([A-Z][A-Z0-9_]*)\$/.exec(rest)
      if (dollarVarMatch) {
        const varName = dollarVarMatch[1]
        const macroReplacement = resolveMacroValue(varName, state)
        if (macroReplacement !== null) {
          out += macroReplacement
        } else {
          out += `\${${varName.toLowerCase()}}`
        }
        i += dollarVarMatch[0].length
        continue
      }
    }

    out += ch
    i += 1
  }

  return out
}

export function parseLiveTemplateMeta(body) {
  const placeholders = []
  const macros = []
  if (typeof body !== 'string' || body.length === 0) {
    return { placeholders, macros }
  }

  const numberedByOrder = new Map()
  const namedVars = new Map()
  const seenMacros = new Set()
  let anonymousCount = 0
  let hasFinalCursor = false

  const recordMacro = (name) => {
    if (!seenMacros.has(name)) {
      seenMacros.add(name)
      macros.push(name)
    }
  }

  let i = 0
  const len = body.length
  while (i < len) {
    const ch = body[i]
    if (ch === '\\' && i + 1 < len) {
      i += 2
      continue
    }
    if (ch === '$' && i + 1 < len && body[i + 1] === '{') {
      const closeIdx = findClosingBraceOnLine(body, i + 1)
      if (closeIdx > i + 1) {
        const inner = body.slice(i + 2, closeIdx)
        if (inner === 'END') {
          hasFinalCursor = true
        } else if (DYNAMIC_MACROS.has(inner)) {
          recordMacro(inner)
        } else {
          const numMatch = /^(\d+)(?::([\s\S]*))?$/.exec(inner)
          if (numMatch) {
            const order = Number.parseInt(numMatch[1], 10)
            const label = (numMatch[2] ?? '').replace(/\\([{}])/g, '$1')
            if (order === 0) {
              hasFinalCursor = true
            } else {
              const existing = numberedByOrder.get(order)
              if (!existing) {
                numberedByOrder.set(order, { order, label, isFinalCursor: false })
              } else if (!existing.label && label) {
                existing.label = label
              }
            }
          } else {
            const label = inner.replace(/\\([{}])/g, '$1')
            if (label === '') {
              anonymousCount += 1
            } else {
              const key = label.toLowerCase()
              if (!namedVars.has(key)) {
                namedVars.set(key, label)
              }
            }
          }
        }
        i = closeIdx + 1
        continue
      }
    }
    if (ch === '$') {
      const match = /^\$([A-Z][A-Z0-9_]*)\$/.exec(body.slice(i))
      if (match) {
        const varName = match[1]
        if (varName === 'END') {
          hasFinalCursor = true
        } else if (DYNAMIC_MACROS.has(varName)) {
          recordMacro(varName)
        } else {
          const lower = varName.toLowerCase()
          if (!namedVars.has(lower)) {
            namedVars.set(lower, lower)
          }
        }
        i += match[0].length
        continue
      }
    }
    i += 1
  }

  const orderedNumbers = Array.from(numberedByOrder.values()).sort((a, b) => a.order - b.order)
  for (const item of orderedNumbers) {
    placeholders.push(item)
  }

  let nextNamedOrder = orderedNumbers.length > 0 ? orderedNumbers[orderedNumbers.length - 1].order + 1 : 1
  for (const label of namedVars.values()) {
    placeholders.push({ order: nextNamedOrder++, label, isFinalCursor: false })
  }
  for (let idx = 0; idx < anonymousCount; idx += 1) {
    placeholders.push({ order: nextNamedOrder++, label: '', isFinalCursor: false })
  }

  if (hasFinalCursor) {
    placeholders.push({ order: 0, label: '', isFinalCursor: true })
  }

  return { placeholders, macros }
}

export function normalizeTemplateBodyForCredentialScan(body) {
  if (typeof body !== 'string' || body.length === 0) return ''

  let out = ''
  let i = 0
  const len = body.length

  while (i < len) {
    const ch = body[i]

    if (ch === '\\' && i + 1 < len) {
      const next = body[i + 1]
      if (next === '$') {
        out += '$'
        i += 2
        continue
      }
      out += ch + next
      i += 2
      continue
    }

    if (ch === '$' && i + 1 < len && body[i + 1] === '{') {
      const closeIdx = findClosingBraceOnLine(body, i + 1)
      if (closeIdx > i + 1) {
        const inner = body.slice(i + 2, closeIdx)
        if (inner === 'END' || DYNAMIC_MACROS.has(inner)) {
          out += ':placeholder'
        } else {
          const numMatch = /^(\d+)(?::([\s\S]*))?$/.exec(inner)
          if (numMatch) {
            const def = typeof numMatch[2] === 'string' ? numMatch[2].replace(/\\([{}])/g, '$1') : ''
            out += def.trim().length > 0 ? def : ':placeholder'
          } else {
            const unwrapped = inner.replace(/\\([{}])/g, '$1')
            out += unwrapped.trim().length > 0 ? unwrapped : ':placeholder'
          }
        }
        i = closeIdx + 1
        continue
      }
    }

    if (ch === '$') {
      const match = /^\$([A-Z][A-Z0-9_]*)\$/.exec(body.slice(i))
      if (match) {
        out += ':placeholder'
        i += match[0].length
        continue
      }
    }

    out += ch
    i += 1
  }

  return out
}

function scanMongoPrefixState(prefix) {
  const len = prefix.length
  let i = 0
  let prevKind = 'start'
  while (i < len) {
    const tok = advanceMongoJsToken(prefix, i, prevKind)
    if (tok.end >= len) {
      if (tok.kind === 'comment') {
        if (prefix[i] === '/' && prefix[i + 1] === '/') {
          return prefix[len - 1] !== '\n' && prefix[len - 1] !== '\r' ? 'comment' : 'normal'
        }
        if (prefix[i] === '/' && prefix[i + 1] === '*') {
          return prefix.slice(i + 2).endsWith('*/') ? 'normal' : 'comment'
        }
      }
      if (tok.kind === 'string') {
        const quoteChar = prefix[i]
        const body = prefix.slice(i + 1)
        if (body.length === 0 || body[body.length - 1] !== quoteChar) {
          return 'string'
        }
        let bsCount = 0
        for (let k = body.length - 2; k >= 0 && body[k] === '\\'; k -= 1) {
          bsCount += 1
        }
        if (bsCount % 2 === 1) return 'string'
      }
      return 'normal'
    }
    prevKind = tok.nextPrevKind
    i = tok.end
  }
  return 'normal'
}

function scanSqlPrefixLexicalState(prefix, dialect) {
  const normalizedDialect = normalizeDialectToken(dialect)
  if (normalizedDialect === 'mongodb') {
    return scanMongoPrefixState(prefix)
  }

  const hasExplicitDialect = Boolean(normalizedDialect && normalizedDialect !== 'sql')
  const rules = getDialectLexerRules(hasExplicitDialect ? normalizedDialect : undefined)
  const allowDollar = rules.dollarQuoting || !hasExplicitDialect
  const allowTaggedDollar = rules.dollarQuoting ? rules.dollarQuotingMode === 'tagged' : false
  const allowOracleQ = rules.oracleQQuote || !hasExplicitDialect

  let i = 0
  const len = prefix.length
  while (i < len) {
    const ch = prefix[i]
    const next = prefix[i + 1]

    if (isDashLineCommentStart(prefix, i, hasExplicitDialect ? normalizedDialect : undefined)) {
      const end = scanLineCommentEnd(prefix, i, rules.lineCommentStopsAtCr)
      if (
        end >= len &&
        prefix[len - 1] !== '\n' &&
        (!rules.lineCommentStopsAtCr || prefix[len - 1] !== '\r')
      ) {
        return 'comment'
      }
      i = end
      continue
    }

    if (rules.lineCommentSlash && ch === '/' && next === '/') {
      const end = scanLineCommentEnd(prefix, i, rules.lineCommentStopsAtCr)
      if (
        end >= len &&
        prefix[len - 1] !== '\n' &&
        (!rules.lineCommentStopsAtCr || prefix[len - 1] !== '\r')
      ) {
        return 'comment'
      }
      i = end
      continue
    }

    const isHashComment =
      rules.lineCommentHash ||
      (!hasExplicitDialect && ch === '#' && (i + 1 >= len || /\s/.test(prefix[i + 1])))
    if (isHashComment && ch === '#') {
      const end = scanLineCommentEnd(prefix, i - 1, rules.lineCommentStopsAtCr)
      if (
        end >= len &&
        prefix[len - 1] !== '\n' &&
        (!rules.lineCommentStopsAtCr || prefix[len - 1] !== '\r')
      ) {
        return 'comment'
      }
      i = end
      continue
    }

    if (ch === '/' && next === '*') {
      const execLen = matchMysqlExecCommentPrefix(prefix, i, normalizedDialect)
      if (execLen > 0) {
        i += execLen
        continue
      }
      const block = scanBlockCommentWithState(prefix, i, rules.nestedBlockComments)
      if (!block.closed) return 'comment'
      i = block.end
      continue
    }

    if (allowOracleQ) {
      const oq = scanOracleQuoteEnd(prefix, i, 'oracle')
      if (oq) {
        if (!oq.closed) return 'string'
        i = oq.end
        continue
      }
    }

    if (allowDollar && ch === '$') {
      const tag = matchDollarQuoteTag(prefix, i, allowTaggedDollar)
      if (tag) {
        const closeAt = prefix.indexOf(tag, i + tag.length)
        if (closeAt === -1) return 'string'
        i = closeAt + tag.length
        continue
      }
    }

    if (isPostgresEscapeStringStart(prefix, i, normalizedDialect)) {
      const seg = scanQuotedSegmentEnd(prefix, i + 1, "'", true)
      if (!seg.closed) return 'string'
      i = seg.end
      continue
    }

    if (ch === "'") {
      const seg = scanQuotedSegmentEnd(prefix, i, "'", rules.backslashEscapesSingleQuote)
      if (!seg.closed) return 'string'
      i = seg.end
      continue
    }

    if (ch === '"' && rules.doubleQuoteIdentifiers) {
      const seg = scanQuotedSegmentEnd(prefix, i, '"', rules.backslashEscapesDoubleQuote)
      if (!seg.closed) return 'ident'
      i = seg.end
      continue
    }

    if (ch === '`' && rules.backtickIdentifiers) {
      const seg = scanQuotedSegmentEnd(prefix, i, '`', false)
      if (!seg.closed) return 'ident'
      i = seg.end
      continue
    }

    if (ch === '[' && rules.bracketIdentifiers !== 'none') {
      const seg = scanBracketIdentEnd(prefix, i, rules.bracketIdentifiers === 'doubling')
      if (!seg.closed) return 'ident'
      i = seg.end
      continue
    }

    i += 1
  }

  return 'normal'
}

export function isCursorInsideSqlCommentOrString(docText, pos, dialect) {
  if (typeof docText !== 'string' || docText.length === 0) return false
  const safePos = Math.max(
    0,
    Math.min(docText.length, typeof pos === 'number' && Number.isFinite(pos) ? Math.trunc(pos) : 0)
  )
  if (safePos === 0) return false
  const state = scanSqlPrefixLexicalState(docText.slice(0, safePos), dialect)
  return state === 'comment' || state === 'string'
}

export function extractLiveTemplateTokenAtCursor(docText, pos, dialect) {
  if (typeof docText !== 'string' || docText.length === 0) return null
  const safePos = Math.max(
    0,
    Math.min(docText.length, typeof pos === 'number' && Number.isFinite(pos) ? Math.trunc(pos) : 0)
  )
  if (safePos === 0) return null

  if (safePos < docText.length && /[A-Za-z0-9_]/.test(docText[safePos])) {
    return null
  }

  const prefix = docText.slice(0, safePos)
  const lexState = scanSqlPrefixLexicalState(prefix, dialect)
  if (lexState !== 'normal') {
    return null
  }

  const match = /([A-Za-z0-9_$][A-Za-z0-9_$-]*)$/.exec(prefix)
  if (!match) return null

  const token = match[1]
  const from = safePos - token.length
  if (from > 0) {
    const prev = prefix[from - 1]
    if (prev === '.' || prev === '@' || prev === ':' || prev === '#') {
      return null
    }
  }

  return { from, to: safePos, token }
}
