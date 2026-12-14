import type { HibernateEnd } from '@shared/ipc'
import type { ExitKind } from './vmRunner'

/** how long a toolbar save waits for the guest to finish hibernating, same as a profile save */
export const TOOLBAR_SAVE_TIMEOUT_MS = 5 * 60_000

/**
 * Follows a toolbar Save state on WHPX after the guest accepted the hibernate request, and
 * reports how it ended: 'guest' when the guest powered itself off (the save is on its disk),
 * 'host' when it was turned off from outside first (Force off, QEMU's window closed, a crash),
 * so the half-written image is thrown away on the next boot, 'timeout' when it's still running.
 */
export async function watchHibernate(
  runner: { waitForPowerOff(name: string, timeoutMs: number): Promise<ExitKind | 'timeout'> },
  name: string,
  report: (end: HibernateEnd) => void,
  timeoutMs = TOOLBAR_SAVE_TIMEOUT_MS
): Promise<void> {
  const how = await runner.waitForPowerOff(name, timeoutMs)
  report({ name, how })
}
