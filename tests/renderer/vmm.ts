import type { VmmApi } from '@shared/ipc'
import { installMockApi } from '@renderer/mockApi'

/**
 * Installs the dev:web mock as window.vmm, a fresh one for each call, with some methods replaced.
 * Returns it so a test can wrap or check the methods it cares about.
 *
 * An override only changes what the components call. The mock's own methods use its closure, so
 * overriding `start` doesn't change what the mock's `launchProfile` does. The mock's state changes
 * are timed like the real ones (`running` comes 900 ms after `start`), so wait for them with
 * `findBy...` or fake timers.
 */
export function installVmm(overrides: Partial<VmmApi> = {}): VmmApi {
  installMockApi()
  Object.assign(window.vmm, overrides)
  return window.vmm
}
