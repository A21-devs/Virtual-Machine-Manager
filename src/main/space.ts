import { statSync, statfsSync } from 'node:fs'
import { dirname, parse, resolve } from 'node:path'
import { noRoomError } from '@shared/ipc'

/** Free space checks for anything that writes a big file: compact, full clone, ISO copy, saves. */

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
 * Big writes running right now, by the lowercased path each one writes to. A copy (compact, full
 * clone, ISO copy) has the size its target will end up at. A save of a running session (`whole`)
 * grows the VM's disk file by a guess nobody can stat, so all of it counts until the save is done.
 * Disk work is tracked per VM, so two VMs can write to the same drive at once, and each free space
 * check has to leave room for what the others haven't written yet.
 */
type Write = { path: string; size: number; whole?: boolean }
const copies = new Map<string, Write>()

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
 * What the copies and saves running to `drive` still have to write. A copy's target already on
 * the disk is counted by the drive's free space, so only the rest is pending. Windows' CopyFile
 * sizes the target up front, then that's 0. A save counts whole, see reserveSave. `except` is the
 * caller's own target.
 */
export function pendingOn(drive: string, except?: string): number {
  let pending = 0
  for (const [key, c] of copies) {
    if (key === except?.toLowerCase() || driveOf(c.path).toLowerCase() !== drive.toLowerCase()) continue
    // the path as given: the key is lowercased, and only NTFS would find the file under that
    pending += c.whole ? c.size : Math.max(0, c.size - sizeOrZero(c.path))
  }
  return pending
}

/** the tip when the drive would have room if the other copies or saves weren't running */
export const OTHER_COPY_TIP = 'Another copy or save is still running there. Wait for it, or free up some space.'

/**
 * Throws when the drive `target` goes on can't hold `size` bytes. `target` itself counts as free,
 * what other running copies to that drive still have to write doesn't.
 */
export function needRoom(doing: string, size: number, target: string, freeAt: FreeAt, tip?: string): void {
  const err = roomFor(doing, size, target, freeAt, tip).error
  if (err) throw new Error(err)
}

/**
 * What needRoom checks, without throwing: the free bytes it counted on the drive (null when
 * Windows won't say) and its refusal, or null when it fits. The clone dialog shows both up front.
 */
export function roomFor(doing: string, size: number, target: string, freeAt: FreeAt, tip?: string): { drive: string; free: number | null; error: string | null } {
  const drive = driveOf(target)
  const raw = freeAt(target)
  if (raw === null) return { drive, free: null, error: null }
  const pending = pendingOn(drive, target)
  const free = Math.max(0, raw + sizeOrZero(target) - pending)
  return { drive, free, error: spaceError(doing, size, free, drive, pending > 0 ? OTHER_COPY_TIP : tip) }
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
export function saveSpaceError(ramMB: number, free: number, drive: string, othersRunning = false): string | null {
  const ram = ramMB * 1024 ** 2
  const tip = `The saved state can take up to the VM's memory (${gbText(ram)}). ${othersRunning ? OTHER_COPY_TIP : 'Free up some space and try again.'}`
  return spaceError('Saving the running session', ram * SAVE_RAM_SHARE, free, drive, tip)
}

/**
 * Throws when the drive with `cfg`'s disk can't take a save of its running session. The error is
 * a noRoomError, so the UI can offer to save anyway.
 */
export function needSaveRoom(cfg: { diskPath: string; ramMB: number }, freeAt: FreeAt = freeBytesAt): void {
  const free = freeAt(cfg.diskPath)
  if (free === null) return
  // a clone, compact or other save running to the same drive will take its share too
  const drive = driveOf(cfg.diskPath)
  // this save isn't listed yet, reserveSave comes after the check
  const pending = pendingOn(drive)
  const err = saveSpaceError(cfg.ramMB, Math.max(0, free - pending), drive, pending > 0)
  if (err) throw noRoomError(err)
}

/** numbers each reservation, so two saves of one disk are both counted and neither drops the other */
let saves = 0

/**
 * Counts a save of `cfg`'s running session as SAVE_RAM_SHARE of its RAM still to be written on
 * the disk's drive, until the returned function is called (more calls do nothing). Call it right
 * after needSaveRoom, with nothing awaited in between, and also for Save anyway: the guest writes
 * the same either way. Release it once the guest is off or the save failed to start.
 */
export function reserveSave(cfg: { diskPath: string; ramMB: number }): () => void {
  // never a path, so no copy's target and no `except` matches it
  const key = `save:${++saves}`
  const entry: Write = { path: cfg.diskPath, size: cfg.ramMB * 1024 ** 2 * SAVE_RAM_SHARE, whole: true }
  copies.set(key, entry)
  return () => {
    if (copies.get(key) === entry) copies.delete(key)
  }
}
