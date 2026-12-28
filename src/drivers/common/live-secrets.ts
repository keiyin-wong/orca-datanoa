/**
 * Secrets this worker process currently holds for JumpServer logins. Pattern-based scrubbing
 * cannot recognise a temporary database user or password, so the text scrubbers also remove
 * these exact values. They live in memory only.
 */
const MAX_LIVE_SECRETS = 1_000
/** Shorter values would blank out half of any message, and guard nothing. */
const MIN_SECRET_LENGTH = 3
const liveSecrets = new Map<string, readonly string[]>()

function writtenForms(secret: string): string[] {
  const forms = new Set([secret, JSON.stringify(secret).slice(1, -1)])
  try {
    forms.add(encodeURIComponent(secret))
  } catch {
    // A lone surrogate has no URL form
  }
  return [...forms]
}

export function guardLiveSecrets(...secrets: readonly (string | null | undefined)[]): void {
  for (const secret of secrets) {
    if (!secret || secret.length < MIN_SECRET_LENGTH) continue
    liveSecrets.delete(secret)
    liveSecrets.set(secret, writtenForms(secret))
  }
  while (liveSecrets.size > MAX_LIVE_SECRETS) {
    const oldest = liveSecrets.keys().next().value
    if (oldest === undefined) break
    liveSecrets.delete(oldest)
  }
}

/** `minLength` lets callers that scrub table data leave short, common words alone. */
export function scrubLiveSecrets(text: string, minLength = MIN_SECRET_LENGTH): string {
  if (!text || liveSecrets.size === 0) return text
  let out = text
  const longestFirst = [...liveSecrets.keys()]
    .filter((secret) => secret.length >= minLength)
    .sort((a, b) => b.length - a.length)
  for (const secret of longestFirst) {
    for (const form of liveSecrets.get(secret) ?? []) {
      if (out.includes(form)) out = out.replaceAll(form, '[REDACTED]')
    }
  }
  return out
}
