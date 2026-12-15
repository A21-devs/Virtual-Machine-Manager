import type { VmmApi } from '@shared/ipc'
import { installMockApi } from '@renderer/mockApi'

/**
 * Installs the dev:web mock as window.vmm, a fresh one for each call, with some methods replaced.
 * Returns it so a test can wrap or check the methods it cares about.
 */
export function installVmm(overrides: Partial<VmmApi> = {}): VmmApi {
  installMockApi()
  Object.assign(window.vmm, overrides)
  return window.vmm
}
