import { HIBERNATE_WAIT_MS, type HibernateEnd } from '@shared/ipc'
import type { ExitKind } from './vmRunner'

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
  timeoutMs = HIBERNATE_WAIT_MS
): Promise<void> {
  const how = await runner.waitForPowerOff(name, timeoutMs)
  report({ name, how })
}
