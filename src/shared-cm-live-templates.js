// UI-only CodeMirror 6 adapter for Live Templates (CompletionSource, Tab expander, safe info preview, and fallback keymap).

import {
  EditorView,
  Prec,
  acceptCompletion,
  clearSnippet,
  closeCompletion,
  completionStatus,
  hasNextSnippetField,
  hasPrevSnippetField,
  keymap,
  nextSnippetField,
  prevSnippetField,
  snippet,
} from '../vendor/codemirror.js'
import {
  compileLiveTemplateToCmSnippet,
  extractLiveTemplateTokenAtCursor,
  isCursorInsideSqlCommentOrString,
  matchLiveTemplatesForPrefix,
  resolveExactLiveTemplateMatch,
} from './shared-live-templates.js'
import { t } from './shared-i18n.js'

export function hasActiveLiveTemplateSnippet(state) {
  if (!state) return false
  return hasNextSnippetField(state) || hasPrevSnippetField(state)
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

/**
 * Workaround for @codemirror/autocomplete 6.20.4 Snippet.parse ordering quirk where `${0}` (seq=1e9)
 * gets spliced ahead of unnumbered `${var_name}` (seq=null) fields. Assigning sequential numbers
 * to unnumbered fields preserves linked placeholders while ensuring `${0}` stays last.
 */
function normalizeSnippetOrderForCm6(compiled) {
  if (!compiled.includes('${0}')) return compiled

  const numbered = []
  let maxSeq = 0
  let hasUnnumbered = false
  let i = 0
  const len = compiled.length
  while (i < len) {
    if (compiled[i] === '\\' && i + 1 < len) {
      i += 2
      continue
    }
    if (compiled[i] === '$' && i + 1 < len && compiled[i + 1] === '{') {
      const closeIdx = findClosingBraceOnLine(compiled, i + 1)
      if (closeIdx > i + 1) {
        const inner = compiled.slice(i + 2, closeIdx)
        const numMatch = /^(\d+)(?::[\s\S]*)?$/.exec(inner)
        if (numMatch) {
          const n = Number.parseInt(numMatch[1], 10)
          if (n > maxSeq) maxSeq = n
        } else {
          hasUnnumbered = true
        }
        i = closeIdx + 1
        continue
      }
    }
    i += 1
  }

  if (!hasUnnumbered) return compiled

  const nameToSeq = new Map()
  let nextSeq = maxSeq + 1
  let out = ''
  i = 0
  while (i < len) {
    if (compiled[i] === '\\' && i + 1 < len) {
      out += compiled[i] + compiled[i + 1]
      i += 2
      continue
    }
    if (compiled[i] === '$' && i + 1 < len && compiled[i + 1] === '{') {
      const closeIdx = findClosingBraceOnLine(compiled, i + 1)
      if (closeIdx > i + 1) {
        const inner = compiled.slice(i + 2, closeIdx)
        if (/^\d+(?::[\s\S]*)?$/.test(inner)) {
          out += `\${${inner}}`
        } else {
          const cleanName = inner.replace(/\\([{}])/g, '$1').replace(/[{}]/g, '')
          let seq
          if (cleanName === '') {
            seq = nextSeq++
          } else {
            seq = nameToSeq.get(cleanName)
            if (seq === undefined) {
              seq = nextSeq++
              nameToSeq.set(cleanName, seq)
            }
          }
          out += `\${${seq}:${cleanName}}`
        }
        i = closeIdx + 1
        continue
      }
    }
    out += compiled[i]
    i += 1
  }
  void numbered
  return out
}

function formatLiveTemplatePreview(body, context) {
  const compiled = compileLiveTemplateToCmSnippet(body, context)
  let out = ''
  let i = 0
  const len = compiled.length

  while (i < len) {
    if (compiled[i] === '\\' && i + 1 < len) {
      const next = compiled[i + 1]
      if (next === '{' || next === '}' || next === '$') {
        out += next
        i += 2
        continue
      }
    }
    if (compiled[i] === '$' && i + 1 < len && compiled[i + 1] === '{') {
      const closeIdx = findClosingBraceOnLine(compiled, i + 1)
      if (closeIdx > i + 1) {
        const inner = compiled.slice(i + 2, closeIdx)
        const numMatch = /^(\d+)(?::([\s\S]*))?$/.exec(inner)
        if (numMatch) {
          if (numMatch[1] !== '0') {
            out += numMatch[2] ?? ''
          }
        } else {
          out += inner.replace(/\\([{}])/g, '$1')
        }
        i = closeIdx + 1
        continue
      }
    }
    out += compiled[i]
    i += 1
  }

  return out
}

const PREVIEW_SQL_KEYWORDS = new Set([
  'SELECT', 'FROM', 'WHERE', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'OUTER', 'FULL', 'CROSS', 'ON',
  'AS', 'AND', 'OR', 'NOT', 'IN', 'IS', 'NULL', 'ORDER', 'BY', 'GROUP', 'HAVING', 'LIMIT',
  'OFFSET', 'TOP', 'FETCH', 'NEXT', 'ROWS', 'ONLY', 'INSERT', 'INTO', 'VALUES', 'UPDATE',
  'SET', 'DELETE', 'CREATE', 'TABLE', 'INDEX', 'ALTER', 'DROP', 'WITH', 'DISTINCT', 'COUNT',
  'SUM', 'AVG', 'MIN', 'MAX', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'UNION', 'ALL', 'ASC',
  'DESC', 'BEGIN', 'COMMIT', 'ROLLBACK', 'TRANSACTION', 'EXPLAIN', 'ANALYZE', 'USING',
  'PRIMARY', 'KEY', 'FOREIGN', 'REFERENCES', 'DEFAULT', 'CONSTRAINT', 'RETURNING', 'UPSERT',
  'CONFLICT', 'DO', 'NOTHING', 'OVER', 'PARTITION', 'ROW_NUMBER', 'EXISTS', 'BETWEEN', 'LIKE',
])

function renderPreviewCodeTokens(codeEl, text) {
  const src = String(text ?? '')
  const len = src.length
  let i = 0
  let plainBuf = ''
  const flushPlain = () => {
    if (!plainBuf) return
    codeEl.appendChild(document.createTextNode(plainBuf))
    plainBuf = ''
  }
  const appendSpan = (cls, val) => {
    flushPlain()
    const span = document.createElement('span')
    span.className = cls
    span.textContent = val
    codeEl.appendChild(span)
  }

  while (i < len) {
    const ch = src[i]
    if (ch === '-' && src[i + 1] === '-') {
      const nl = src.indexOf('\n', i + 2)
      const end = nl < 0 ? len : nl
      appendSpan('cm-lt-tok-cmt', src.slice(i, end))
      i = end
      continue
    }
    if (ch === '/' && src[i + 1] === '*') {
      const close = src.indexOf('*/', i + 2)
      const end = close < 0 ? len : close + 2
      appendSpan('cm-lt-tok-cmt', src.slice(i, end))
      i = end
      continue
    }
    if (ch === "'" || ch === '"') {
      let j = i + 1
      while (j < len) {
        if (src[j] === ch) {
          if (src[j + 1] === ch) {
            j += 2
            continue
          }
          j += 1
          break
        }
        j += 1
      }
      appendSpan('cm-lt-tok-str', src.slice(i, j))
      i = j
      continue
    }
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_$]/.test(src[i - 1]))) {
      let j = i + 1
      while (j < len && /[0-9._]/.test(src[j])) j += 1
      appendSpan('cm-lt-tok-num', src.slice(i, j))
      i = j
      continue
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1
      while (j < len && /[A-Za-z0-9_]/.test(src[j])) j += 1
      const word = src.slice(i, j)
      if (PREVIEW_SQL_KEYWORDS.has(word.toUpperCase())) {
        appendSpan('cm-lt-tok-kw', word)
      } else {
        plainBuf += word
      }
      i = j
      continue
    }
    plainBuf += ch
    i += 1
  }
  flushPlain()
}

