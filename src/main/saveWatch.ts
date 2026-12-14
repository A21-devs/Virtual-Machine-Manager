import { HIBERNATE_LATE_MS, HIBERNATE_WAIT_MS, type HibernateEnd } from '@shared/ipc'
import type { ExitKind } from './vmRunner'

export interface WatchOptions {
  timeoutMs?: number
  lateMs?: number
  /** false once a newer save of the VM took over, which reports for itself */
  current?: () => boolean
}

/**
 * Follows a toolbar Save state on WHPX after the guest accepted the hibernate request, and
 * reports how it ended: 'guest' when the guest powered itself off (the save is on its disk),
 * 'host' when it was turned off from outside first (Force off, QEMU's window closed, a crash),
 * so the half-written image is thrown away on the next boot, 'timeout' when it's still running.
 *
 * After a timeout it keeps watching for lateMs more, and reports 'late' if the guest powers
 * itself off in that time: the save went through after all. Not when it went away from outside,
 * when Shut down was pressed since the save started, or when a newer save is being watched.
 */
export async function watchHibernate(
  runner: {
    waitForPowerOff(name: string, timeoutMs: number): Promise<ExitKind | 'timeout'>
    shutDownSince(name: string, since: number): boolean
  },
  name: string,
  report: (end: HibernateEnd) => void,
  { timeoutMs = HIBERNATE_WAIT_MS, lateMs = HIBERNATE_LATE_MS, current = () => true }: WatchOptions = {}
): Promise<void> {
  const started = Date.now()
  const how = await runner.waitForPowerOff(name, timeoutMs)
  report({ name, how })
  if (how !== 'timeout') return
  const late = await runner.waitForPowerOff(name, lateMs)
  if (late === 'guest' && current() && !runner.shutDownSince(name, started)) report({ name, how: 'late' })
}
