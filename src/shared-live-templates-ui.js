// src/shared-live-templates-ui.js
// Shared Live Templates settings & editor modal for Fullscreen Studio and Docked Side Panel.
// Pure Browser/Studio ESM: zero Node built-ins, zero .ts imports, DOM built via createElement + textContent.

import {
  LIVE_TEMPLATE_ABBR_MAX,
  LIVE_TEMPLATE_BODY_MAX,
  LIVE_TEMPLATE_DESC_MAX,
  LIVE_TEMPLATE_GROUP_MAX,
  findAbbreviationConflicts,
  matchesLiveTemplateDialect,
  normalizeLiveTemplateDialects,
  parseLiveTemplateMeta,
  validateLiveTemplateAbbreviation,
} from './shared-live-templates.js'
import { saveOrcaSettingsPatch } from './shared-ai-ui.js'
import { formatNumber, t, tp } from './shared-i18n.js'

const STYLE_ELEMENT_ID = 'datanoa-live-templates-modal-styles'
const CONFIRM_TIMEOUT_MS = 4000
const EXPORT_FILENAME = 'datanoa-live-templates.json'
const FOCUSABLE_SELECTOR =
  'button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

const DRIVER_OPTIONS = Object.freeze([
  Object.freeze({ id: 'sqlite', label: 'SQLite' }),
  Object.freeze({ id: 'postgres', label: 'PostgreSQL' }),
  Object.freeze({ id: 'mysql', label: 'MySQL' }),
  Object.freeze({ id: 'mariadb', label: 'MariaDB' }),
  Object.freeze({ id: 'cockroachdb', label: 'CockroachDB' }),
  Object.freeze({ id: 'clickhouse', label: 'ClickHouse' }),
  Object.freeze({ id: 'mssql', label: 'SQL Server' }),
  Object.freeze({ id: 'oracle', label: 'Oracle' }),
  Object.freeze({ id: 'libsql', label: 'libSQL' }),
  Object.freeze({ id: 'd1', label: 'Cloudflare D1' }),
  Object.freeze({ id: 'mongodb', label: 'MongoDB' }),
  Object.freeze({ id: 'redis', label: 'Redis' }),
])

const DRIVER_LABEL_BY_ID = Object.freeze(
  Object.fromEntries(DRIVER_OPTIONS.map((item) => [item.id, item.label]))
)

const TOKEN_CHIPS = Object.freeze([
  '${1:placeholder}',
  '$END$',
  '$TABLE$',
  '$SCHEMA$',
  '$DATE$',
  '$UUID$',
])

const SQL_KEYWORDS = new Set([
  'SELECT',
  'FROM',
  'WHERE',
  'INSERT',
  'INTO',
  'VALUES',
  'UPDATE',
  'SET',
  'DELETE',
  'JOIN',
  'LEFT',
  'RIGHT',
  'INNER',
  'OUTER',
  'CROSS',
  'FULL',
  'ON',
  'AS',
  'AND',
  'OR',
  'NOT',
  'IN',
  'IS',
  'NULL',
  'LIKE',
  'BETWEEN',
  'EXISTS',
  'CASE',
  'WHEN',
  'THEN',
  'ELSE',
  'END',
  'GROUP',
  'BY',
  'ORDER',
  'HAVING',
  'LIMIT',
  'OFFSET',
  'FETCH',
  'NEXT',
  'ROWS',
  'ONLY',
  'TOP',
  'DISTINCT',
  'WITH',
  'RECURSIVE',
  'UNION',
  'ALL',
  'CREATE',
  'ALTER',
  'DROP',
  'TABLE',
  'INDEX',
  'VIEW',
  'PRIMARY',
  'KEY',
  'FOREIGN',
  'REFERENCES',
  'DEFAULT',
  'UNIQUE',
  'BEGIN',
  'TRY',
  'CATCH',
  'COMMIT',
  'ROLLBACK',
  'TRANSACTION',
  'TRAN',
  'DECLARE',
  'ASC',
  'DESC',
  'COUNT',
  'SUM',
  'AVG',
  'MIN',
  'MAX',
  'COALESCE',
  'CAST',
  'CONVERT',
  'NOLOCK',
  'ROWNUM',
  'RETURNING',
  'CONFLICT',
  'DO',
  'NOTHING',
])

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

let modalIdSeq = 0

function describeError(err) {
  if (err instanceof Error && err.message) return err.message
  if (typeof err === 'string' && err) return err
  return t('common.error')
}

function isElementVisible(el, stopAt) {
  let cur = el
  while (cur && cur !== stopAt) {
    if (cur.hidden) return false
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const style = window.getComputedStyle(cur)
      if (style.display === 'none' || style.visibility === 'hidden') return false
    } else if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) {
      return false
    }
    cur = cur.parentElement
  }
  return true
}

function sanitizeJsonValue(value, depth = 0) {
  if (depth > 8 || value === null || value === undefined) return value
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJsonValue(item, depth + 1))
  }
  if (typeof value === 'object') {
    const out = Object.create(null)
    for (const [k, v] of Object.entries(value)) {
      if (DANGEROUS_KEYS.has(k)) continue
      out[k] = sanitizeJsonValue(v, depth + 1)
    }
    return out
  }
  return value
}

function parseImportJson(rawText) {
  let parsed
  try {
    parsed = JSON.parse(String(rawText ?? ''))
  } catch {
    return null
  }
  const clean = sanitizeJsonValue(parsed)
  if (Array.isArray(clean)) return clean
  if (clean && typeof clean === 'object' && Array.isArray(clean.templates)) {
    return clean.templates
  }
  return null
}

function tokenizePreviewBody(body) {
  const tokens = []
  const src = String(body ?? '')
  const len = src.length
  let i = 0

  const push = (type, text) => {
    if (!text) return
    const prev = tokens[tokens.length - 1]
    if (prev && prev.type === type) {
      prev.text += text
    } else {
      tokens.push({ type, text })
    }
  }

  while (i < len) {
    const ch = src[i]
    const next = src[i + 1]

    // Line comments: -- or #
    if ((ch === '-' && next === '-') || (ch === '#' && (i === 0 || /\s/.test(src[i - 1])))) {
      let end = src.indexOf('\n', i)
      if (end < 0) end = len
      push('comment', src.slice(i, end))
      i = end
      continue
    }

    // Block comments: /* ... */
    if (ch === '/' && next === '*') {
      const close = src.indexOf('*/', i + 2)
      const end = close < 0 ? len : close + 2
      push('comment', src.slice(i, end))
      i = end
      continue
    }

    // Single- or double-quoted strings (keeping embedded placeholders visible inside strings)
    if (ch === "'" || ch === '"') {
      const quote = ch
      let j = i + 1
      while (j < len) {
        if (src[j] === '\\' && j + 1 < len) {
          j += 2
          continue
        }
        if (src[j] === quote) {
          if (src[j + 1] === quote) {
            j += 2
            continue
          }
          j += 1
          break
        }
        j += 1
      }
      push('string', src.slice(i, j))
      i = j
      continue
    }

    // Live template placeholders: ${...} or $VAR$
    if (ch === '$' && next === '{') {
      const lineEnd = src.indexOf('\n', i + 2)
      const searchLimit = lineEnd < 0 ? len : lineEnd
      let j = i + 2
      let closed = -1
      while (j < searchLimit) {
        if (src[j] === '\\' && j + 1 < searchLimit) {
          j += 2
          continue
        }
        if (src[j] === '}') {
          closed = j
          break
        }
        j += 1
      }
      if (closed > i + 1) {
        push('placeholder', src.slice(i, closed + 1))
        i = closed + 1
        continue
      }
    }

    if (ch === '$') {
      const varMatch = /^\$[A-Z][A-Z0-9_]*\$/.exec(src.slice(i))
      if (varMatch) {
        push('placeholder', varMatch[0])
        i += varMatch[0].length
        continue
      }
    }

    // Numbers
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_$]/.test(src[i - 1]))) {
      let j = i + 1
      while (j < len && /[0-9._]/.test(src[j])) j += 1
      push('number', src.slice(i, j))
      i = j
      continue
    }

    // Words / SQL keywords
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1
      while (j < len && /[A-Za-z0-9_]/.test(src[j])) j += 1
      const word = src.slice(i, j)
      if (SQL_KEYWORDS.has(word.toUpperCase())) {
        push('kw', word)
      } else {
        push('plain', word)
      }
      i = j
      continue
    }

    push('plain', ch)
    i += 1
  }

  return tokens
}

function renderHighlightedSql(container, body) {
  container.textContent = ''
  const tokens = tokenizePreviewBody(body)
  for (const tok of tokens) {
    if (tok.type === 'plain') {
      container.appendChild(document.createTextNode(tok.text))
      continue
    }
    const span = document.createElement('span')
    span.className = `datanoa-lt-tok-${tok.type}`
    span.textContent = tok.text
    container.appendChild(span)
  }
}