function createLiveTemplateInfoCard(entry, context) {
  if (typeof document === 'undefined') return null

  const card = document.createElement('div')
  card.className = 'cm-lt-info-card'

  const head = document.createElement('div')
  head.className = 'cm-lt-info-head'

  const abbrEl = document.createElement('span')
  abbrEl.className = 'cm-lt-info-abbr'
  abbrEl.textContent = entry.abbreviation
  head.appendChild(abbrEl)

  if (entry.description) {
    const descEl = document.createElement('span')
    descEl.className = 'cm-lt-info-desc'
    descEl.textContent = entry.description
    head.appendChild(descEl)
  }

  if (Array.isArray(entry.dialects) && entry.dialects.length > 0) {
    const scopeEl = document.createElement('span')
    scopeEl.className = 'cm-lt-info-scope'
    scopeEl.textContent = entry.dialects.join(', ').toUpperCase()
    head.appendChild(scopeEl)
  }

  card.appendChild(head)

  const code = document.createElement('pre')
  code.className = 'cm-lt-info-code'
  renderPreviewCodeTokens(code, formatLiveTemplatePreview(entry.body, context))
  card.appendChild(code)

  return card
}

export function expandLiveTemplateInView(view, template, context, range) {
  if (!view || !view.state || typeof view.dispatch !== 'function') return false
  const body = typeof template?.body === 'string' ? template.body : ''
  if (!body) return false

  const docLen = view.state.doc.length
  const sel = view.state.selection.main
  const from =
    range && typeof range.from === 'number' && Number.isFinite(range.from)
      ? Math.max(0, Math.min(docLen, Math.trunc(range.from)))
      : sel.from
  const rawTo =
    range && typeof range.to === 'number' && Number.isFinite(range.to)
      ? Math.max(0, Math.min(docLen, Math.trunc(range.to)))
      : sel.to
  const to = Math.max(from, rawTo)

  const selectionText =
    context && typeof context.selection === 'string'
      ? context.selection
      : !range && !sel.empty
        ? view.state.sliceDoc(sel.from, sel.to)
        : ''

  if (completionStatus(view.state) === 'active') {
    closeCompletion(view)
  }
  if (hasActiveLiveTemplateSnippet(view.state)) {
    clearSnippet(view)
  }

  const compiled = compileLiveTemplateToCmSnippet(body, {
    ...(context && typeof context === 'object' ? context : {}),
    selection: selectionText,
  })
  const cmSnippetText = normalizeSnippetOrderForCm6(compiled)
  snippet(cmSnippetText)(view, null, from, to)
  return true
}

