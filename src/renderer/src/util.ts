import type { VmConfig } from '@shared/config'
import { HIBERNATE_LATE_MS, HIBERNATE_WAIT_MS, type DiskInfo, type HibernateEnd, type HostInfo } from '@shared/ipc'
import type { Toast, ToastKind } from './components/Toasts'

/** Electron wraps errors from ipcMain.handle, strip that so users see the real message. */
export const errText = (e: unknown) =>
  String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

/**
 * The hardware changes a hibernated guest is likely to notice when it resumes (#30), as labels for
 * a sentence. A resume with different RAM, CPUs or devices tends to fail or fall back to a cold
 * boot, and the saved session is lost. Name, ISO, ports, startup and display window are safe.
 */
export function resumeRisks(saved: VmConfig, form: VmConfig): string[] {
  const risks: string[] = []
  if (form.cpus !== saved.cpus) risks.push('processor cores')
  if (form.ramMB !== saved.ramMB) risks.push('memory')
  if (form.diskBus !== saved.diskBus) risks.push('disk controller')
  if (form.firmware !== saved.firmware) risks.push('firmware')
  if (form.network !== saved.network || form.nic !== saved.nic) risks.push('network card')
  if (form.video !== saved.video) risks.push('display adapter')
  return risks
}

/** "a", "a and b", "a, b and c" */
export const andList = (items: string[]): string => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`)

/**
 * Whether a VM's ISO is in the host's list, still being copied into the ISOs folder (left out of
 * the list for now), or missing. Paths are compared without case, like Windows does.
 */
export function isoState(iso: string, host: Pick<HostInfo, 'isos' | 'isosWriting'>): 'listed' | 'copying' | 'missing' {
  const same = (p: string) => p.toLowerCase() === iso.toLowerCase()
  if (host.isos.some(same)) return 'listed'
  return host.isosWriting.some(same) ? 'copying' : 'missing'
}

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

/** the disk file as VmDetail last read it */
export type DiskRead = DiskInfo | 'reading' | 'unreadable'

/**
 * The Summary's Hard disk row. The size comes from the disk file when there is one: the config's
 * number is only what the file is made with, and only Grow disk keeps it in step. So it's left out
 * while the file is read, instead of showing a number that can be the wrong one.
 * `held`: the disk isn't at its path after a failed linked clone. Grow refuses a held VM, so the
 * config's number is the last size it had.
 */
export function hardDiskText(vm: VmConfig, disk: DiskRead, held: boolean): string {
  const bus = vm.diskBus.toUpperCase()
  if (held) return `${vm.diskSizeGB} GB · ${bus}`
  if (disk === 'reading') return bus
  if (disk === 'unreadable') return `Size couldn't be read · ${bus}`
  if (disk.exists) return `${diskGB(disk)} GB · ${bus}`
  return `${vm.diskSizeGB} GB, made at the first Power on · ${bus}`
}

/** bytes in GB the way the backend's free space messages put them: 4.5 GB, 18 GB */
export const gbOf = (n: number) => {
  const tenths = Math.round((n / 1024 ** 3) * 10) / 10
  return `${tenths < 10 ? tenths.toFixed(1) : Math.round(tenths)} GB`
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

/**
 * Where an arrow key moves the selection in a single-choice group (a listbox, a radiogroup), or
 * null for a key the group doesn't handle. `vertical` groups only take Up and Down, so Left and
 * Right stay free; others take all four, Right and Down meaning next. Home and End go to the ends.
 * `wrap`: a radiogroup goes round from the last to the first, a listbox stops at the ends.
 */
export function arrowIndex(key: string, current: number, count: number, opts: { vertical?: boolean; wrap?: boolean } = {}): number | null {
  if (count <= 0) return null
  const next = key === 'ArrowDown' || (!opts.vertical && key === 'ArrowRight')
  const prev = key === 'ArrowUp' || (!opts.vertical && key === 'ArrowLeft')
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  if (!next && !prev) return null
  // nothing chosen yet: the first key picks an end
  if (current < 0 || current >= count) return next ? 0 : count - 1
  const to = current + (next ? 1 : -1)
  if (opts.wrap) return (to + count) % count
  return Math.max(0, Math.min(count - 1, to))
}

/**
 * What to tell the user when a toolbar Save state that hibernates the guest is over. The two
 * that went wrong are errors, so they stay up until they're read.
 */
export function hibernateEndToast(name: string, how: HibernateEnd['how']): { kind: ToastKind; title: string; body: string } {
  if (how === 'guest') return { kind: 'ok', title: `Saved ${name}`, body: 'The guest saved what was open and turned off. Power on brings it back.' }
  // the app can't tell a late hibernate from a shutdown inside the guest, QEMU reports both the
  // same way, so it says which is likely and what the other would look like
  if (how === 'late')
    return {
      kind: 'ok',
      title: `Saved ${name} after all`,
      body: 'The guest turned itself off after the timeout, most likely because it finished saving. Power on brings it back. If it was shut down from inside the guest instead, Power on starts it fresh.'
    }
  if (how === 'host')
    return {
      kind: 'error',
      title: `${name}'s save was interrupted`,
      body: 'It was turned off before the guest finished saving. Nothing was saved, the next Power on starts it fresh.'
    }
  const minutes = Math.round(HIBERNATE_WAIT_MS / 60_000)
  const lateMinutes = Math.round(HIBERNATE_LATE_MS / 60_000)
  return {
    kind: 'error',
    title: `${name} didn't finish saving`,
    // a slow guest can still finish after this, so it says "so far" and what that would look like
    body: `The guest accepted the request but is still running after ${minutes} minutes, so hibernating most likely failed inside it, often for lack of swap. Nothing has been saved so far and it keeps running. If it turns itself off in the next ${lateMinutes} minutes, the app tells you the save went through after all. Save state can be tried again. The guest's own log says why: journalctl -b -u systemd-hibernate.service`
  }
}