function ensureStylesInjected() {
  if (typeof document === 'undefined' || !document.head) return
  if (typeof document.getElementById === 'function' && document.getElementById(STYLE_ELEMENT_ID)) {
    return
  }
  const style = document.createElement('style')
  style.id = STYLE_ELEMENT_ID
  style.textContent = `
.datanoa-lt-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147482000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(0, 0, 0, 0.56);
  backdrop-filter: blur(2px);
  font-family: var(--ui-font, var(--sans, var(--orca-font-sans, system-ui, -apple-system, sans-serif)));
  color: var(--text, var(--t1, var(--fg, var(--orca-foreground, #e6e6e6))));
}

.datanoa-lt-modal {
  width: min(900px, 94vw);
  max-width: min(900px, 94vw);
  height: min(680px, 88vh);
  max-height: 88vh;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border-strong, var(--border-hi, var(--border, var(--orca-border, rgba(148, 163, 184, 0.28)))));
  border-radius: var(--radius, 6px);
  background: var(--popover, var(--orca-popover, var(--bg, #14181f)));
  color: var(--text, var(--t1, var(--fg, var(--orca-foreground, #e6e6e6))));
  box-shadow: var(--menu-shadow, 0 10px 28px rgba(0, 0, 0, 0.56));
  font-family: var(--ui-font, var(--sans, var(--orca-font-sans, system-ui, -apple-system, sans-serif)));
  font-size: 12.5px;
  line-height: 1.45;
  overflow: hidden;
  box-sizing: border-box;
}

.datanoa-lt-modal *,
.datanoa-lt-modal *::before,
.datanoa-lt-modal *::after {
  box-sizing: border-box;
}

.datanoa-lt-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  background: var(--surface, var(--card, color-mix(in srgb, var(--text, var(--t1, #e6e6e6)) 2.5%, var(--bg, #000000))));
  border-bottom: 1px solid var(--border, var(--orca-border, rgba(148, 163, 184, 0.2)));
  flex-shrink: 0;
}

.datanoa-lt-head-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.datanoa-lt-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text, var(--t1, #e6e6e6));
  white-space: nowrap;
}

.datanoa-lt-count {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  border-radius: 4px;
  border: 1px solid var(--border, var(--orca-border, rgba(148, 163, 184, 0.22)));
  background: var(--raised, var(--card, rgba(255, 255, 255, 0.06)));
  color: var(--muted, var(--t2, #9aa4b2));
  font-family: var(--mono-font, var(--mono, var(--orca-font-mono, ui-monospace, monospace)));
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}

.datanoa-lt-head-actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 4px;
}

.datanoa-lt-head-divider {
  width: 1px;
  height: 16px;
  margin: 0 4px;
  background: var(--border, var(--orca-border, rgba(148, 163, 184, 0.2)));
}

.datanoa-lt-settings {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 16px;
  padding: 8px 16px;
  background: var(--surface, var(--card, rgba(255, 255, 255, 0.02)));
  border-bottom: 1px solid var(--border, var(--orca-border, rgba(148, 163, 184, 0.2)));
  flex-shrink: 0;
}

.datanoa-lt-toggle-label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  font-weight: 400;
  color: var(--text, var(--t1, #e6e6e6));
  cursor: pointer;
  user-select: none;
}

.datanoa-lt-settings kbd {
  display: inline-block;
  padding: 0 6px;
  height: 18px;
  line-height: 16px;
  border-radius: 4px;
  border: 1px solid var(--border-strong, var(--border-hi, var(--border, rgba(148, 163, 184, 0.28))));
  background: var(--bg, #000000);
  color: var(--text, var(--t1, #e6e6e6));
  font-family: var(--mono-font, var(--mono, ui-monospace, monospace));
  font-size: 11px;
  font-weight: 500;
}

.datanoa-lt-notice {
  padding: 8px 16px;
  border-bottom: 1px solid var(--border, var(--orca-border, rgba(148, 163, 184, 0.2)));
  background: var(--surface, var(--card, rgba(255, 255, 255, 0.03)));
  color: var(--text, var(--t1, #e6e6e6));
  font-size: 12px;
  flex-shrink: 0;
}

.datanoa-lt-notice.is-error {
  border-bottom-color: var(--danger-border, var(--danger, #f87171));
  background: var(--danger-tint, color-mix(in srgb, var(--danger, #f87171) 12%, var(--bg, #000000)));
  color: var(--danger, #f87171);
}

.datanoa-lt-import-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 16px;
  background: var(--surface, var(--card, rgba(255, 255, 255, 0.03)));
  border-bottom: 1px solid var(--border, var(--orca-border, rgba(148, 163, 184, 0.2)));
  flex-shrink: 0;
}

.datanoa-lt-import-panel[hidden] {
  display: none;
}

.datanoa-lt-import-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.datanoa-lt-import-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text, var(--t1, #e6e6e6));
}

.datanoa-lt-import-controls {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.datanoa-lt-import-text {
  width: 100%;
  min-height: 76px;
  max-height: 140px;
  padding: 8px;
  border: 1px solid var(--input-border, var(--border-hi, var(--border, rgba(148, 163, 184, 0.25))));
  border-radius: 4px;
  background: var(--input-bg, var(--bg, #000000));
  color: var(--text, var(--t1, #e6e6e6));
  font-family: var(--mono-font, var(--mono, ui-monospace, monospace));
  font-size: 11.5px;
  line-height: 1.45;
  resize: vertical;
}

.datanoa-lt-import-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.datanoa-lt-mobile-bar {
  display: none;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: var(--surface, var(--card, rgba(255, 255, 255, 0.02)));
  border-bottom: 1px solid var(--border, var(--orca-border, rgba(148, 163, 184, 0.2)));
  flex-shrink: 0;
}

.datanoa-lt-mobile-tab {
  flex: 1 1 0;
  height: 28px;
  padding: 0 12px;
  border: 1px solid var(--border, var(--orca-border, rgba(148, 163, 184, 0.2)));
  border-radius: 4px;
  background: transparent;
  color: var(--muted, var(--t2, #9aa4b2));
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1), border-color 140ms cubic-bezier(0.22, 1, 0.36, 1), color 140ms cubic-bezier(0.22, 1, 0.36, 1);
}

.datanoa-lt-mobile-tab.is-active {
  background: color-mix(in srgb, var(--accent-ring, var(--primary, #e6e6e6)) 14%, var(--surface, var(--card, #14181f)));
  border-color: color-mix(in srgb, var(--accent-ring, var(--primary, #e6e6e6)) 65%, var(--border-strong, var(--border, #64748b)));
  color: var(--text, var(--t1, #e6e6e6));
  font-weight: 600;
}

.datanoa-lt-main {
  flex: 1 1 auto;
  min-height: 0;
  display: grid;
  grid-template-columns: 264px minmax(0, 1fr);
  overflow: hidden;
}

.datanoa-lt-sidebar {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-right: 1px solid var(--border, var(--orca-border, rgba(148, 163, 184, 0.2)));
  background: var(--surface, var(--card, rgba(255, 255, 255, 0.02)));
}

.datanoa-lt-filters {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-bottom: 1px solid var(--border, var(--orca-border, rgba(148, 163, 184, 0.2)));
  flex-shrink: 0;
}

.datanoa-lt-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.datanoa-lt-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 8px;
}

.datanoa-lt-group-label {
  padding: 4px 8px;
  font-size: 11px;
  font-weight: 600;
  color: var(--muted, var(--t2, #9aa4b2));
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.datanoa-lt-row {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  min-height: 36px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1), border-color 140ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms cubic-bezier(0.22, 1, 0.36, 1);
}

.datanoa-lt-row:hover {
  background: var(--hover, rgba(255, 255, 255, 0.055));
}

.datanoa-lt-row.is-selected {
  background: color-mix(in srgb, var(--accent-ring, var(--primary, #e6e6e6)) 14%, var(--surface, var(--card, #14181f)));
  border-color: color-mix(in srgb, var(--accent-ring, var(--primary, #e6e6e6)) 65%, var(--border-strong, var(--border, #64748b)));
}

.datanoa-lt-row.is-disabled .datanoa-lt-row-main {
  opacity: 0.56;
}

.datanoa-lt-row-toggle {
  margin: 0;
  flex-shrink: 0;
  cursor: pointer;
}

.datanoa-lt-row-main {
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}

.datanoa-lt-abbr {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  border-radius: 4px;
  border: 1px solid var(--border-strong, var(--border-hi, var(--border, rgba(148, 163, 184, 0.25))));
  background: var(--raised, var(--card, rgba(255, 255, 255, 0.07)));
  color: var(--text, var(--t1, #e6e6e6));
  font-family: var(--mono-font, var(--mono, ui-monospace, monospace));
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 1;
  white-space: nowrap;
  flex-shrink: 0;
  max-width: 96px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.datanoa-lt-row-desc {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12px;
  color: var(--muted, var(--t2, #9aa4b2));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.datanoa-lt-row.is-selected .datanoa-lt-row-desc {
  color: var(--text, var(--t1, #e6e6e6));
}

.datanoa-lt-mark {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  border-radius: 4px;
  border: 1px solid var(--border, rgba(148, 163, 184, 0.22));
  background: var(--raised, var(--card, rgba(255, 255, 255, 0.06)));
  color: var(--muted, var(--t2, #9aa4b2));
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  flex-shrink: 0;
}

.datanoa-lt-mark[data-mark="modified"] {
  border-color: var(--warn-border, color-mix(in srgb, var(--warn, #fbbf24) 40%, var(--border, #64748b)));
  background: var(--warn-tint, color-mix(in srgb, var(--warn, #fbbf24) 12%, transparent));
  color: var(--warn, #fbbf24);
}

.datanoa-lt-empty {
  padding: 24px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--muted, var(--t2, #9aa4b2));
}

.datanoa-lt-detail {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--popover, var(--orca-popover, var(--bg, #14181f)));
}

.datanoa-lt-editor-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.datanoa-lt-grid-two {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 12px;
}

.datanoa-lt-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.datanoa-lt-label {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--muted, var(--t2, #9aa4b2));
}

.datanoa-lt-input,
.datanoa-lt-select {
  width: 100%;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--input-border, var(--border-hi, var(--border, rgba(148, 163, 184, 0.24))));
  border-radius: var(--radius-control, var(--r-sm, 4px));
  background: var(--input-bg, var(--bg, #000000));
  color: var(--text, var(--t1, #e6e6e6));
  font-family: var(--ui-font, var(--sans, system-ui, sans-serif));
  font-size: 12px;
  transition: border-color 140ms cubic-bezier(0.22, 1, 0.36, 1), background-color 140ms cubic-bezier(0.22, 1, 0.36, 1);
}

.datanoa-lt-input-abbr {
  font-family: var(--mono-font, var(--mono, ui-monospace, monospace));
}

.datanoa-lt-input:focus-visible,
.datanoa-lt-select:focus-visible,
.datanoa-lt-body:focus-visible,
.datanoa-lt-import-text:focus-visible,
.datanoa-lt-btn:focus-visible,
.datanoa-lt-dialect:focus-visible,
.datanoa-lt-token:focus-visible,
.datanoa-lt-row-main:focus-visible,
.datanoa-lt-mobile-tab:focus-visible {
  outline: 1.5px solid var(--accent-ring, var(--primary, #e6e6e6));
  outline-offset: -1.5px;
}

.datanoa-lt-input[aria-invalid="true"],
.datanoa-lt-body[aria-invalid="true"] {
  border-color: var(--danger, #f87171);
}

.datanoa-lt-field-error {
  min-height: 16px;
  font-size: 11px;
  color: var(--danger, #f87171);
}

.datanoa-lt-field-error:empty {
  display: none;
}

.datanoa-lt-conflict {
  padding: 8px 12px;
  border: 1px solid var(--warn-border, color-mix(in srgb, var(--warn, #fbbf24) 42%, transparent));
  border-radius: 4px;
  background: var(--warn-tint, color-mix(in srgb, var(--warn, #fbbf24) 12%, var(--bg, #000000)));
  color: var(--warn, #fbbf24);
  font-size: 11.5px;
}

.datanoa-lt-conflict[hidden] {
  display: none;
}

.datanoa-lt-dialects {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.datanoa-lt-dialect {
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--border, var(--orca-border, rgba(148, 163, 184, 0.22)));
  border-radius: 4px;
  background: var(--surface, var(--card, rgba(255, 255, 255, 0.03)));
  color: var(--muted, var(--t2, #9aa4b2));
  font-family: var(--ui-font, var(--sans, system-ui, sans-serif));
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1), border-color 140ms cubic-bezier(0.22, 1, 0.36, 1), color 140ms cubic-bezier(0.22, 1, 0.36, 1);
}

.datanoa-lt-dialect:hover:not(:disabled) {
  background: var(--hover, rgba(255, 255, 255, 0.06));
  color: var(--text, var(--t1, #e6e6e6));
  border-color: var(--border-strong, var(--border-hi, rgba(148, 163, 184, 0.35)));
}

.datanoa-lt-dialect.is-active {
  background: color-mix(in srgb, var(--accent-ring, var(--primary, #e6e6e6)) 14%, var(--surface, var(--card, #14181f)));
  color: var(--text, var(--t1, #e6e6e6));
  border-color: color-mix(in srgb, var(--accent-ring, var(--primary, #e6e6e6)) 65%, var(--border-strong, var(--border, #64748b)));
}

.datanoa-lt-body-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.datanoa-lt-tokens {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.datanoa-lt-token {
  height: 22px;
  padding: 0 6px;
  border: 1px solid var(--border, rgba(148, 163, 184, 0.22));
  border-radius: 4px;
  background: var(--surface, var(--card, rgba(255, 255, 255, 0.03)));
  color: var(--muted, var(--t2, #9aa4b2));
  font-family: var(--mono-font, var(--mono, ui-monospace, monospace));
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1), border-color 140ms cubic-bezier(0.22, 1, 0.36, 1), color 140ms cubic-bezier(0.22, 1, 0.36, 1);
}

.datanoa-lt-token:hover:not(:disabled) {
  background: var(--hover, rgba(255, 255, 255, 0.07));
  border-color: var(--border-strong, var(--border-hi, rgba(148, 163, 184, 0.36)));
  color: var(--text, var(--t1, #e6e6e6));
}

.datanoa-lt-body {
  width: 100%;
  min-height: 112px;
  padding: 8px;
  border: 1px solid var(--input-border, var(--border-hi, var(--border, rgba(148, 163, 184, 0.24))));
  border-radius: 4px;
  background: var(--input-bg, var(--bg, #000000));
  color: var(--text, var(--t1, #e6e6e6));
  font-family: var(--mono-font, var(--mono, ui-monospace, monospace));
  font-size: 12px;
  line-height: 1.5;
  resize: vertical;
}

.datanoa-lt-preview {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--border, rgba(148, 163, 184, 0.2));
  border-radius: 4px;
  background: var(--surface, var(--card, rgba(255, 255, 255, 0.025)));
}

.datanoa-lt-preview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  font-weight: 500;
  color: var(--muted, var(--t2, #9aa4b2));
}

.datanoa-lt-tabstops {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.datanoa-lt-tabstop-chip {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  border-radius: 4px;
  border: 1px solid var(--border, rgba(148, 163, 184, 0.22));
  background: var(--raised, var(--card, rgba(255, 255, 255, 0.06)));
  color: var(--text, var(--t1, #e6e6e6));
  font-family: var(--mono-font, var(--mono, ui-monospace, monospace));
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.datanoa-lt-tabstop-empty {
  font-size: 11px;
  color: var(--muted, var(--t2, #9aa4b2));
}

.datanoa-lt-preview-code {
  margin: 0;
  padding: 8px;
  border: 1px solid var(--border, rgba(148, 163, 184, 0.18));
  border-radius: 4px;
  background: var(--bg, #000000);
  color: var(--text, var(--t1, #e6e6e6));
  font-family: var(--mono-font, var(--mono, ui-monospace, monospace));
  font-size: 11.5px;
  line-height: 1.5;
  max-height: 120px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}

.datanoa-lt-tok-kw {
  color: var(--cm-keyword, #c7a8ff);
  font-weight: 500;
}

.datanoa-lt-tok-string {
  color: var(--cm-string, #9ee39e);
}

.datanoa-lt-tok-number {
  color: var(--cm-number, #ffb070);
}

.datanoa-lt-tok-comment {
  color: var(--cm-comment, #8c8c8c);
}

.datanoa-lt-tok-placeholder {
  color: var(--cm-ident, #7dd3fc);
  background: color-mix(in srgb, var(--accent-ring, var(--primary, #e6e6e6)) 14%, transparent);
  border-radius: 2px;
  padding: 0 2px;
}

.datanoa-lt-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 12px 16px;
  background: var(--surface, var(--card, rgba(255, 255, 255, 0.025)));
  border-top: 1px solid var(--border, var(--orca-border, rgba(148, 163, 184, 0.2)));
  flex-shrink: 0;
}

.datanoa-lt-footer-group {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.datanoa-lt-btn {
  font-family: var(--ui-font, var(--sans, system-ui, sans-serif));
  font-size: 12px;
  font-weight: 500;
  height: 26px;
  padding: 0 12px;
  border-radius: var(--radius-control, var(--r-sm, 4px));
  border: 1px solid var(--btn-border, var(--border-hi, var(--border, rgba(148, 163, 184, 0.24))));
  background: var(--btn-bg, var(--raised, rgba(255, 255, 255, 0.065)));
  color: var(--btn-fg, var(--text, var(--t1, #e6e6e6)));
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  white-space: nowrap;
  user-select: none;
  transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1), border-color 140ms cubic-bezier(0.22, 1, 0.36, 1), color 140ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms cubic-bezier(0.22, 1, 0.36, 1);
}

.datanoa-lt-btn-sm {
  height: 24px;
  padding: 0 8px;
  font-size: 11.5px;
}

.datanoa-lt-btn:hover:not(:disabled) {
  background: var(--btn-hover-bg, var(--hover, rgba(255, 255, 255, 0.11)));
  border-color: var(--btn-hover-border, var(--border-strong, rgba(148, 163, 184, 0.4)));
  color: var(--btn-hover-fg, var(--text, var(--t1, #e6e6e6)));
}

.datanoa-lt-btn:disabled {
  background: var(--btn-disabled-bg, rgba(255, 255, 255, 0.025));
  border-color: var(--btn-disabled-border, rgba(148, 163, 184, 0.12));
  color: var(--btn-disabled-fg, var(--muted, var(--t2, #64748b)));
  cursor: not-allowed;
}

.datanoa-lt-btn.datanoa-btn-primary {
  background: var(--primary, #e6e6e6);
  color: var(--primary-fg, #000000);
  border-color: var(--primary, #e6e6e6);
  font-weight: 600;
}

.datanoa-lt-btn.datanoa-btn-primary:hover:not(:disabled) {
  background: var(--primary-hover, color-mix(in srgb, var(--primary, #e6e6e6) 88%, var(--bg, #000000)));
  color: var(--primary-fg, #000000);
  border-color: var(--primary, #e6e6e6);
}

.datanoa-lt-btn.datanoa-btn-danger {
  color: var(--danger, #f87171);
  border-color: var(--danger-border, color-mix(in srgb, var(--danger, #f87171) 40%, transparent));
  background: var(--danger-tint, color-mix(in srgb, var(--danger, #f87171) 8%, transparent));
}

.datanoa-lt-btn.datanoa-btn-danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--danger, #f87171) 18%, transparent);
  border-color: var(--danger, #f87171);
  color: var(--danger, #f87171);
}

.datanoa-lt-btn.datanoa-btn-danger-solid {
  background: var(--danger, #f87171);
  color: var(--danger-fg, #1a0606);
  border-color: var(--danger, #f87171);
  font-weight: 600;
}

.datanoa-lt-btn.datanoa-btn-danger-solid:hover:not(:disabled) {
  background: color-mix(in srgb, var(--danger, #f87171) 88%, var(--bg, #000000));
  border-color: var(--danger, #f87171);
  color: var(--danger-fg, #1a0606);
}

.datanoa-lt-btn[hidden] {
  display: none;
}

.datanoa-lt-import-file {
  display: none;
}

html.light .datanoa-lt-modal,
body.light .datanoa-lt-modal,
html[data-theme-override="light"] .datanoa-lt-modal {
  background: var(--popover, #f8fafc);
  border-color: var(--border-strong, rgba(15, 23, 42, 0.22));
  color: var(--text, var(--t1, #0f172a));
}

html.light .datanoa-lt-abbr,
body.light .datanoa-lt-abbr,
html[data-theme-override="light"] .datanoa-lt-abbr {
  background: var(--surface, #f1f5f9);
  border-color: var(--border-strong, rgba(15, 23, 42, 0.2));
  color: var(--text, var(--t1, #0f172a));
}

html.light .datanoa-lt-mark[data-mark="modified"],
body.light .datanoa-lt-mark[data-mark="modified"],
html[data-theme-override="light"] .datanoa-lt-mark[data-mark="modified"] {
  color: color-mix(in srgb, var(--warn, #b45309) 88%, var(--text, var(--t1, #0f172a)));
}

html.light .datanoa-lt-conflict,
body.light .datanoa-lt-conflict,
html[data-theme-override="light"] .datanoa-lt-conflict {
  color: color-mix(in srgb, var(--warn, #b45309) 88%, var(--text, var(--t1, #0f172a)));
}

html[data-theme-override="dark"] .datanoa-lt-modal {
  background: var(--popover, #14181f);
  border-color: var(--border-strong, rgba(230, 230, 230, 0.2));
  color: var(--text, var(--t1, #e6e6e6));
}

html[data-theme-override="dark"] .datanoa-lt-settings kbd {
  background: var(--bg, #0b0d10);
  color: var(--text, var(--t1, #e6e6e6));
}

@media (max-width: 639px) {
  .datanoa-lt-modal {
    width: 96vw;
    max-width: 96vw;
    height: min(92vh, 680px);
    max-height: 92vh;
  }

  .datanoa-lt-mobile-bar {
    display: flex;
  }

  .datanoa-lt-main {
    grid-template-columns: minmax(0, 1fr);
  }

  .datanoa-lt-modal[data-mobile-pane="list"] .datanoa-lt-detail {
    display: none;
  }

  .datanoa-lt-modal[data-mobile-pane="editor"] .datanoa-lt-sidebar {
    display: none;
  }

  .datanoa-lt-sidebar {
    border-right: none;
  }

  .datanoa-lt-grid-two {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (prefers-reduced-motion: reduce) {
  .datanoa-lt-btn,
  .datanoa-lt-row,
  .datanoa-lt-dialect,
  .datanoa-lt-token,
  .datanoa-lt-input,
  .datanoa-lt-select,
  .datanoa-lt-mobile-tab {
    transition: none;
  }
}
`
  document.head.appendChild(style)
}