export function createLiveTemplateCompletionSource(options) {
  const getTemplates = options?.getTemplates
  const getDialect = options?.getDialect
  const getEnabled = options?.getEnabled
  const getContext = options?.getContext
  const onBeforeExpand = options?.onBeforeExpand

  return (context) => {
    if (typeof getEnabled === 'function' && !getEnabled()) return null
    const templates = typeof getTemplates === 'function' ? getTemplates() : null
    if (!Array.isArray(templates) || templates.length === 0) return null

    const dialect = typeof getDialect === 'function' ? String(getDialect() || '') : ''
    const docText = context.state.doc.toString()
    const pos = context.pos
    if (pos < 0 || pos > docText.length) return null

    if (isCursorInsideSqlCommentOrString(docText, pos, dialect)) return null
    if (pos < docText.length && /[A-Za-z0-9_]/.test(docText[pos])) return null

    const tokenInfo = extractLiveTemplateTokenAtCursor(docText, pos, dialect)
    if (!context.explicit && !tokenInfo) {
      return null
    }
    if (context.explicit && !tokenInfo) {
      const before = docText.slice(0, pos)
      if (/(?:[.@:#]|["`[])$/.test(before) || /\.[A-Za-z0-9_$-]*$/.test(before)) {
        return null
      }
      if (pos > 0 && /[A-Za-z0-9_$-]/.test(docText[pos - 1])) {
        return null
      }
    }

    const from = tokenInfo ? tokenInfo.from : pos
    const to = tokenInfo ? tokenInfo.to : pos
    const prefix = tokenInfo ? tokenInfo.token : ''
    const matches = matchLiveTemplatesForPrefix(
      templates,
      prefix,
      dialect,
      Boolean(context.explicit)
    )
    if (matches.length === 0) return null

    const detailLabel = t('studio.cm.completion.liveTemplate')
    const previewCtx = typeof getContext === 'function' ? getContext() : undefined

    const completionOptions = matches.map(({ entry, boost }) => ({
      label: entry.abbreviation,
      type: 'snippet',
      detail: detailLabel,
      boost,
      info: () => createLiveTemplateInfoCard(entry, previewCtx),
      apply: (view, _completion, applyFrom, applyTo) => {
        if (typeof onBeforeExpand === 'function') {
          onBeforeExpand(view)
        }
        const liveCtx = typeof getContext === 'function' ? getContext() : undefined
        expandLiveTemplateInView(view, entry, liveCtx, { from: applyFrom, to: applyTo })
      },
    }))

    return {
      from,
      to,
      options: completionOptions,
      validFor: context.explicit
        ? /^[A-Za-z0-9_$-]*$/
        : /^[A-Za-z0-9_$][A-Za-z0-9_$-]*$/,
    }
  }
}

export function tryExpandExactLiveTemplateAtCursor(view, options) {
  if (!view || !view.state || view.state.readOnly) return false
  if (typeof options?.getEnabled === 'function' && !options.getEnabled()) return false
  if (typeof options?.getExpandOnTab === 'function' && !options.getExpandOnTab()) return false

  const sel = view.state.selection.main
  if (!sel.empty) return false

  const templates = typeof options?.getTemplates === 'function' ? options.getTemplates() : null
  if (!Array.isArray(templates) || templates.length === 0) return false

  const dialect = typeof options?.getDialect === 'function' ? String(options.getDialect() || '') : ''
  const docText = view.state.doc.toString()
  const tokenInfo = extractLiveTemplateTokenAtCursor(docText, sel.head, dialect)
  if (!tokenInfo) return false

  const matched = resolveExactLiveTemplateMatch(templates, tokenInfo.token, dialect)
  if (!matched) return false

  if (typeof options?.onBeforeExpand === 'function') {
    options.onBeforeExpand(view)
  }
  const ctx = typeof options?.getContext === 'function' ? options.getContext() : undefined
  return expandLiveTemplateInView(view, matched, ctx, {
    from: tokenInfo.from,
    to: tokenInfo.to,
  })
}

export function createCmLiveTemplatesExtension(options = {}) {
  const isModalMode =
    typeof options?.isModalMode === 'function' ? options.isModalMode : () => false

  const handleTab = (view) => {
    if (view.state.readOnly || isModalMode(view)) return false
    if (completionStatus(view.state) === 'active') {
      if (acceptCompletion(view)) return true
      if (hasNextSnippetField(view.state)) {
        closeCompletion(view)
        if (nextSnippetField(view)) return true
      }
      if (tryExpandExactLiveTemplateAtCursor(view, options)) {
        closeCompletion(view)
        return true
      }
      return false
    }
    if (hasNextSnippetField(view.state) && nextSnippetField(view)) {
      return true
    }
    return tryExpandExactLiveTemplateAtCursor(view, options)
  }

  const handleShiftTab = (view) => {
    if (view.state.readOnly || isModalMode(view)) return false
    if (hasPrevSnippetField(view.state)) {
      return prevSnippetField(view)
    }
    return false
  }

  const handleEscape = (view) => {
    if (hasActiveLiveTemplateSnippet(view.state)) {
      return clearSnippet(view)
    }
    return false
  }

  const baseTheme = EditorView.baseTheme({
    '.cm-completionIcon-snippet': {
      '&:after': {
        content: "'{}'",
        fontFamily: 'var(--mono-font, var(--mono, ui-monospace, monospace))',
        fontSize: '78%',
        fontWeight: '600',
        color: 'var(--muted, var(--t2, var(--orca-muted-foreground, #8c8c8c)))',
      },
    },
    '.cm-snippetField': {
      borderRadius: '4px',
      backgroundColor:
        'color-mix(in srgb, var(--border-hi, var(--border-strong, var(--orca-border, #a1a1aa))) 22%, transparent)',
      outline:
        '1px solid color-mix(in srgb, var(--border-hi, var(--border-strong, var(--orca-border, #a1a1aa))) 55%, transparent)',
    },
    '.cm-snippetFieldPosition': {
      borderLeft:
        '1.5px solid var(--text, var(--t1, var(--orca-foreground, #e6e6e6)))',
    },
    '.cm-lt-info-card': {
      display: 'flex',
      flexDirection: 'column',
      gap: '8px',
      padding: '8px 12px',
      maxWidth: '420px',
      backgroundColor: 'var(--popover, var(--orca-popover, var(--surface, #000000)))',
      color: 'var(--text, var(--t1, var(--orca-foreground, #e6e6e6)))',
    },
    '.cm-lt-info-head': {
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      paddingBottom: '8px',
      borderBottom: '1px solid var(--border, var(--orca-border, rgba(255, 255, 255, 0.12)))',
      fontSize: '11.5px',
    },
    '.cm-lt-info-abbr': {
      fontFamily: 'var(--mono-font, var(--mono, ui-monospace, monospace))',
      fontWeight: '600',
      padding: '0 4px',
      borderRadius: '4px',
      border: '1px solid var(--border-strong, var(--border-hi, var(--orca-border, rgba(255, 255, 255, 0.2))))',
      backgroundColor: 'var(--surface, var(--orca-background, transparent))',
    },
    '.cm-lt-info-desc': {
      flex: '1 1 auto',
      minWidth: '0',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      color: 'var(--muted, var(--t2, var(--orca-muted-foreground, #9ca3af)))',
    },
    '.cm-lt-info-scope': {
      fontFamily: 'var(--mono-font, var(--mono, ui-monospace, monospace))',
      fontSize: '10.5px',
      fontVariantNumeric: 'tabular-nums',
      color: 'var(--muted, var(--t2, var(--orca-muted-foreground, #9ca3af)))',
    },
    '.cm-lt-info-code': {
      margin: '0',
      padding: '0',
      fontFamily: 'var(--mono-font, var(--mono, ui-monospace, monospace))',
      fontSize: '11.5px',
      lineHeight: '1.45',
      whiteSpace: 'pre-wrap',
      wordBreak: 'break-word',
      color: 'var(--text, var(--t1, var(--orca-foreground, #e6e6e6)))',
    },
    '.cm-lt-tok-kw': {
      color: 'var(--cm-kw, var(--text, var(--t1, #e6e6e6)))',
      fontWeight: '600',
    },
    '.cm-lt-tok-str': {
      color: 'var(--cm-str, var(--text, var(--t1, #e6e6e6)))',
    },
    '.cm-lt-tok-num': {
      color: 'var(--cm-num, var(--text, var(--t1, #e6e6e6)))',
    },
    '.cm-lt-tok-cmt': {
      color: 'var(--cm-cmt, var(--muted, var(--t2, #9ca3af)))',
      fontStyle: 'italic',
    },
  })

  return [
    baseTheme,
    Prec.high(
      keymap.of([
        { key: 'Tab', run: handleTab },
        { key: 'Shift-Tab', run: handleShiftTab },
        { key: 'Escape', run: handleEscape },
      ])
    ),
  ]
}
