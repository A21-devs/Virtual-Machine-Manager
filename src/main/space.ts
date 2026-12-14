import { statSync, statfsSync } from 'node:fs'
import { dirname, parse, resolve } from 'node:path'
import { noRoomError } from '@shared/ipc'

/** Free space checks for anything that writes a big file: compact, full clone, ISO copy. */

const GB = 1024 ** 3

/** "D:" for a path on a drive, the \\server\share root for a network path */
export function driveOf(path: string): string {
  const root = parse(resolve(path)).root.replace(/[\\/]+$/, '')
  return root || resolve(path)
}

function gbText(n: number): string {
  const tenths = Math.round((n / GB) * 10) / 10
  return `${tenths < 10 ? tenths.toFixed(1) : Math.round(tenths)} GB`
}

/** Left free on top of a copy, so a compact, clone or ISO copy never runs the drive (maybe C:) down to nothing. */
export const COPY_HEADROOM = 512 * 1024 ** 2

/**
 * The reason a disk copy can't fit, or null. `doing` starts the message ("Compacting").
 * A qemu-img convert copy holds at most what the source holds now plus a little qcow2
 * metadata, so `size` is the source's actual size and the check adds COPY_HEADROOM. A
 * leftover from a copy that was cut off is overwritten, so the caller counts its size as free.
 */
export function spaceError(doing: string, size: number, free: number, drive: string, tip = 'Free up some space and try again.'): string | null {
  const need = size + COPY_HEADROOM
  if (free >= need) return null
  return `${doing} needs about ${gbText(need)} free on ${drive}, there's ${gbText(free)}. ${tip}`
}

/** Free bytes on the drive that holds `path`, or null if Windows won't say (then we just try). */
export function freeBytesAt(path: string): number | null {
  try {
    const s = statfsSync(dirname(path))
    return s.bavail * s.bsize
  } catch {
    return null
  }
}

export function sizeOrZero(path: string): number {
  try {
    return statSync(path).size
  } catch {
    return 0
  }
}

export type FreeAt = (path: string) => number | null

/**
 * Big copies running right now (compact, full clone, ISO copy), by the lowercased path each one
 * writes to, with the size it will end up at. Disk work is tracked per VM, so two VMs can copy to
 * the same drive at once, and each free space check has to leave room for what the others
 * haven't written yet.
 */
const copies = new Map<string, { path: string; size: number }>()

/**
 * Registers a copy to `target` that ends up about `size` bytes, until `work` settles. Call it
 * right after the free space check passed, with nothing awaited in between, so a second check
 * can't slip in before the first copy counts.
 */
export function trackCopy<T>(target: string, size: number, work: () => Promise<T>): Promise<T> {
  const key = target.toLowerCase()
  const entry = { path: target, size }
  copies.set(key, entry)
  let run: Promise<T>
  try {
    run = work()
  } catch (e) {
    run = Promise.reject(e)
  }
  return run.finally(() => {
    if (copies.get(key) === entry) copies.delete(key)
  })
}

/**
 * What the copies running to `drive` still have to write. A copy's target already on the disk
 * is counted by the drive's free space, so only the rest is pending. Windows' CopyFile sizes
 * the target up front, then that's 0. `except` is the caller's own target.
 */
export function pendingOn(drive: string, except?: string): number {
  let pending = 0
  for (const [key, c] of copies) {
    if (key === except?.toLowerCase() || driveOf(c.path).toLowerCase() !== drive.toLowerCase()) continue
    // the path as given: the key is lowercased, and only NTFS would find the file under that
    pending += Math.max(0, c.size - sizeOrZero(c.path))
  }
  return pending
}

/** the tip when the drive would have room if the other copies weren't running */
export const OTHER_COPY_TIP = 'Another copy is still running there. Wait for it, or free up some space.'

/**
 * Throws when the drive `target` goes on can't hold `size` bytes. `target` itself counts as free,
 * what other running copies to that drive still have to write doesn't.
 */
export function needRoom(doing: string, size: number, target: string, freeAt: FreeAt, tip?: string): void {
  const free = freeAt(target)
  if (free === null) return
  const drive = driveOf(target)
  const pending = pendingOn(drive, target)
  const err = spaceError(doing, size, Math.max(0, free + sizeOrZero(target) - pending), drive, pending > 0 ? OTHER_COPY_TIP : tip)
  if (err) throw new Error(err)
}

/**
 * Share of the VM's RAM a save of the running session should find free. A save grows the disk
 * file by up to the RAM size: savevm writes every non-zero page into it, and a hibernating guest
 * writes its image into swap clusters the qcow2 may not have allocated yet. Both are usually
 * smaller than the RAM (Linux sizes its hibernation image at 2/5 of RAM by default, and zero
 * pages are skipped), so asking for all of it would refuse saves that fit.
 */
export const SAVE_RAM_SHARE = 0.5

/**
 * The reason a save of the running session can't fit on the drive with the VM's disk, or null.
 * Checked before the save starts: a disk that runs out of room partway leaves a save that can't
 * be resumed, and on WHPX the guest has already shut itself down by then.
 */
export function saveSpaceError(ramMB: number, free: number, drive: string): string | null {
  const ram = ramMB * 1024 ** 2
  const tip = `The saved state can take up to the VM's memory (${gbText(ram)}). Free up some space and try again.`
  return spaceError('Saving the running session', ram * SAVE_RAM_SHARE, free, drive, tip)
}

/**
 * Throws when the drive with `cfg`'s disk can't take a save of its running session. The error is
 * a noRoomError, so the UI can offer to save anyway.
 */
export function needSaveRoom(cfg: { diskPath: string; ramMB: number }, freeAt: FreeAt = freeBytesAt): void {
  const free = freeAt(cfg.diskPath)
  if (free === null) return
  // a clone or compact running to the same drive will take its share too
  const drive = driveOf(cfg.diskPath)
  const err = saveSpaceError(cfg.ramMB, Math.max(0, free - pendingOn(drive)), drive)
  if (err) throw noRoomError(err)
}