function defaultDialectsForActive(activeDialect) {
  if (typeof activeDialect === 'string' && activeDialect.trim()) {
    return normalizeLiveTemplateDialects([activeDialect])
  }
  return ['sql']
}

function makeDraftFromEntry(entry) {
  return {
    id: entry.id,
    builtIn: Boolean(entry.builtIn),
    isModified: Boolean(entry.isModified),
    abbreviation: entry.abbreviation,
    group: entry.group ?? '',
    description: entry.description ?? '',
    dialects: normalizeLiveTemplateDialects(entry.dialects),
    body: entry.body ?? '',
    enabled: entry.enabled !== false,
  }
}

function makeNewDraft(activeDialect, initialBody = '') {
  return {
    id: null,
    builtIn: false,
    isModified: false,
    abbreviation: '',
    group: '',
    description: '',
    dialects: defaultDialectsForActive(activeDialect),
    body: String(initialBody ?? ''),
    enabled: true,
  }
}

export function openSharedLiveTemplatesModal(options) {
  const opts = options || {}
  const activeDialect =
    typeof opts.activeDialect === 'string' && opts.activeDialect.trim()
      ? opts.activeDialect.trim().toLowerCase()
      : undefined
  const initialSelectedSql =
    typeof opts.selectedSql === 'string' && opts.selectedSql.trim().length > 0
      ? opts.selectedSql
      : ''

  ensureStylesInjected()

  const idPrefix = `datanoa-lt-${++modalIdSeq}`

  let entries = []
  let revision = 0
  let isLoading = true
  let isBusy = false
  let isClosed = false
  let mountedAttached = false
  let standaloneOverlay = null
  let focusTimer = null
  let deleteConfirmTimer = null
  let resetAllConfirmTimer = null
  let confirmingDeleteId = null
  let confirmingResetAll = false
  let loadSeq = 0
  let settingsEnabled = opts.liveTemplatesEnabled !== false
  let settingsExpandOnTab = opts.liveTemplatesExpandOnTab !== false
  let mobilePane = initialSelectedSql ? 'editor' : 'list'
  let draft = makeNewDraft(activeDialect, initialSelectedSql)

  const prevFocus =
    typeof document !== 'undefined' &&
    document.activeElement &&
    typeof document.activeElement.focus === 'function'
      ? document.activeElement
      : null

  const clearTimer = (timer) => {
    if (timer !== null) clearTimeout(timer)
    return null
  }

  const isAlive = () => !isClosed && (!mountedAttached || modal.isConnected !== false)

  const clearConfirmStates = () => {
    deleteConfirmTimer = clearTimer(deleteConfirmTimer)
    resetAllConfirmTimer = clearTimer(resetAllConfirmTimer)
    confirmingDeleteId = null
    confirmingResetAll = false
  }

  const dispose = () => {
    if (isClosed) return
    isClosed = true
    focusTimer = clearTimer(focusTimer)
    clearConfirmStates()
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('keydown', onStandaloneKeyDown, true)
    }
  }

  const closeModalSafe = (restoreFocus = true) => {
    if (isClosed) return
    dispose()
    if (typeof opts.closeModal === 'function') {
      opts.closeModal()
    } else if (standaloneOverlay) {
      if (typeof standaloneOverlay.remove === 'function') {
        standaloneOverlay.remove()
      } else if (standaloneOverlay.parentNode) {
        standaloneOverlay.parentNode.removeChild(standaloneOverlay)
      }
      standaloneOverlay = null
      if (restoreFocus && prevFocus && prevFocus.isConnected !== false) {
        try {
          prevFocus.focus()
        } catch {
          // Ignore focus restore error in minimal DOM
        }
      }
    }
  }

  // Root dialog
  const modal = document.createElement('div')
  modal.className = 'datanoa-lt-modal'
  modal.setAttribute('role', 'dialog')
  modal.setAttribute('aria-modal', 'true')
  modal.dataset.mobilePane = mobilePane

  // 1. Quiet header
  const head = document.createElement('div')
  head.className = 'datanoa-lt-head'

  const headLeft = document.createElement('div')
  headLeft.className = 'datanoa-lt-head-left'

  const titleEl = document.createElement('h2')
  titleEl.id = `${idPrefix}-title`
  titleEl.className = 'datanoa-lt-title'
  modal.setAttribute('aria-labelledby', titleEl.id)

  const countBadge = document.createElement('span')
  countBadge.className = 'datanoa-badge datanoa-lt-count'
  countBadge.textContent = formatNumber(0)

  headLeft.appendChild(titleEl)
  headLeft.appendChild(countBadge)

  const headActions = document.createElement('div')
  headActions.className = 'datanoa-lt-head-actions'

  const newBtn = document.createElement('button')
  newBtn.type = 'button'
  newBtn.className = 'datanoa-btn datanoa-btn-sm datanoa-lt-btn datanoa-lt-btn-sm'
  newBtn.dataset.action = 'new'

  const headDivider = document.createElement('span')
  headDivider.className = 'datanoa-lt-head-divider'
  headDivider.setAttribute('aria-hidden', 'true')

  const importBtn = document.createElement('button')
  importBtn.type = 'button'
  importBtn.className = 'datanoa-btn datanoa-btn-sm datanoa-lt-btn datanoa-lt-btn-sm'
  importBtn.dataset.action = 'import'

  const exportBtn = document.createElement('button')
  exportBtn.type = 'button'
  exportBtn.className = 'datanoa-btn datanoa-btn-sm datanoa-lt-btn datanoa-lt-btn-sm'
  exportBtn.dataset.action = 'export'

  const resetAllBtn = document.createElement('button')
  resetAllBtn.type = 'button'
  resetAllBtn.className = 'datanoa-btn datanoa-btn-sm datanoa-lt-btn datanoa-lt-btn-sm'
  resetAllBtn.dataset.action = 'reset-all'

  const closeHeadBtn = document.createElement('button')
  closeHeadBtn.type = 'button'
  closeHeadBtn.className = 'datanoa-btn datanoa-btn-sm datanoa-lt-btn datanoa-lt-btn-sm'
  closeHeadBtn.dataset.action = 'close'

  headActions.appendChild(newBtn)
  headActions.appendChild(headDivider)
  headActions.appendChild(importBtn)
  headActions.appendChild(exportBtn)
  headActions.appendChild(resetAllBtn)
  headActions.appendChild(closeHeadBtn)

  head.appendChild(headLeft)
  head.appendChild(headActions)
  modal.appendChild(head)

  // 2. Thin settings strip under header
  const settingsStrip = document.createElement('div')
  settingsStrip.className = 'datanoa-lt-settings'

  const enabledLabel = document.createElement('label')
  enabledLabel.className = 'datanoa-lt-toggle-label'
  const enabledCheckbox = document.createElement('input')
  enabledCheckbox.type = 'checkbox'
  enabledCheckbox.className = 'datanoa-lt-setting-enabled'
  enabledCheckbox.checked = settingsEnabled
  const enabledText = document.createElement('span')
  enabledLabel.appendChild(enabledCheckbox)
  enabledLabel.appendChild(enabledText)

  const expandLabel = document.createElement('label')
  expandLabel.className = 'datanoa-lt-toggle-label'
  const expandCheckbox = document.createElement('input')
  expandCheckbox.type = 'checkbox'
  expandCheckbox.className = 'datanoa-lt-setting-expand'
  expandCheckbox.checked = settingsExpandOnTab
  const expandText = document.createElement('span')
  const expandKbd = document.createElement('kbd')
  expandKbd.textContent = 'Tab'
  expandLabel.appendChild(expandCheckbox)
  expandLabel.appendChild(expandText)
  expandLabel.appendChild(expandKbd)

  settingsStrip.appendChild(enabledLabel)
  settingsStrip.appendChild(expandLabel)
  modal.appendChild(settingsStrip)

  // Notice banner
  const noticeEl = document.createElement('div')
  noticeEl.className = 'datanoa-lt-notice'
  noticeEl.setAttribute('role', 'status')
  noticeEl.hidden = true
  modal.appendChild(noticeEl)

  const setNotice = (kind, text) => {
    noticeEl.setAttribute('role', kind)
    noticeEl.classList.toggle('is-error', kind === 'alert')
    noticeEl.textContent = text
    noticeEl.hidden = !text
    if (text && typeof opts.onStatus === 'function') {
      opts.onStatus(text)
    }
  }

  // Collapsible Import panel (file picker + paste JSON fallback)
  const importPanel = document.createElement('div')
  importPanel.className = 'datanoa-lt-import-panel'
  importPanel.hidden = true

  const importHead = document.createElement('div')
  importHead.className = 'datanoa-lt-import-head'

  const importTitleEl = document.createElement('span')
  importTitleEl.className = 'datanoa-lt-import-title'

  const importControls = document.createElement('div')
  importControls.className = 'datanoa-lt-import-controls'

  const importFileInput = document.createElement('input')
  importFileInput.type = 'file'
  importFileInput.setAttribute('accept', '.json,application/json')
  importFileInput.className = 'datanoa-lt-import-file'
  importFileInput.tabIndex = -1

  const importChooseBtn = document.createElement('button')
  importChooseBtn.type = 'button'
  importChooseBtn.className = 'datanoa-btn datanoa-btn-sm datanoa-lt-btn datanoa-lt-btn-sm'
  importChooseBtn.dataset.action = 'import-file'

  const importModeSelect = document.createElement('select')
  importModeSelect.className = 'datanoa-lt-select datanoa-lt-import-mode'
  importModeSelect.style.width = 'auto'
  const modeMergeOpt = document.createElement('option')
  modeMergeOpt.value = 'merge'
  const modeReplaceOpt = document.createElement('option')
  modeReplaceOpt.value = 'replace-custom'
  importModeSelect.appendChild(modeMergeOpt)
  importModeSelect.appendChild(modeReplaceOpt)

  importControls.appendChild(importFileInput)
  importControls.appendChild(importChooseBtn)
  importControls.appendChild(importModeSelect)
  importHead.appendChild(importTitleEl)
  importHead.appendChild(importControls)

  const importTextarea = document.createElement('textarea')
  importTextarea.className = 'datanoa-lt-import-text'

  const importActions = document.createElement('div')
  importActions.className = 'datanoa-lt-import-actions'

  const importCancelBtn = document.createElement('button')
  importCancelBtn.type = 'button'
  importCancelBtn.className = 'datanoa-btn datanoa-btn-sm datanoa-lt-btn datanoa-lt-btn-sm'
  importCancelBtn.dataset.action = 'import-cancel'

  const importRunBtn = document.createElement('button')
  importRunBtn.type = 'button'
  importRunBtn.className = 'datanoa-btn datanoa-btn-sm datanoa-btn-primary datanoa-lt-btn datanoa-lt-btn-sm'
  importRunBtn.dataset.action = 'import-run'

  importActions.appendChild(importCancelBtn)
  importActions.appendChild(importRunBtn)

  importPanel.appendChild(importHead)
  importPanel.appendChild(importTextarea)
  importPanel.appendChild(importActions)
  modal.appendChild(importPanel)

  // Responsive <640px pane switch
  const mobileBar = document.createElement('div')
  mobileBar.className = 'datanoa-lt-mobile-bar'

  const mobileListBtn = document.createElement('button')
  mobileListBtn.type = 'button'
  mobileListBtn.className = 'datanoa-lt-mobile-tab'
  mobileListBtn.dataset.pane = 'list'

  const mobileEditorBtn = document.createElement('button')
  mobileEditorBtn.type = 'button'
  mobileEditorBtn.className = 'datanoa-lt-mobile-tab'
  mobileEditorBtn.dataset.pane = 'editor'

  mobileBar.appendChild(mobileListBtn)
  mobileBar.appendChild(mobileEditorBtn)
  modal.appendChild(mobileBar)

  // 3. Master-detail body
  const mainEl = document.createElement('div')
  mainEl.className = 'datanoa-lt-main'

  // Left sidebar
  const sidebar = document.createElement('div')
  sidebar.className = 'datanoa-lt-sidebar'

  const filtersBox = document.createElement('div')
  filtersBox.className = 'datanoa-lt-filters'

  const filterInput = document.createElement('input')
  filterInput.type = 'search'
  filterInput.className = 'datanoa-filter-input datanoa-lt-input datanoa-lt-filter'

  const scopeSelect = document.createElement('select')
  scopeSelect.className = 'datanoa-lt-select datanoa-lt-scope'

  const buildScopeOptions = () => {
    const prevValue = scopeSelect.value || 'all'
    scopeSelect.textContent = ''
    const fixedOptions = [
      { value: 'all', label: t('shared.liveTemplates.filter.all') },
      ...(activeDialect
        ? [
            {
              value: 'active',
              label: t('shared.liveTemplates.filter.activeEngine', {
                engine: DRIVER_LABEL_BY_ID[activeDialect] || activeDialect,
              }),
            },
          ]
        : []),
      { value: 'sql', label: t('shared.liveTemplates.filter.sql') },
      { value: 'builtin', label: t('shared.liveTemplates.filter.builtIn') },
      { value: 'custom', label: t('shared.liveTemplates.filter.custom') },
    ]
    for (const item of fixedOptions) {
      const opt = document.createElement('option')
      opt.value = item.value
      opt.textContent = item.label
      scopeSelect.appendChild(opt)
    }
    for (const driver of DRIVER_OPTIONS) {
      const opt = document.createElement('option')
      opt.value = driver.id
      opt.textContent = driver.label
      scopeSelect.appendChild(opt)
    }
    scopeSelect.value = prevValue
  }

  filtersBox.appendChild(filterInput)
  filtersBox.appendChild(scopeSelect)
  sidebar.appendChild(filtersBox)

  const listEl = document.createElement('div')
  listEl.className = 'datanoa-lt-list'
  sidebar.appendChild(listEl)

  // Right detail pane
  const detail = document.createElement('div')
  detail.className = 'datanoa-lt-detail'

  const editorScroll = document.createElement('div')
  editorScroll.className = 'datanoa-lt-editor-scroll'

  // Abbreviation + Group row
  const topRow = document.createElement('div')
  topRow.className = 'datanoa-lt-grid-two'

  const abbrField = document.createElement('div')
  abbrField.className = 'datanoa-lt-field'
  const abbrLabel = document.createElement('label')
  abbrLabel.className = 'datanoa-lt-label'
  abbrLabel.setAttribute('for', `${idPrefix}-abbr`)
  const abbrInput = document.createElement('input')
  abbrInput.type = 'text'
  abbrInput.id = `${idPrefix}-abbr`
  abbrInput.className = 'datanoa-lt-input datanoa-lt-input-abbr'
  abbrInput.maxLength = LIVE_TEMPLATE_ABBR_MAX
  abbrInput.autocomplete = 'off'
  const abbrErrorEl = document.createElement('div')
  abbrErrorEl.className = 'datanoa-lt-field-error datanoa-lt-abbr-error'
  abbrErrorEl.setAttribute('role', 'alert')
  abbrField.appendChild(abbrLabel)
  abbrField.appendChild(abbrInput)
  abbrField.appendChild(abbrErrorEl)

  const groupField = document.createElement('div')
  groupField.className = 'datanoa-lt-field'
  const groupLabel = document.createElement('label')
  groupLabel.className = 'datanoa-lt-label'
  groupLabel.setAttribute('for', `${idPrefix}-group`)
  const groupInput = document.createElement('input')
  groupInput.type = 'text'
  groupInput.id = `${idPrefix}-group`
  groupInput.className = 'datanoa-lt-input datanoa-lt-input-group'
  groupInput.maxLength = LIVE_TEMPLATE_GROUP_MAX
  groupField.appendChild(groupLabel)
  groupField.appendChild(groupInput)

  topRow.appendChild(abbrField)
  topRow.appendChild(groupField)
  editorScroll.appendChild(topRow)

  // Conflict warning banner
  const conflictEl = document.createElement('div')
  conflictEl.className = 'datanoa-lt-conflict'
  conflictEl.setAttribute('role', 'status')
  conflictEl.hidden = true
  editorScroll.appendChild(conflictEl)

  // Description field
  const descField = document.createElement('div')
  descField.className = 'datanoa-lt-field'
  const descLabel = document.createElement('label')
  descLabel.className = 'datanoa-lt-label'
  descLabel.setAttribute('for', `${idPrefix}-desc`)
  const descInput = document.createElement('input')
  descInput.type = 'text'
  descInput.id = `${idPrefix}-desc`
  descInput.className = 'datanoa-lt-input datanoa-lt-input-desc'
  descInput.maxLength = LIVE_TEMPLATE_DESC_MAX
  descField.appendChild(descLabel)
  descField.appendChild(descInput)
  editorScroll.appendChild(descField)

  // Dialects toggle chips + All / All SQL presets
  const dialectsField = document.createElement('div')
  dialectsField.className = 'datanoa-lt-field'
  const dialectsLabel = document.createElement('span')
  dialectsLabel.className = 'datanoa-lt-label'
  dialectsLabel.id = `${idPrefix}-dialects-label`
  const dialectsWrap = document.createElement('div')
  dialectsWrap.className = 'datanoa-lt-dialects'
  dialectsWrap.setAttribute('role', 'group')
  dialectsWrap.setAttribute('aria-labelledby', dialectsLabel.id)

  const dialectButtons = new Map()
  const createDialectChip = (scopeId) => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'datanoa-fp-root datanoa-lt-dialect'
    btn.dataset.dialect = scopeId
    btn.setAttribute('aria-pressed', 'false')
    btn.addEventListener('click', () => {
      if (isBusy || isLoading || !isAlive()) return
      toggleDraftDialect(scopeId)
    })
    dialectButtons.set(scopeId, btn)
    dialectsWrap.appendChild(btn)
  }

  createDialectChip('all')
  createDialectChip('sql')
  for (const driver of DRIVER_OPTIONS) {
    createDialectChip(driver.id)
  }

  dialectsField.appendChild(dialectsLabel)
  dialectsField.appendChild(dialectsWrap)
  editorScroll.appendChild(dialectsField)

  // Body field + placeholder token chips
  const bodyField = document.createElement('div')
  bodyField.className = 'datanoa-lt-field'

  const bodyHeader = document.createElement('div')
  bodyHeader.className = 'datanoa-lt-body-header'

  const bodyLabel = document.createElement('label')
  bodyLabel.className = 'datanoa-lt-label'
  bodyLabel.setAttribute('for', `${idPrefix}-body`)

  const tokensWrap = document.createElement('div')
  tokensWrap.className = 'datanoa-lt-tokens'
  const tokenButtons = []
  for (const token of TOKEN_CHIPS) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'datanoa-lt-token'
    btn.dataset.token = token
    btn.textContent = token
    btn.addEventListener('click', () => {
      if (isBusy || isLoading || !isAlive()) return
      insertTokenAtCaret(token)
    })
    tokenButtons.push(btn)
    tokensWrap.appendChild(btn)
  }

  bodyHeader.appendChild(bodyLabel)
  bodyHeader.appendChild(tokensWrap)

  const bodyTextarea = document.createElement('textarea')
  bodyTextarea.id = `${idPrefix}-body`
  bodyTextarea.className = 'datanoa-saved-sql-input datanoa-lt-body'
  bodyTextarea.maxLength = LIVE_TEMPLATE_BODY_MAX
  bodyTextarea.spellcheck = false

  const bodyErrorEl = document.createElement('div')
  bodyErrorEl.className = 'datanoa-lt-field-error datanoa-lt-body-error'
  bodyErrorEl.setAttribute('role', 'alert')

  bodyField.appendChild(bodyHeader)
  bodyField.appendChild(bodyTextarea)
  bodyField.appendChild(bodyErrorEl)
  editorScroll.appendChild(bodyField)

  // Live preview: parsed tabstops + syntax-coloured SQL
  const previewBox = document.createElement('div')
  previewBox.className = 'datanoa-lt-preview'

  const previewHead = document.createElement('div')
  previewHead.className = 'datanoa-lt-preview-head'
  const previewTitleEl = document.createElement('span')
  const previewCountEl = document.createElement('span')
  previewHead.appendChild(previewTitleEl)
  previewHead.appendChild(previewCountEl)

  const tabstopsEl = document.createElement('div')
  tabstopsEl.className = 'datanoa-lt-tabstops'

  const previewCodeEl = document.createElement('pre')
  previewCodeEl.className = 'datanoa-lt-preview-code'

  previewBox.appendChild(previewHead)
  previewBox.appendChild(tabstopsEl)
  previewBox.appendChild(previewCodeEl)
  editorScroll.appendChild(previewBox)

  detail.appendChild(editorScroll)

  // Footer: left Duplicate + Restore default / 2-step Delete; right Insert + primary Save
  const footer = document.createElement('div')
  footer.className = 'datanoa-lt-footer'

  const footerLeft = document.createElement('div')
  footerLeft.className = 'datanoa-lt-footer-group'

  const duplicateBtn = document.createElement('button')
  duplicateBtn.type = 'button'
  duplicateBtn.className = 'datanoa-btn datanoa-lt-btn'
  duplicateBtn.dataset.action = 'duplicate'

  const restoreBtn = document.createElement('button')
  restoreBtn.type = 'button'
  restoreBtn.className = 'datanoa-btn datanoa-lt-btn'
  restoreBtn.dataset.action = 'restore'
  restoreBtn.hidden = true

  const deleteBtn = document.createElement('button')
  deleteBtn.type = 'button'
  deleteBtn.className = 'datanoa-btn datanoa-btn-danger datanoa-lt-btn'
  deleteBtn.dataset.action = 'delete'
  deleteBtn.hidden = true

  footerLeft.appendChild(duplicateBtn)
  footerLeft.appendChild(restoreBtn)
  footerLeft.appendChild(deleteBtn)

  const footerRight = document.createElement('div')
  footerRight.className = 'datanoa-lt-footer-group'

  const insertBtn = document.createElement('button')
  insertBtn.type = 'button'
  insertBtn.className = 'datanoa-btn datanoa-lt-btn'
  insertBtn.dataset.action = 'insert'

  const saveBtn = document.createElement('button')
  saveBtn.type = 'button'
  saveBtn.className = 'datanoa-btn datanoa-btn-primary datanoa-lt-btn'
  saveBtn.dataset.action = 'save'

  footerRight.appendChild(insertBtn)
  footerRight.appendChild(saveBtn)

  footer.appendChild(footerLeft)
  footer.appendChild(footerRight)
  detail.appendChild(footer)

  mainEl.appendChild(sidebar)
  mainEl.appendChild(detail)
  modal.appendChild(mainEl)

  // State helpers
  const setMobilePane = (nextPane) => {
    mobilePane = nextPane === 'editor' ? 'editor' : 'list'
    modal.dataset.mobilePane = mobilePane
    mobileListBtn.classList.toggle('is-active', mobilePane === 'list')
    mobileListBtn.setAttribute('aria-pressed', mobilePane === 'list' ? 'true' : 'false')
    mobileEditorBtn.classList.toggle('is-active', mobilePane === 'editor')
    mobileEditorBtn.setAttribute('aria-pressed', mobilePane === 'editor' ? 'true' : 'false')
  }

  const updateDialectChipsUi = () => {
    const selectedSet = new Set(draft.dialects)
    for (const [scopeId, btn] of dialectButtons.entries()) {
      const active = selectedSet.has(scopeId)
      btn.classList.toggle('is-active', active)
      btn.setAttribute('aria-pressed', active ? 'true' : 'false')
      btn.disabled = isBusy || isLoading
    }
  }

  const toggleDraftDialect = (scopeId) => {
    if (scopeId === 'all') {
      draft.dialects = ['all']
    } else {
      const current = new Set(draft.dialects.filter((d) => d !== 'all'))
      if (current.has(scopeId)) {
        if (current.size > 1) {
          current.delete(scopeId)
        }
      } else {
        current.add(scopeId)
      }
      draft.dialects = normalizeLiveTemplateDialects(Array.from(current))
    }
    updateDialectChipsUi()
    updateValidationAndConflicts(false)
  }

  const updatePreview = () => {
    const meta = parseLiveTemplateMeta(draft.body)
    tabstopsEl.textContent = ''
    const totalItems = meta.placeholders.length + meta.macros.length
    previewCountEl.textContent = tp('shared.liveTemplates.preview.tabstopCount', totalItems, {
      count: formatNumber(totalItems),
    })

    if (totalItems === 0) {
      const emptyEl = document.createElement('span')
      emptyEl.className = 'datanoa-lt-tabstop-empty'
      emptyEl.textContent = t('shared.liveTemplates.preview.noTabstops')
      tabstopsEl.appendChild(emptyEl)
    } else {
      for (const ph of meta.placeholders) {
        const chip = document.createElement('span')
        chip.className = 'datanoa-lt-tabstop-chip'
        if (ph.isFinalCursor) {
          chip.textContent = t('shared.liveTemplates.preview.finalCursor')
        } else {
          chip.textContent = ph.label ? `${ph.order}: ${ph.label}` : `$${ph.order}`
        }
        tabstopsEl.appendChild(chip)
      }
      for (const macro of meta.macros) {
        const chip = document.createElement('span')
        chip.className = 'datanoa-lt-tabstop-chip'
        chip.textContent = `$${macro}$`
        tabstopsEl.appendChild(chip)
      }
    }

    renderHighlightedSql(previewCodeEl, draft.body)
  }

  const updateValidationAndConflicts = (showEmptyErrors) => {
    const trimmedAbbr = draft.abbreviation.trim()
    let abbrError = ''
    if (trimmedAbbr.length > 0 || showEmptyErrors) {
      const check = validateLiveTemplateAbbreviation(draft.abbreviation)
      if (!check.ok) {
        abbrError = t(check.reasonKey)
      }
    }
    abbrErrorEl.textContent = abbrError
    abbrInput.setAttribute('aria-invalid', abbrError ? 'true' : 'false')

    let bodyError = ''
    if (draft.body.length > LIVE_TEMPLATE_BODY_MAX) {
      bodyError = t('shared.liveTemplates.validation.bodyTooLong', {
        max: formatNumber(LIVE_TEMPLATE_BODY_MAX),
      })
    } else if (showEmptyErrors && draft.body.trim().length === 0) {
      bodyError = t('shared.liveTemplates.validation.bodyEmpty')
    }
    bodyErrorEl.textContent = bodyError
    bodyTextarea.setAttribute('aria-invalid', bodyError ? 'true' : 'false')

    const conflicts =
      !abbrError && trimmedAbbr
        ? findAbbreviationConflicts(entries, {
            id: draft.id || undefined,
            abbreviation: draft.abbreviation,
            dialects: draft.dialects,
            enabled: draft.enabled,
          })
        : []

    if (conflicts.length > 0) {
      const scopeSummary = Array.from(
        new Set(conflicts.flatMap((c) => c.dialects || []))
      ).join(', ')
      conflictEl.textContent = t('shared.liveTemplates.conflictWarning', {
        abbr: draft.abbreviation,
        dialects: scopeSummary,
      })
      conflictEl.hidden = false
    } else {
      conflictEl.textContent = ''
      conflictEl.hidden = true
    }

    return !abbrError && !bodyError
  }

  const syncDeleteButtonUi = () => {
    const isConfirming = Boolean(draft.id && confirmingDeleteId === draft.id)
    deleteBtn.textContent = isConfirming
      ? t('shared.liveTemplates.confirmDelete')
      : t('common.delete')
    deleteBtn.classList.toggle('datanoa-btn-danger-solid', isConfirming)
    deleteBtn.classList.toggle('datanoa-btn-danger', !isConfirming)
    deleteBtn.setAttribute(
      'aria-label',
      isConfirming
        ? t('shared.liveTemplates.confirmDeleteAria', { abbr: draft.abbreviation })
        : t('shared.liveTemplates.deleteAria', { abbr: draft.abbreviation })
    )
  }

  const syncResetAllButtonUi = () => {
    resetAllBtn.textContent = confirmingResetAll
      ? t('shared.liveTemplates.confirmResetDefaults')
      : t('shared.liveTemplates.resetDefaults')
    resetAllBtn.classList.toggle('datanoa-btn-danger-solid', confirmingResetAll)
    resetAllBtn.classList.toggle('datanoa-btn-danger', false)
  }

  const syncFormFromDraft = () => {
    abbrInput.value = draft.abbreviation
    groupInput.value = draft.group
    descInput.value = draft.description
    bodyTextarea.value = draft.body
    updateDialectChipsUi()
    updatePreview()
    updateValidationAndConflicts(false)
    syncFooterUi()
  }

  const syncFooterUi = () => {
    const disabled = isBusy || isLoading
    const currentEntry = draft.id ? entries.find((e) => e.id === draft.id) || null : null
    const canRestore = Boolean(currentEntry && currentEntry.builtIn && currentEntry.isModified)
    const canDelete = Boolean(currentEntry && !currentEntry.builtIn)
    const canInsert = Boolean(
      typeof opts.onInsertTemplate === 'function' && draft.body.trim().length > 0
    )

    duplicateBtn.hidden = !currentEntry
    duplicateBtn.disabled = disabled || !currentEntry

    restoreBtn.hidden = !canRestore
    restoreBtn.disabled = disabled || !canRestore

    deleteBtn.hidden = !canDelete
    deleteBtn.disabled = disabled || !canDelete
    syncDeleteButtonUi()

    insertBtn.hidden = typeof opts.onInsertTemplate !== 'function'
    insertBtn.disabled = disabled || !canInsert

    saveBtn.disabled = disabled
    saveBtn.textContent = isBusy ? t('shared.liveTemplates.saving') : t('common.save')

    newBtn.disabled = disabled
    importBtn.disabled = disabled
    exportBtn.disabled = disabled || entries.length === 0
    resetAllBtn.disabled = disabled
    closeHeadBtn.disabled = isBusy
    enabledCheckbox.disabled = isBusy
    expandCheckbox.disabled = isBusy
    filterInput.disabled = isLoading
    scopeSelect.disabled = isLoading
    abbrInput.disabled = disabled
    groupInput.disabled = disabled
    descInput.disabled = disabled
    bodyTextarea.disabled = disabled
    importChooseBtn.disabled = disabled
    importModeSelect.disabled = disabled
    importTextarea.disabled = disabled
    importRunBtn.disabled = disabled
    importCancelBtn.disabled = isBusy
    for (const btn of tokenButtons) btn.disabled = disabled
    for (const btn of dialectButtons.values()) btn.disabled = disabled
    syncResetAllButtonUi()
  }

  const insertTokenAtCaret = (token) => {
    const value = bodyTextarea.value
    const start =
      typeof bodyTextarea.selectionStart === 'number' ? bodyTextarea.selectionStart : value.length
    const end =
      typeof bodyTextarea.selectionEnd === 'number' ? bodyTextarea.selectionEnd : start
    const nextValue = value.slice(0, start) + token + value.slice(end)
    const caret = start + token.length
    bodyTextarea.value = nextValue
    draft.body = nextValue
    if (typeof bodyTextarea.setSelectionRange === 'function') {
      bodyTextarea.setSelectionRange(caret, caret)
    }
    bodyTextarea.focus?.()
    updatePreview()
    updateValidationAndConflicts(false)
    syncFooterUi()
  }

  const matchesScopeFilter = (entry, scope) => {
    if (!scope || scope === 'all') return true
    if (scope === 'active') {
      return activeDialect ? matchesLiveTemplateDialect(entry.dialects, activeDialect).matched : true
    }
    if (scope === 'builtin') return Boolean(entry.builtIn)
    if (scope === 'custom') return !entry.builtIn
    if (scope === 'sql') {
      return (entry.dialects || []).some((d) => d === 'sql' || d === 'all')
    }
    return matchesLiveTemplateDialect(entry.dialects, scope).matched
  }

  const renderList = () => {
    countBadge.textContent = formatNumber(entries.length)
    listEl.textContent = ''

    if (isLoading) {
      const loadingEl = document.createElement('div')
      loadingEl.className = 'datanoa-lt-empty'
      loadingEl.textContent = t('common.loading')
      listEl.appendChild(loadingEl)
      syncFooterUi()
      return
    }

    const query = filterInput.value.trim().toLowerCase()
    const scope = scopeSelect.value || 'all'
    const filtered = entries.filter((entry) => {
      if (!matchesScopeFilter(entry, scope)) return false
      if (!query) return true
      const haystack = `${entry.abbreviation} ${entry.description || ''} ${entry.group || ''} ${(entry.dialects || []).join(' ')} ${entry.body || ''}`.toLowerCase()
      return haystack.includes(query)
    })

    if (filtered.length === 0) {
      const emptyEl = document.createElement('div')
      emptyEl.className = 'datanoa-lt-empty'
      emptyEl.textContent =
        query || scope !== 'all'
          ? t('shared.liveTemplates.emptyFiltered')
          : t('shared.liveTemplates.empty')
      listEl.appendChild(emptyEl)
      syncFooterUi()
      return
    }

    const groups = new Map()
    const fallbackGroup = t('shared.liveTemplates.groupGeneral')
    for (const entry of filtered) {
      const groupName =
        typeof entry.group === 'string' && entry.group.trim() ? entry.group.trim() : fallbackGroup
      if (!groups.has(groupName)) groups.set(groupName, [])
      groups.get(groupName).push(entry)
    }

    for (const [groupName, items] of groups.entries()) {
      const section = document.createElement('div')
      section.className = 'datanoa-lt-group'

      const groupLabelEl = document.createElement('div')
      groupLabelEl.className = 'datanoa-lt-group-label'
      groupLabelEl.textContent = groupName
      section.appendChild(groupLabelEl)

      for (const entry of items) {
        const row = document.createElement('div')
        row.className = 'datanoa-lt-row'
        row.dataset.id = entry.id
        if (draft.id === entry.id) row.classList.add('is-selected')
        if (entry.enabled === false) row.classList.add('is-disabled')

        const toggle = document.createElement('input')
        toggle.type = 'checkbox'
        toggle.className = 'datanoa-lt-row-toggle'
        toggle.checked = entry.enabled !== false
        toggle.disabled = isBusy || isLoading
        toggle.setAttribute(
          'aria-label',
          t('shared.liveTemplates.toggleTemplateAria', { abbr: entry.abbreviation })
        )
        toggle.addEventListener('change', () => {
          void toggleEntry(entry, toggle.checked)
        })

        const mainBtn = document.createElement('button')
        mainBtn.type = 'button'
        mainBtn.className = 'datanoa-lt-row-main'
        mainBtn.addEventListener('click', () => {
          if (isBusy || isLoading || !isAlive()) return
          clearConfirmStates()
          draft = makeDraftFromEntry(entry)
          syncFormFromDraft()
          renderList()
          setMobilePane('editor')
        })

        const abbrEl = document.createElement('span')
        abbrEl.className = 'datanoa-cs-badge datanoa-lt-abbr'
        abbrEl.textContent = entry.abbreviation

        const descEl = document.createElement('span')
        descEl.className = 'datanoa-lt-row-desc'
        descEl.textContent = entry.description || ''

        mainBtn.appendChild(abbrEl)
        mainBtn.appendChild(descEl)

        if (entry.builtIn && entry.isModified) {
          const mark = document.createElement('span')
          mark.className = 'datanoa-lt-mark'
          mark.dataset.mark = 'modified'
          mark.textContent = t('shared.liveTemplates.markModified')
          mainBtn.appendChild(mark)
        } else if (!entry.builtIn) {
          const mark = document.createElement('span')
          mark.className = 'datanoa-lt-mark'
          mark.dataset.mark = 'custom'
          mark.textContent = t('shared.liveTemplates.markCustom')
          mainBtn.appendChild(mark)
        }

        row.appendChild(toggle)
        row.appendChild(mainBtn)
        section.appendChild(row)
      }

      listEl.appendChild(section)
    }

    syncFooterUi()
  }

  const applyLocaleStrings = () => {
    titleEl.textContent = t('shared.liveTemplates.title')
    newBtn.textContent = t('shared.liveTemplates.newBtn')
    importBtn.textContent = t('shared.liveTemplates.importBtn')
    exportBtn.textContent = t('shared.liveTemplates.exportBtn')
    closeHeadBtn.textContent = t('common.close')

    enabledText.textContent = t('shared.liveTemplates.settingEnabled')
    expandText.textContent = t('shared.liveTemplates.settingExpandOnTab')

    importTitleEl.textContent = t('shared.liveTemplates.importTitle')
    importChooseBtn.textContent = t('shared.liveTemplates.importChooseFile')
    importModeSelect.setAttribute('aria-label', t('shared.liveTemplates.importModeAria'))
    modeMergeOpt.textContent = t('shared.liveTemplates.importModeMerge')
    modeReplaceOpt.textContent = t('shared.liveTemplates.importModeReplace')
    importTextarea.placeholder = t('shared.liveTemplates.importPastePlaceholder')
    importTextarea.setAttribute('aria-label', t('shared.liveTemplates.importPasteAria'))
    importCancelBtn.textContent = t('common.cancel')
    importRunBtn.textContent = t('shared.liveTemplates.importRunBtn')

    mobileListBtn.textContent = t('shared.liveTemplates.paneList')
    mobileEditorBtn.textContent = t('shared.liveTemplates.paneEditor')

    filterInput.placeholder = t('shared.liveTemplates.filterPlaceholder')
    filterInput.setAttribute('aria-label', t('shared.liveTemplates.filterAria'))
    scopeSelect.setAttribute('aria-label', t('shared.liveTemplates.scopeAria'))
    buildScopeOptions()

    abbrLabel.textContent = t('shared.liveTemplates.field.abbreviation')
    abbrInput.placeholder = t('shared.liveTemplates.placeholder.abbreviation')
    groupLabel.textContent = t('shared.liveTemplates.field.group')
    groupInput.placeholder = t('shared.liveTemplates.placeholder.group')
    descLabel.textContent = t('shared.liveTemplates.field.description')
    descInput.placeholder = t('shared.liveTemplates.placeholder.description')
    dialectsLabel.textContent = t('shared.liveTemplates.field.dialects')
    bodyLabel.textContent = t('shared.liveTemplates.field.body')
    bodyTextarea.placeholder = t('shared.liveTemplates.placeholder.body')
    previewTitleEl.textContent = t('shared.liveTemplates.preview.title')

    const allChip = dialectButtons.get('all')
    if (allChip) allChip.textContent = t('shared.liveTemplates.dialect.all')
    const sqlChip = dialectButtons.get('sql')
    if (sqlChip) sqlChip.textContent = t('shared.liveTemplates.dialect.allSql')
    for (const driver of DRIVER_OPTIONS) {
      const chip = dialectButtons.get(driver.id)
      if (chip) chip.textContent = driver.label
    }

    duplicateBtn.textContent = t('shared.liveTemplates.duplicateBtn')
    restoreBtn.textContent = t('shared.liveTemplates.restoreDefaultBtn')
    insertBtn.textContent = t('shared.liveTemplates.insertBtn')

    setMobilePane(mobilePane)
    updatePreview()
    updateValidationAndConflicts(false)
    renderList()
  }

  // RPC actions
  const notifyTemplatesChanged = () => {
    if (typeof opts.onTemplatesChanged === 'function') {
      opts.onTemplatesChanged(entries.slice(), revision)
    }
  }

  const loadTemplates = async () => {
    const seq = ++loadSeq
    isLoading = true
    renderList()
    try {
      const res = await opts.requestPlugin('liveTemplates.list', {})
      if (!isAlive() || seq !== loadSeq) return
      entries = Array.isArray(res?.entries) ? res.entries : []
      revision = typeof res?.revision === 'number' ? res.revision : revision
      isLoading = false
      if (!initialSelectedSql) {
        if (draft.id) {
          const match = entries.find((e) => e.id === draft.id)
          draft = match
            ? makeDraftFromEntry(match)
            : entries[0]
              ? makeDraftFromEntry(entries[0])
              : makeNewDraft(activeDialect)
        } else if (entries.length > 0) {
          draft = makeDraftFromEntry(entries[0])
        }
      }
      setNotice('status', '')
      syncFormFromDraft()
      renderList()
    } catch (err) {
      if (!isAlive() || seq !== loadSeq) return
      isLoading = false
      setNotice('alert', t('shared.liveTemplates.loadFailed', { message: describeError(err) }))
      renderList()
    }
  }

  const saveDraft = async () => {
    if (isBusy || isLoading || !isAlive()) return
    const ok = updateValidationAndConflicts(true)
    if (!ok) {
      if (abbrErrorEl.textContent) abbrInput.focus?.()
      else bodyTextarea.focus?.()
      return
    }

    isBusy = true
    clearConfirmStates()
    syncFooterUi()
    try {
      const payload = {
        ...(draft.id ? { id: draft.id } : {}),
        abbreviation: draft.abbreviation.trim(),
        description: draft.description.trim(),
        body: draft.body,
        dialects: normalizeLiveTemplateDialects(draft.dialects),
        group: draft.group.trim(),
        enabled: draft.enabled,
      }
      const res = await opts.requestPlugin('liveTemplates.save', payload)
      if (!isAlive()) return
      if (Array.isArray(res?.entries)) {
        entries = res.entries
      } else if (res?.entry) {
        const idx = entries.findIndex((e) => e.id === res.entry.id)
        if (idx >= 0) entries[idx] = res.entry
        else entries = [...entries, res.entry]
      }
      if (typeof res?.revision === 'number') revision = res.revision
      if (res?.entry) {
        draft = makeDraftFromEntry(res.entry)
      }
      setNotice('status', t('shared.liveTemplates.savedNotice', { abbr: draft.abbreviation }))
      notifyTemplatesChanged()
      syncFormFromDraft()
    } catch (err) {
      if (!isAlive()) return
      setNotice('alert', t('shared.liveTemplates.saveFailed', { message: describeError(err) }))
    } finally {
      isBusy = false
      if (isAlive()) renderList()
    }
  }

  const toggleEntry = async (entry, nextEnabled) => {
    if (isBusy || isLoading || !isAlive()) return
    isBusy = true
    syncFooterUi()
    try {
      const res = await opts.requestPlugin('liveTemplates.toggle', {
        id: entry.id,
        enabled: Boolean(nextEnabled),
      })
      if (!isAlive()) return
      const updated = res?.entry || { ...entry, enabled: Boolean(nextEnabled) }
      entries = entries.map((item) => (item.id === entry.id ? updated : item))
      if (typeof res?.revision === 'number') revision = res.revision
      if (draft.id === entry.id) {
        draft.enabled = updated.enabled !== false
        draft.isModified = Boolean(updated.isModified)
      }
      notifyTemplatesChanged()
    } catch (err) {
      if (!isAlive()) return
      setNotice('alert', t('shared.liveTemplates.saveFailed', { message: describeError(err) }))
    } finally {
      isBusy = false
      if (isAlive()) {
        updateValidationAndConflicts(false)
        renderList()
      }
    }
  }

  const deleteCurrent = async () => {
    if (isBusy || isLoading || !isAlive() || !draft.id) return
    const targetId = draft.id
    const targetAbbr = draft.abbreviation
    isBusy = true
    clearConfirmStates()
    syncFooterUi()
    try {
      const res = await opts.requestPlugin('liveTemplates.delete', { id: targetId })
      if (!isAlive()) return
      entries = entries.filter((item) => item.id !== targetId)
      if (typeof res?.revision === 'number') revision = res.revision
      draft = entries[0] ? makeDraftFromEntry(entries[0]) : makeNewDraft(activeDialect)
      setNotice('status', t('shared.liveTemplates.deletedNotice', { abbr: targetAbbr }))
      notifyTemplatesChanged()
      syncFormFromDraft()
    } catch (err) {
      if (!isAlive()) return
      setNotice('alert', t('shared.liveTemplates.deleteFailed', { message: describeError(err) }))
    } finally {
      isBusy = false
      if (isAlive()) renderList()
    }
  }

  const resetBuiltIns = async (id) => {
    if (isBusy || isLoading || !isAlive()) return
    isBusy = true
    clearConfirmStates()
    syncFooterUi()
    try {
      const res = await opts.requestPlugin(
        'liveTemplates.resetBuiltIns',
        id ? { id } : {}
      )
      if (!isAlive()) return
      if (Array.isArray(res?.entries)) entries = res.entries
      if (typeof res?.revision === 'number') revision = res.revision
      if (id) {
        const refreshed = entries.find((e) => e.id === id)
        if (refreshed) draft = makeDraftFromEntry(refreshed)
        setNotice(
          'status',
          t('shared.liveTemplates.restoredOneNotice', { abbr: draft.abbreviation })
        )
      } else {
        if (draft.id) {
          const refreshed = entries.find((e) => e.id === draft.id)
          if (refreshed) draft = makeDraftFromEntry(refreshed)
        }
        setNotice('status', t('shared.liveTemplates.resetAllNotice'))
      }
      notifyTemplatesChanged()
      syncFormFromDraft()
    } catch (err) {
      if (!isAlive()) return
      setNotice('alert', t('shared.liveTemplates.resetFailed', { message: describeError(err) }))
    } finally {
      isBusy = false
      if (isAlive()) renderList()
    }
  }

  const runImportFromText = async (rawText) => {
    if (isBusy || isLoading || !isAlive()) return
    const templates = parseImportJson(rawText)
    if (!templates) {
      setNotice('alert', t('shared.liveTemplates.importInvalid'))
      return
    }
    const mode = importModeSelect.value === 'replace-custom' ? 'replace-custom' : 'merge'
    isBusy = true
    clearConfirmStates()
    syncFooterUi()
    try {
      const res = await opts.requestPlugin('liveTemplates.import', { templates, mode })
      if (!isAlive()) return
      if (Array.isArray(res?.entries)) entries = res.entries
      if (typeof res?.revision === 'number') revision = res.revision
      const imported = typeof res?.imported === 'number' ? res.imported : 0
      const skipped = typeof res?.skipped === 'number' ? res.skipped : 0
      importPanel.hidden = true
      importTextarea.value = ''
      setNotice(
        'status',
        t('shared.liveTemplates.importResult', {
          imported: formatNumber(imported),
          skipped: formatNumber(skipped),
        })
      )
      if (draft.id) {
        const match = entries.find((e) => e.id === draft.id)
        if (match) draft = makeDraftFromEntry(match)
      }
      notifyTemplatesChanged()
      syncFormFromDraft()
    } catch (err) {
      if (!isAlive()) return
      setNotice('alert', t('shared.liveTemplates.importFailed', { message: describeError(err) }))
    } finally {
      isBusy = false
      if (isAlive()) renderList()
    }
  }

  const exportTemplates = () => {
    if (isBusy || isLoading || !isAlive() || entries.length === 0) return
    const payload = {
      version: 1,
      templates: entries.map((entry) => ({
        abbreviation: entry.abbreviation,
        description: entry.description || '',
        body: entry.body,
        dialects: normalizeLiveTemplateDialects(entry.dialects),
        ...(entry.group ? { group: entry.group } : {}),
        enabled: entry.enabled !== false,
      })),
    }
    const json = JSON.stringify(payload, null, 2)
    try {
      const blob = new Blob([json], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = EXPORT_FILENAME
      link.style.display = 'none'
      document.body?.appendChild(link)
      link.click()
      if (typeof link.remove === 'function') link.remove()
      else if (link.parentNode) link.parentNode.removeChild(link)
      URL.revokeObjectURL(url)
      setNotice(
        'status',
        tp('shared.liveTemplates.exportedNotice', payload.templates.length, {
          count: formatNumber(payload.templates.length),
        })
      )
    } catch (err) {
      setNotice('alert', t('shared.liveTemplates.exportFailed', { message: describeError(err) }))
    }
  }

  const persistSettingToggle = async (key, nextValue) => {
    if (isBusy || !isAlive()) return
    if (key === 'liveTemplatesEnabled') settingsEnabled = Boolean(nextValue)
    else settingsExpandOnTab = Boolean(nextValue)
    try {
      await saveOrcaSettingsPatch({ [key]: Boolean(nextValue) })
    } catch (err) {
      if (isAlive()) {
        setNotice('alert', t('shared.liveTemplates.saveFailed', { message: describeError(err) }))
      }
    }
    if (typeof opts.onSettingsChanged === 'function') {
      opts.onSettingsChanged({
        enabled: settingsEnabled,
        expandOnTab: settingsExpandOnTab,
      })
    }
  }

  // Event listeners
  enabledCheckbox.addEventListener('change', () => {
    void persistSettingToggle('liveTemplatesEnabled', enabledCheckbox.checked)
  })

  expandCheckbox.addEventListener('change', () => {
    void persistSettingToggle('liveTemplatesExpandOnTab', expandCheckbox.checked)
  })

  newBtn.addEventListener('click', () => {
    if (isBusy || isLoading || !isAlive()) return
    clearConfirmStates()
    draft = makeNewDraft(activeDialect, initialSelectedSql)
    syncFormFromDraft()
    renderList()
    setMobilePane('editor')
    abbrInput.focus?.()
  })

  importBtn.addEventListener('click', () => {
    if (isBusy || isLoading || !isAlive()) return
    clearConfirmStates()
    importPanel.hidden = !importPanel.hidden
    if (!importPanel.hidden) {
      importTextarea.focus?.()
    }
    syncFooterUi()
  })

  importChooseBtn.addEventListener('click', () => {
    if (isBusy || isLoading || !isAlive()) return
    importFileInput.value = ''
    importFileInput.click()
  })

  importFileInput.addEventListener('change', () => {
    const file = importFileInput.files && importFileInput.files[0]
    if (!file) return
    if (typeof file.text === 'function') {
      void file.text().then((text) => runImportFromText(text))
    }
  })

  importCancelBtn.addEventListener('click', () => {
    if (isBusy || !isAlive()) return
    importPanel.hidden = true
    importTextarea.value = ''
  })

  importRunBtn.addEventListener('click', () => {
    void runImportFromText(importTextarea.value)
  })

  exportBtn.addEventListener('click', () => {
    exportTemplates()
  })

  resetAllBtn.addEventListener('click', () => {
    if (isBusy || isLoading || !isAlive()) return
    if (!confirmingResetAll) {
      clearConfirmStates()
      confirmingResetAll = true
      syncResetAllButtonUi()
      resetAllConfirmTimer = setTimeout(() => {
        resetAllConfirmTimer = null
        if (!isAlive()) return
        confirmingResetAll = false
        syncResetAllButtonUi()
      }, CONFIRM_TIMEOUT_MS)
      return
    }
    void resetBuiltIns(undefined)
  })

  resetAllBtn.addEventListener('blur', () => {
    if (!confirmingResetAll) return
    resetAllConfirmTimer = clearTimer(resetAllConfirmTimer)
    confirmingResetAll = false
    syncResetAllButtonUi()
  })

  closeHeadBtn.addEventListener('click', () => {
    if (isBusy || !isAlive()) return
    closeModalSafe()
  })

  mobileListBtn.addEventListener('click', () => setMobilePane('list'))
  mobileEditorBtn.addEventListener('click', () => setMobilePane('editor'))

  filterInput.addEventListener('input', () => {
    if (!isAlive()) return
    renderList()
  })

  scopeSelect.addEventListener('change', () => {
    if (!isAlive()) return
    renderList()
  })

  abbrInput.addEventListener('input', () => {
    draft.abbreviation = abbrInput.value
    updateValidationAndConflicts(false)
  })

  groupInput.addEventListener('input', () => {
    draft.group = groupInput.value
  })

  descInput.addEventListener('input', () => {
    draft.description = descInput.value
  })

  bodyTextarea.addEventListener('input', () => {
    draft.body = bodyTextarea.value
    updatePreview()
    updateValidationAndConflicts(false)
    syncFooterUi()
  })

  duplicateBtn.addEventListener('click', () => {
    if (isBusy || isLoading || !isAlive()) return
    clearConfirmStates()
    const baseAbbr = draft.abbreviation.trim()
    const copyAbbr = baseAbbr ? `${baseAbbr}_copy`.slice(0, LIVE_TEMPLATE_ABBR_MAX) : ''
    draft = {
      ...draft,
      id: null,
      builtIn: false,
      isModified: false,
      abbreviation: copyAbbr,
    }
    syncFormFromDraft()
    renderList()
    abbrInput.focus?.()
  })

  restoreBtn.addEventListener('click', () => {
    if (isBusy || isLoading || !isAlive() || !draft.id) return
    void resetBuiltIns(draft.id)
  })

  deleteBtn.addEventListener('click', () => {
    if (isBusy || isLoading || !isAlive() || !draft.id) return
    if (confirmingDeleteId !== draft.id) {
      clearConfirmStates()
      confirmingDeleteId = draft.id
      syncDeleteButtonUi()
      deleteConfirmTimer = setTimeout(() => {
        deleteConfirmTimer = null
        if (!isAlive()) return
        confirmingDeleteId = null
        syncDeleteButtonUi()
      }, CONFIRM_TIMEOUT_MS)
      return
    }
    void deleteCurrent()
  })

  deleteBtn.addEventListener('blur', () => {
    if (!confirmingDeleteId) return
    deleteConfirmTimer = clearTimer(deleteConfirmTimer)
    confirmingDeleteId = null
    syncDeleteButtonUi()
  })

  insertBtn.addEventListener('click', () => {
    if (isBusy || isLoading || !isAlive() || typeof opts.onInsertTemplate !== 'function') return
    if (!draft.body.trim()) return
    const existing = draft.id ? entries.find((e) => e.id === draft.id) : null
    const entryToInsert = {
      id: existing ? existing.id : 'draft',
      abbreviation: draft.abbreviation.trim() || (existing ? existing.abbreviation : ''),
      description: draft.description.trim(),
      body: draft.body,
      dialects: normalizeLiveTemplateDialects(draft.dialects),
      ...(draft.group.trim() ? { group: draft.group.trim() } : {}),
      enabled: draft.enabled,
      builtIn: existing ? Boolean(existing.builtIn) : false,
      isModified: existing ? Boolean(existing.isModified) : false,
      createdAt: existing ? existing.createdAt : Date.now(),
      updatedAt: existing ? existing.updatedAt : Date.now(),
    }
    closeModalSafe(false)
    opts.onInsertTemplate(entryToInsert)
  })

  saveBtn.addEventListener('click', () => {
    void saveDraft()
  })

  const onStandaloneKeyDown = (e) => {
    if (isClosed || e.isComposing) return
    if (e.key === 'Escape') {
      if (isBusy) return
      e.preventDefault()
      e.stopPropagation()
      if (typeof e.stopImmediatePropagation === 'function') {
        e.stopImmediatePropagation()
      }
      closeModalSafe()
      return
    }
    if (e.key === 'Tab' && standaloneOverlay) {
      const focusables = Array.from(modal.querySelectorAll(FOCUSABLE_SELECTOR)).filter((node) =>
        isElementVisible(node, standaloneOverlay)
      )
      if (focusables.length === 0) return
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      const active = document.activeElement
      if (e.shiftKey && (active === first || !modal.contains(active))) {
        e.preventDefault()
        last.focus?.()
      } else if (!e.shiftKey && (active === last || !modal.contains(active))) {
        e.preventDefault()
        first.focus?.()
      }
    }
  }

  // Mount via Studio host or standalone overlay
  if (typeof opts.mountModal === 'function') {
    const mounted = opts.mountModal(
      modal,
      () => {
        if (isBusy) return false
        dispose()
        return true
      },
      dispose
    )
    if (mounted === null) {
      dispose()
    }
  } else if (typeof document !== 'undefined' && document.body) {
    standaloneOverlay = document.createElement('div')
    standaloneOverlay.className = 'datanoa-lt-overlay'
    standaloneOverlay.tabIndex = -1
    standaloneOverlay.addEventListener('click', (e) => {
      if (e.target === standaloneOverlay && !isBusy) {
        closeModalSafe()
      }
    })
    standaloneOverlay.appendChild(modal)
    document.body.appendChild(standaloneOverlay)
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('keydown', onStandaloneKeyDown, true)
    }
  }

  if (!isClosed) {
    mountedAttached = Boolean(modal.isConnected)
    applyLocaleStrings()
    syncFormFromDraft()
    void loadTemplates()
    focusTimer = setTimeout(() => {
      focusTimer = null
      if (!isAlive()) return
      if (initialSelectedSql) abbrInput.focus?.()
      else filterInput.focus?.()
    }, 50)
  }

  return {
    close() {
      if (isBusy) return
      closeModalSafe()
    },
    isOpen() {
      return isAlive()
    },
    isBusy() {
      return isBusy
    },
    refreshLocale() {
      if (!isAlive()) return
      applyLocaleStrings()
    },
  }
}
