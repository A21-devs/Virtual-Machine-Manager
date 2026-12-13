import type { VmConfig } from '@shared/config'
import type { DiskInfo } from '@shared/ipc'
import type { Toast } from './components/Toasts'

/** Electron wraps errors from ipcMain.handle, strip that so users see the real message. */
export const errText = (e: unknown) =>
  String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

/** under the free space message when a save of a running VM is refused, next to Save anyway */
export const SAVE_ANYWAY_NOTE =
  "The check is an estimate and can be too strict, for example for a guest that has hibernated before. If the drive fills up during the save, the save can't be resumed."

/**
 * The toasts with every action offered for `vm` taken off, each showing its action's `stale`
 * message instead (a replacement, not an addition: the body can be long enough to scroll, and
 * text explaining the button would be about a button that's gone). Same array back when nothing
 * changes.
 */
export function dropVmActions(items: Toast[], vm: string): Toast[] {
  if (!items.some((t) => t.action?.vm === vm)) return items
  return items.map((t) => {
    if (t.action?.vm !== vm) return t
    return { ...t, action: undefined, body: t.action.stale ?? t.body }
  })
}

/** the free space refusal once Save anyway is taken off, see dropVmActions. `room` is the space message */
export const staleSaveAnyway = (vm: string, room: string) =>
  `${room}\n\n${vm} was turned off, paused or restarted since. Save again for a new space check.`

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

/** the size the guest sees, in whole GB the way the Disk size field and Grow disk count it */
export const diskGB = (info: DiskInfo) => Math.ceil(info.virtualBytes / 1024 ** 3)

/**
 * The Summary's Hard disk row. The size comes from the disk file when there is one: the config's
 * number is only what the file is made with, and only Grow disk keeps it in step.
 * `disk` is null while it's read or when it couldn't be, `held` when the disk isn't at its path.
 */
export function hardDiskText(vm: VmConfig, disk: DiskInfo | null, held: boolean): string {
  const bus = vm.diskBus.toUpperCase()
  if (disk?.exists) return `${diskGB(disk)} GB · ${bus}`
  if (disk && !held) return `${vm.diskSizeGB} GB, made at the first Power on · ${bus}`
  return `${vm.diskSizeGB} GB · ${bus}`
}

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
