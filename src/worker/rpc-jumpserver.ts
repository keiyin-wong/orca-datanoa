import type { OrcaWorkerApi } from 'orca/worker'
import { usesJumpServerLogin, type JumpServerImportResult } from '../protocol'
import { JumpServerAccount } from './jumpserver/account'
import { JumpServerClient, type JumpServerClientOptions } from './jumpserver/client'
import { readImportFile } from './jumpserver/import-file'
import { JumpServerLogins, jumpServerTarget } from './jumpserver/logins'
import type { ConnectionHandlersController } from './rpc-connections'
import type { SessionManager } from './session-manager'
import { createHostError, type WorkerRegisterHandler } from './worker-utils'

export interface JumpServerController {
  dispose: () => Promise<void>
}

/** The JumpServer account, its temporary database logins, and their `jumpserver.*` RPCs. */
export function registerJumpServerHandlers(deps: {
  orca: OrcaWorkerApi
  registerHandler: WorkerRegisterHandler
  sessionManager: SessionManager
  saveConnection: ConnectionHandlersController['saveConnection']
  beforeLoad?: () => Promise<void>
  client?: JumpServerClientOptions
}): JumpServerController {
  const { orca, registerHandler, sessionManager } = deps
  const client = new JumpServerClient(deps.client)
  const account = new JumpServerAccount({
    orca,
    client,
    now: deps.client?.now,
    beforeLoad: deps.beforeLoad,
    assertSecureStorage: () => sessionManager.assertSecureSecretStorage(),
    onAccountReplaced: () => logins.forgetAll(),
    onChanged: (status) => {
      try {
        orca.panels?.post?.('jumpserver.changed', status)
      } catch {
        // Optional event bus
      }
    },
  })
  const logins = new JumpServerLogins(account, client, deps.client?.now)

  sessionManager.setTemporaryLoginSource((profile, inputSecret, refused) =>
    logins.login(jumpServerTarget(profile, inputSecret), { refused })
  )

  registerHandler('jumpserver.status', async () => await account.status())
  registerHandler('jumpserver.save', async (input) => {
    if (!input || typeof input !== 'object') {
      throw createHostError('invalid_params', 'Missing JumpServer account')
    }
    for (const secret of [input.password, input.otpSeed]) {
      if (secret !== undefined && typeof secret !== 'string') {
        throw createHostError('invalid_params', 'The JumpServer password and OTP seed must be text')
      }
    }
    return await account.save(input)
  })
  registerHandler('jumpserver.loginAgain', async (input) => {
    const id = typeof input?.connectionId === 'string' ? input.connectionId : ''
    const profile = id ? await sessionManager.findProfile(id) : null
    if (profile && usesJumpServerLogin(profile)) {
      const secret = profile.hasPassword ? await sessionManager.getSecret(id, profile.driver) : undefined
      await logins.login(jumpServerTarget(profile, secret), { manual: true })
    } else {
      await account.session({ manual: true, maxAgeMs: -1 })
    }
    return await account.status()
  })
  registerHandler('jumpserver.import', async (input): Promise<JumpServerImportResult> => {
    const text = typeof input?.text === 'string' ? input.text : ''
    const existing = await sessionManager.getStoredConnections()
    const file = readImportFile(text, existing.map(({ name }) => name))
    const added: string[] = []
    for (const profile of file.profiles) {
      try {
        await deps.saveConnection({ profile })
        added.push(profile.name)
      } catch {
        // Already logged by the save; the others can still be imported
        file.skipped.push({ name: profile.name, reason: 'failed' })
      }
    }
    const { baseUrl } = await account.status()
    return {
      added,
      skipped: file.skipped,
      leftOut: file.leftOut.filter(({ name }) => added.includes(name)),
      offeredBaseUrl: file.jumpServerUrl === baseUrl ? null : file.jumpServerUrl,
    }
  })

  return {
    dispose: async () => {
      logins.close()
      await account.close()
    },
  }
}
