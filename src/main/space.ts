import { statSync, statfsSync } from 'node:fs'
import { dirname, parse, resolve } from 'node:path'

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

/** Throws when the drive `target` goes on can't hold `size` bytes. `target` itself counts as free. */
export function needRoom(doing: string, size: number, target: string, freeAt: FreeAt, tip?: string): void {
  const free = freeAt(target)
  if (free === null) return
  const err = spaceError(doing, size, free + sizeOrZero(target), driveOf(target), tip)
  if (err) throw new Error(err)
}
