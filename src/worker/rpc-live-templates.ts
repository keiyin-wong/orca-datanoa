import type { LiveTemplatesStore } from './live-templates-store'
import type { WorkerRegisterHandler } from './worker-utils'

/**
 * Transport-only `liveTemplates.*` RPC bindings; every input is untrusted and validated by
 * `LiveTemplatesStore`, which also owns persistence, backup and change broadcasts.
 */
export function registerLiveTemplateHandlers(deps: {
  registerHandler: WorkerRegisterHandler
  store: LiveTemplatesStore
}): void {
  const { registerHandler, store } = deps
  registerHandler('liveTemplates.list', async () => await store.list())
  registerHandler('liveTemplates.save', async (input) => await store.save(input))
  registerHandler('liveTemplates.toggle', async (input) => await store.toggle(input))
  registerHandler('liveTemplates.delete', async (input) => await store.delete(input))
  registerHandler('liveTemplates.resetBuiltIns', async (input) => await store.resetBuiltIns(input))
  registerHandler('liveTemplates.import', async (input) => await store.importTemplates(input))
}
