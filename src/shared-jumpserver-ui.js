import { t } from './shared-i18n.js'

const STYLE_ELEMENT_ID = 'datanoa-jumpserver-styles'
/** A login may wait for the next 6-digit code, which outlasts Orca's default of 30 s. */
const LOGIN_TIMEOUT = { timeoutMs: 115_000 }
const MAX_IMPORT_BYTES = 256_000
const SKIP_REASON_KEYS = {
  exists: 'shared.jumpserver.reasonExists',
  invalid: 'shared.jumpserver.reasonInvalid',
  engine: 'shared.jumpserver.reasonEngine',
  failed: 'shared.jumpserver.reasonFailed',
  command: 'shared.jumpserver.reasonCommand',
  secret: 'shared.jumpserver.reasonSecret',
}

let idSeq = 0

function ensureStyles() {
  if (document.getElementById(STYLE_ELEMENT_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ELEMENT_ID
  style.textContent = `
.datanoa-js-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147482000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px;
  background: rgba(0, 0, 0, 0.56);
}
.datanoa-js-modal {
  width: min(560px, 100%);
  max-height: 92vh;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border-strong, var(--border-hi, var(--border, var(--orca-border, #3a4250))));
  border-radius: var(--radius, 6px);
  background: var(--popover, var(--orca-popover, var(--bg, #14181f)));
  color: var(--text, var(--t1, var(--orca-foreground, #e6e6e6)));
  font-family: var(--ui-font, var(--sans, var(--orca-font-sans, system-ui, sans-serif)));
  font-size: 12.5px;
  line-height: 1.45;
}
.datanoa-js-modal *, .datanoa-js-login * { box-sizing: border-box; }
.datanoa-js-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border, var(--orca-border, #3a4250));
}
.datanoa-js-head h2, .datanoa-js-section h3 { margin: 0; font-size: 13px; font-weight: 600; }
.datanoa-js-body { overflow-y: auto; padding: 14px; display: grid; gap: 18px; }
.datanoa-js-section { display: grid; gap: 10px; }
.datanoa-js-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; }
.datanoa-js-field { display: grid; gap: 4px; min-width: 0; }
.datanoa-js-field label { font-size: 12px; font-weight: 500; color: var(--t2, var(--muted, #9aa4b2)); }
.datanoa-js-input {
  width: 100%;
  min-height: 28px;
  padding: 4px 8px;
  border: 1px solid var(--input-border, var(--border-hi, var(--border, #3a4250)));
  border-radius: 4px;
  background: var(--input-bg, var(--bg, #000000));
  color: inherit;
  font: inherit;
}
textarea.datanoa-js-input {
  min-height: 84px;
  resize: vertical;
  font-family: var(--mono-font, var(--mono, var(--orca-font-mono, ui-monospace, monospace)));
  font-size: 11.5px;
}
.datanoa-js-input:focus-visible, .datanoa-js-btn:focus-visible {
  outline: 2px solid var(--accent-ring, var(--orca-ring, #6ea8fe));
  outline-offset: 1px;
}
.datanoa-js-hint { margin: 0; font-size: 11.5px; color: var(--t2, var(--muted, #9aa4b2)); }
.datanoa-js-status { margin: 0; font-size: 12px; overflow-wrap: anywhere; white-space: pre-line; }
.datanoa-js-status[data-tone='error'] { color: var(--danger, var(--red, #f87171)); }
.datanoa-js-status:empty { display: none; }
.datanoa-js-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.datanoa-js-btn {
  min-height: 28px;
  padding: 0 12px;
  border: 1px solid var(--border-strong, var(--border-hi, var(--border, #3a4250)));
  border-radius: 4px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.datanoa-js-btn:hover:not(:disabled) { background: var(--hover, color-mix(in srgb, currentColor 8%, transparent)); }
.datanoa-js-btn:disabled { opacity: 0.55; cursor: default; }
.datanoa-js-btn.is-primary {
  border-color: transparent;
  background: var(--primary, var(--orca-primary, #e6e6e6));
  color: var(--primary-fg, var(--primary-foreground, var(--orca-primary-foreground, #14181f)));
}
.datanoa-js-btn.is-primary:hover:not(:disabled) { opacity: 0.9; }
.datanoa-js-offer {
  display: grid;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--border-strong, var(--border-hi, var(--border, #3a4250)));
  border-radius: 4px;
}
.datanoa-js-offer p { margin: 0; overflow-wrap: anywhere; }
.datanoa-js-login { grid-column: 1 / -1; display: grid; gap: 10px; min-width: 0; }
.datanoa-js-login [hidden], .datanoa-js-modal [hidden], .datanoa-js-login[hidden] { display: none; }
`
  document.head.appendChild(style)
}

function el(tag, className, textKey) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (textKey) {
    node.dataset.jsKey = textKey
    node.textContent = t(textKey)
  }
  return node
}

function button(textKey, onClick, isPrimary = false) {
  const node = el('button', `datanoa-js-btn${isPrimary ? ' is-primary' : ''}`, textKey)
  node.type = 'button'
  node.addEventListener('click', onClick)
  return node
}

function input(type, className = 'datanoa-js-input') {
  const node = document.createElement(type === 'textarea' ? 'textarea' : 'input')
  if (type !== 'textarea') node.type = type
  node.className = className
  node.spellcheck = false
  node.setAttribute('autocomplete', type === 'password' ? 'new-password' : 'off')
  return node
}

function field(textKey, control, classes = {}) {
  const wrap = el('div', classes.field || 'datanoa-js-field')
  const label = el('label', classes.label || '', textKey)
  control.id ||= `datanoa-js-${++idSeq}`
  label.htmlFor = control.id
  wrap.append(label, control)
  return wrap
}

function retranslate(root) {
  for (const node of root.querySelectorAll('[data-js-key]')) node.textContent = t(node.dataset.jsKey)
}

const errorText = (error) => String((error && error.message) || error || '')

function showStatus(node, text, tone = '') {
  node.textContent = text
  node.dataset.tone = tone
}

/** What the user has to know about the shared account, and whether it is a problem. */
export function describeJumpServerStatus(status) {
  if (!status) return { text: '', tone: '' }
  if (!status.baseUrl || !status.username || !status.hasPassword) {
    return { text: t('shared.jumpserver.statusNotSet'), tone: 'error' }
  }
  const lines = []
  if (status.blockedUntil) {
    const time = new Date(status.blockedUntil).toLocaleTimeString()
    lines.push(t('shared.jumpserver.statusPaused', { time }))
  }
  if (status.lastError) lines.push(t('shared.jumpserver.lastError', { error: status.lastError }))
  return lines.length
    ? { text: lines.join('\n'), tone: 'error' }
    : { text: t('shared.jumpserver.statusReady'), tone: '' }
}

function onStatusChanged(listener) {
  const subscription = window.orca?.plugin?.on?.('jumpserver.changed', listener)
  return () => {
    if (typeof subscription === 'function') subscription()
    else subscription?.dispose?.()
  }
}

/**
 * The status line and "Log in again" button, kept current while `isShown()`. The end of the
 * pause arrives without an event, so a timer refreshes the text then.
 */
function createStatusView({ requestPlugin, connectionId, isShown }) {
  let isDisposed = false
  const text = el('p', 'datanoa-js-status')
  text.setAttribute('role', 'status')
  let status = null
  let timer = null
  let isLoggingIn = false

  const show = (next) => {
    status = next || null
    clearTimeout(timer)
    timer = null
    if (isLoggingIn || isDisposed) return
    const { text: line, tone } = describeJumpServerStatus(status)
    showStatus(text, line, tone)
    const left = status?.blockedUntil ? Date.parse(status.blockedUntil) - Date.now() : 0
    if (left > 0) timer = setTimeout(() => show({ ...status, blockedUntil: null }), left)
  }
  const refresh = async () => {
    if (!isShown()) return
    try {
      show(await requestPlugin('jumpserver.status', {}))
    } catch (error) {
      showStatus(text, errorText(error), 'error')
    }
  }
  const loginButton = button('shared.jumpserver.loginAgain', async () => {
    isLoggingIn = true
    loginButton.disabled = true
    showStatus(text, t('shared.jumpserver.loggingIn'))
    let failure = null
    try {
      const id = connectionId?.()
      await requestPlugin('jumpserver.loginAgain', id ? { connectionId: id } : {}, LOGIN_TIMEOUT)
    } catch (error) {
      failure = errorText(error)
    }
    isLoggingIn = false
    loginButton.disabled = false
    await refresh()
    if (!failure) showStatus(text, t('shared.jumpserver.loginOk'))
    else if (!status?.lastError) showStatus(text, failure, 'error')
  })
  const unsubscribe = onStatusChanged((next) => isShown() && show(next))
  return {
    text,
    loginButton,
    refresh,
    show,
    refreshLocale: () => show(status),
    dispose() {
      isDisposed = true
      unsubscribe()
      clearTimeout(timer)
    },
  }
}

/**
 * The login choice of a connection form. JumpServer reuses the form's own user and password
 * inputs for its optional input user name and input secret.
 */
export function createJumpServerLoginFields(options) {
  const { requestPlugin, userInput, passwordInput, classes = {} } = options
  ensureStyles()
  const root = el('div', 'datanoa-js-login')
  const grid = el('div', 'datanoa-js-grid')
  const loginType = document.createElement('select')
  loginType.className = classes.select || 'datanoa-js-input'
  for (const [value, key] of [
    ['password', 'shared.jumpserver.loginPassword'],
    ['jumpserver', 'shared.jumpserver.loginJumpServer'],
  ]) {
    const option = el('option', '', key)
    option.value = value
    loginType.append(option)
  }
  const asset = input('text', classes.input)
  const account = input('text', classes.input)
  const description = input('text', classes.input)
  asset.maxLength = 128
  account.maxLength = 128
  description.maxLength = 500
  const details = el('div', 'datanoa-js-login')
  const pair = el('div', 'datanoa-js-grid')
  pair.append(
    field('shared.jumpserver.asset', asset, classes),
    field('shared.jumpserver.account', account, classes)
  )

  let isSupported = false
  let savedId = ''
  let savedType = 'password'
  let otherUser = ''
  const isJumpServer = () => isSupported && loginType.value === 'jumpserver'
  const view = createStatusView({
    requestPlugin,
    connectionId: () => (savedType === 'jumpserver' ? savedId : ''),
    isShown: isJumpServer,
  })
  const actions = el('div', 'datanoa-js-actions')
  actions.append(
    view.loginButton,
    button('shared.jumpserver.openSettings', () =>
      openSharedJumpServerModal({ requestPlugin, onClose: () => void view.refresh() })
    )
  )
  details.append(
    pair,
    field('shared.jumpserver.description', description, classes),
    el('p', 'datanoa-js-hint', 'shared.jumpserver.mcpHint'),
    view.text,
    actions
  )
  grid.append(field('shared.jumpserver.login', loginType, classes))
  root.append(grid, details)

  const setLabel = (label, key) => {
    if (!label) return
    label.textContent = t(key)
    if (label.hasAttribute('data-i18n')) label.setAttribute('data-i18n', key)
  }
  const sync = () => {
    root.hidden = !isSupported
    details.hidden = !isJumpServer()
    const [userKey, passwordKey] = isJumpServer()
      ? ['shared.jumpserver.inputUser', 'shared.jumpserver.inputSecret']
      : [options.userLabelKey, options.passwordLabelKey]
    setLabel(options.userLabel, userKey)
    setLabel(options.passwordLabel, passwordKey)
    if (isJumpServer()) userInput.placeholder = t('common.optional')
    void view.refresh()
  }
  const onTypeChanged = () => {
    // A database user or password typed for one login must not be sent as the other's
    const typed = userInput.value
    userInput.value = otherUser
    otherUser = typed
    passwordInput.value = ''
    options.onTargetChanged()
    sync()
  }
  loginType.addEventListener('change', onTypeChanged)
  for (const node of [asset, account]) node.addEventListener('input', () => options.onTargetChanged())
  root.addEventListener('input', () => options.onEdited?.())

  return {
    root,
    controls: [loginType, asset, account, description],
    /** After the form switched its engine; `applyDefaults` when it also reset its fields. */
    setDriver(driver, applyDefaults) {
      isSupported = driver === 'mysql' || driver === 'oracle'
      if (applyDefaults && isJumpServer()) {
        otherUser = userInput.value
        userInput.value = ''
      }
      sync()
    },
    /** Fills in a saved profile, or empties the fields. `isSaved` is false for a copy. */
    load(profile, isSaved = false) {
      savedId = (isSaved && profile?.id) || ''
      savedType = profile?.loginType === 'jumpserver' ? 'jumpserver' : 'password'
      loginType.value = savedType
      asset.value = profile?.jumpServerAsset || ''
      account.value = profile?.jumpServerAccount || ''
      description.value = profile?.description || ''
      otherUser = ''
      sync()
    },
    /** For a connection string or discovered database, which brings its own user and password. */
    usePassword() {
      if (loginType.value === 'password') return
      loginType.value = 'password'
      onTypeChanged()
    },
    /** What a form that survives a reload has to keep; it holds no secret. */
    draft: () => ({
      savedId,
      savedType,
      loginType: loginType.value,
      asset: asset.value,
      account: account.value,
      description: description.value,
    }),
    restore(draft) {
      const text = (value) => (typeof value === 'string' ? value : '')
      savedId = text(draft?.savedId)
      savedType = draft?.savedType === 'jumpserver' ? 'jumpserver' : 'password'
      loginType.value = draft?.loginType === 'jumpserver' ? 'jumpserver' : 'password'
      asset.value = text(draft?.asset)
      account.value = text(draft?.account)
      description.value = text(draft?.description)
      sync()
    },
    /** Adds the login to a profile about to be tested or saved. */
    apply(profile) {
      if (!isSupported) return
      profile.loginType = loginType.value
      profile.description = description.value.trim()
      if (isJumpServer()) {
        profile.jumpServerAsset = asset.value.trim()
        profile.jumpServerAccount = account.value.trim()
      }
      if (loginType.value !== savedType && !passwordInput.value) profile.hasPassword = false
    },
    /** The message for a missing field, which then has the focus. */
    validate() {
      const missing = isJumpServer() ? [asset, account].find((node) => !node.value.trim()) : null
      missing?.focus()
      return missing ? t('shared.jumpserver.missingFields') : null
    },
    refreshLocale() {
      retranslate(root)
      sync()
      view.refreshLocale()
    },
    dispose: () => view.dispose(),
  }
}

let openModal = null

/** The shared JumpServer account, its state, and the import of connections. */
export function openSharedJumpServerModal(options) {
  const { requestPlugin } = options
  openModal?.close()
  ensureStyles()
  const previousFocus = document.activeElement
  const overlay = el('div', 'datanoa-js-overlay')
  const modal = el('div', 'datanoa-js-modal')
  modal.setAttribute('role', 'dialog')
  modal.setAttribute('aria-modal', 'true')
  const head = el('div', 'datanoa-js-head')
  const title = el('h2', '', 'shared.jumpserver.title')
  title.id = `datanoa-js-${++idSeq}`
  modal.setAttribute('aria-labelledby', title.id)
  const body = el('div', 'datanoa-js-body')
  let isClosed = false

  // Account
  const accountForm = el('form', 'datanoa-js-section')
  const baseUrl = input('url')
  baseUrl.placeholder = 'https://jump.example.com' // i18n-ignore: sample URL
  const username = input('text')
  const password = input('password')
  const otpSeed = input('password')
  const accountNote = el('p', 'datanoa-js-status')
  accountNote.setAttribute('role', 'status')
  const grid = el('div', 'datanoa-js-grid')
  grid.append(
    field('shared.jumpserver.username', username),
    field('shared.jumpserver.password', password),
    field('shared.jumpserver.otpSeed', otpSeed)
  )
  const view = createStatusView({ requestPlugin, isShown: () => !isClosed })
  const saveButton = button('common.save', () => {}, true)
  saveButton.type = 'submit'
  const actions = el('div', 'datanoa-js-actions')
  actions.append(saveButton, view.loginButton)
  accountForm.append(
    el('h3', '', 'shared.jumpserver.accountHeading'),
    field('shared.jumpserver.address', baseUrl),
    grid,
    el('p', 'datanoa-js-hint', 'shared.jumpserver.accountHint'),
    actions,
    accountNote,
    view.text
  )
  const fill = (status) => {
    baseUrl.value = status.baseUrl
    username.value = status.username
    password.value = ''
    otpSeed.value = ''
    password.placeholder = status.hasPassword ? t('shared.jumpserver.savedSecret') : ''
    otpSeed.placeholder = status.hasOtpSeed ? t('shared.jumpserver.savedSecret') : t('common.optional')
    view.show(status)
  }
  const save = async (account) => {
    saveButton.disabled = true
    try {
      const status = await requestPlugin('jumpserver.save', account)
      fill(status)
      // Without a password the line below says what is still missing
      showStatus(accountNote, status.hasPassword ? t('shared.jumpserver.saved') : '')
      return true
    } catch (error) {
      showStatus(accountNote, errorText(error), 'error')
      return false
    } finally {
      saveButton.disabled = false
    }
  }
  accountForm.noValidate = true
  accountForm.addEventListener('submit', (event) => {
    event.preventDefault()
    if (saveButton.disabled) return
    void save({
      baseUrl: baseUrl.value,
      username: username.value,
      ...(password.value ? { password: password.value } : {}),
      ...(otpSeed.value ? { otpSeed: otpSeed.value } : {}),
    })
  })

  // Import
  const importSection = el('section', 'datanoa-js-section')
  const text = input('textarea')
  text.placeholder =
    '{ "connections": [{ "name": "shop", "engine": "mysql", "host": "db.example.com", "port": 3306, "database": "shop_db", "assetId": "…", "account": "…" }] }' // i18n-ignore: sample JSON
  const filePicker = input('file')
  filePicker.accept = '.json,application/json'
  filePicker.hidden = true
  const importNote = el('p', 'datanoa-js-status')
  importNote.setAttribute('role', 'status')
  filePicker.addEventListener('change', async () => {
    const file = filePicker.files?.[0]
    filePicker.value = ''
    if (!file) return
    if (file.size > MAX_IMPORT_BYTES) {
      showStatus(importNote, t('shared.jumpserver.importTooLarge'), 'error')
      return
    }
    text.value = await file.text()
  })
  const offer = el('div', 'datanoa-js-offer')
  offer.hidden = true
  const offerText = el('p')
  let offeredUrl = ''
  const offerActions = el('div', 'datanoa-js-actions')
  offerActions.append(
    button('shared.jumpserver.offerUse', async () => {
      // Saving another address without a password makes the worker drop the saved secrets
      offer.hidden = true
      if (await save({ baseUrl: offeredUrl, username: username.value })) password.focus()
    }),
    button('shared.jumpserver.offerIgnore', () => {
      offer.hidden = true
    })
  )
  offer.append(offerText, offerActions)
  const importButton = button('shared.jumpserver.import', async () => {
    importButton.disabled = true
    offer.hidden = true
    try {
      const result = await requestPlugin('jumpserver.import', { text: text.value }, LOGIN_TIMEOUT)
      const note = ({ name, reason }) => `${name}: ${t(SKIP_REASON_KEYS[reason])}`
      const lines = [t('shared.jumpserver.importAdded', { count: result.added.length })]
      lines.push(...result.skipped.map(note), ...result.leftOut.map(note))
      showStatus(importNote, lines.join('\n'))
      offeredUrl = result.offeredBaseUrl || ''
      offer.hidden = !offeredUrl
      offerText.textContent = t('shared.jumpserver.offer', { url: offeredUrl })
      offer.scrollIntoView({ block: 'nearest' })
    } catch (error) {
      showStatus(importNote, errorText(error), 'error')
    } finally {
      importButton.disabled = false
    }
  })
  const importActions = el('div', 'datanoa-js-actions')
  importActions.append(
    button('shared.jumpserver.chooseFile', () => filePicker.click()),
    importButton,
    filePicker
  )
  importSection.append(
    el('h3', '', 'shared.jumpserver.importHeading'),
    el('p', 'datanoa-js-hint', 'shared.jumpserver.importHint'),
    field('shared.jumpserver.importLabel', text),
    importActions,
    importNote,
    offer
  )

  const close = () => {
    if (isClosed) return
    isClosed = true
    openModal = null
    window.removeEventListener('keydown', onKeyDown, true)
    view.dispose()
    overlay.remove()
    if (previousFocus?.isConnected) previousFocus.focus?.()
    options.onClose?.()
  }
  const onKeyDown = (event) => {
    if (event.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopImmediatePropagation()
      close()
      return
    }
    // The forms below this dialog have shortcuts of their own
    if (event.key !== 'Tab') {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) event.stopImmediatePropagation()
      return
    }
    event.stopImmediatePropagation()
    const targets = [...modal.querySelectorAll('button, input, textarea')].filter(
      (node) => !node.disabled && node.offsetParent !== null
    )
    const active = targets.indexOf(document.activeElement)
    const isLeaving = event.shiftKey ? active <= 0 : active === targets.length - 1 || active === -1
    if (isLeaving) {
      event.preventDefault()
      targets.at(event.shiftKey ? -1 : 0)?.focus()
    }
  }

  head.append(title, button('common.close', close))
  body.append(accountForm, importSection)
  modal.append(head, body)
  overlay.append(modal)
  document.body.append(overlay)
  window.addEventListener('keydown', onKeyDown, true)
  baseUrl.focus()
  void (async () => {
    try {
      const status = await requestPlugin('jumpserver.status', {})
      if (!isClosed) fill(status)
    } catch (error) {
      showStatus(accountNote, errorText(error), 'error')
    }
  })()

  openModal = {
    close,
    refreshLocale() {
      retranslate(modal)
      view.refreshLocale()
    },
  }
  return openModal
}
