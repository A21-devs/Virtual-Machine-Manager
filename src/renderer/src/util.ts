/** Electron wraps errors from ipcMain.handle, strip that so users see the real message. */
export const errText = (e: unknown) =>
  String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

/** under the free space message when a save of a running VM is refused, next to Save anyway */
export const SAVE_ANYWAY_NOTE =
  "The check is an estimate and can be too strict, for example for a guest that has hibernated before. If the drive fills up during the save, the save can't be resumed."

/** the VMs the library shows for a filter text, in the same order */
export const filterVms = <T extends { name: string }>(vms: T[], query: string): T[] => {
  const q = query.trim().toLowerCase()
  return q ? vms.filter((v) => v.name.toLowerCase().includes(q)) : vms
}

/** true when keys go into a form control, so single-key shortcuts must leave them alone */
export const isTyping = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))

export const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p

export const gb = (mb: number) => {
  const v = mb / 1024
  return `${Number.isInteger(v) ? v : v.toFixed(1)} GB`
}

export const statusLabel = {
  off: 'Powered off',
  starting: 'Starting',
  running: 'Running',
  paused: 'Paused'
} as const

/** shown instead of the status while a profile operation or disk work runs */
export { workLabel } from '@shared/ipc'

export const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** a file size for people: 512 KB, 340 MB, 12.4 GB */
export const bytes = (n: number) => {
  if (n < 1024 ** 2) return `${Math.round(n / 1024)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(0)} MB`
  return `${(n / 1024 ** 3).toFixed(1)} GB`
}

/**
 * Applies a snapshot that was asked for before some events came in: VMs in `reported` keep what
 * the events said, every other VM gets the snapshot's value (or nothing).
 */
export function withSnapshot<T>(cur: Record<string, T>, snapshot: Record<string, T>, reported: Set<string>): Record<string, T> {
  const out: Record<string, T> = {}
  for (const [name, v] of Object.entries(snapshot)) if (!reported.has(name)) out[name] = v
  for (const name of reported) if (name in cur) out[name] = cur[name]
  return out
}
