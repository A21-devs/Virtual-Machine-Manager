import { existsSync, readdirSync, rmSync, statSync, watch } from 'node:fs'
import { copyFile, rename, rm } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type { VmConfig } from '@shared/config'
import { driveOf, freeBytesAt, pendingOn, sizeOrZero, spaceError, trackCopy, type FreeAt } from './space'

/**
 * Adds an ISO the user dropped on the window. reference: use it where it is.
 * copy: copy it into the ISOs folder. Returns the path the VM should use.
 * A copy that can't fit on the ISOs folder's drive is refused before it starts.
 */
export async function importIso(src: string, isosDir: string, mode: 'copy' | 'reference', freeAt: FreeAt = freeBytesAt): Promise<string> {
  if (typeof src !== 'string' || !/\.iso$/i.test(src)) throw new Error('Only .iso files can be added')
  let size: number
  try {
    const st = statSync(src)
    if (!st.isFile()) throw new Error()
    size = st.size
  } catch {
    throw new Error(`${src} does not exist`)
  }
  if (mode === 'reference') return src
  if (mode !== 'copy') throw new Error(`Unknown import mode: ${String(mode)}`)

  // same name and size counts as the same ISO dropped twice and is reused,
  // a different file with the same name gets a number
  const stem = basename(src, extname(src))
  let target = join(isosDir, basename(src))
  for (let i = 2; ; i++) {
    const running = copying.get(target.toLowerCase())
    if (running) {
      // the same file dropped again while its copy is still going: wait for that one
      if (running.src.toLowerCase() === src.toLowerCase()) return running.done
    } else if (!existsSync(target)) {
      break
    } else if (target.toLowerCase() === src.toLowerCase() || statSync(target).size === size) {
      return target
    }
    target = join(isosDir, `${stem} (${i}).iso`)
  }
  checkRoom(src, size, target, freeAt)
  const key = target.toLowerCase()
  const done = trackCopy(`${target}${COPY_SUFFIX}`, size, () => copyInto(src, target)).finally(() => copying.delete(key))
  copying.set(key, { src, size, done })
  return done
}

/**
 * Throws when the drive can't take the copy. Other copies already running to the same drive
 * (another ISO, a clone, a compact) still need what they haven't written yet, so that doesn't
 * count as free, see pendingOn. A leftover .vmm-copy at the same name is overwritten, so it
 * does count as free.
 */
function checkRoom(src: string, size: number, target: string, freeAt: FreeAt): void {
  const part = `${target}${COPY_SUFFIX}`
  const free = freeAt(part)
  if (free === null) return
  const drive = driveOf(target)
  const pending = pendingOn(drive, part)
  const tip = pending > 0 ? 'Another copy or save is still running there. Wait for it, free up some space, or use this ISO where it is.' : 'Free up some space, or use the ISO where it is.'
  const err = spaceError(`Copying ${basename(src)}`, size, Math.max(0, free + sizeOrZero(part) - pending), drive, tip)
  if (err) throw new Error(err)
}

/**
 * Suffix of a copy in progress. Not .part: Firefox downloads to <name>.iso.part, and the
 * startup cleanup must never touch a download another program is writing.
 */
export const COPY_SUFFIX = '.vmm-copy'

/** ISO copies running right now, by lowercased target path, so the same file dropped twice waits for the first */
const copying = new Map<string, { src: string; size: number; done: Promise<string> }>()

async function copyInto(src: string, target: string): Promise<string> {
  // copy under a name the ISO list ignores, so a half-copied file never shows up as bootable
  const part = `${target}${COPY_SUFFIX}`
  try {
    await copyFile(src, part)
    await rename(part, target)
  } catch (e) {
    await rm(part, { force: true })
    throw e
  }
  return target
}

/**
 * Deletes the files a copy the app didn't finish (closed or crashed mid-copy) left in the
 * ISOs folder. Only ones with our own suffix, so other programs' downloads are safe. Only safe while no copy can be running, so call it once at startup.
 * Returns the names it removed. A file that can't be deleted is skipped and tried next time.
 */
export function removeUnfinishedCopies(isosDir: string): string[] {
  let names: string[]
  try {
    names = readdirSync(isosDir)
  } catch {
    return [] // folder missing
  }
  return names.filter((f) => {
    if (!f.toLowerCase().endsWith(`.iso${COPY_SUFFIX}`)) return false
    try {
      rmSync(join(isosDir, f))
      return true
    } catch {
      return false
    }
  })
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase() // Windows paths

/**
 * How long after its last write a file in the ISOs folder still counts as being copied in.
 * Explorer (CopyFileEx) makes the file at its full size right away, so the size says nothing.
 * While it writes, the file's modified time is now, and when it's done it gets the source's
 * modified time, which is almost always older. A copy that stalls for longer than this (a USB
 * stick that hangs, a network share) still shows up early.
 */
export const ISO_SETTLE_MS = 10_000

/** a modified time further ahead than this is a wrong clock, not a file being written right now */
const CLOCK_SLACK_MS = 60_000

/**
 * true when the file was written to in the last ISO_SETTLE_MS. A file being written right now
 * can read a fraction of a millisecond ahead of Date.now() (file times are finer than ms), so a
 * little ahead still counts. Far in the future is a wrong clock somewhere, not a copy, and such a
 * file would otherwise never show up.
 */
export function stillWriting(path: string, now: number = Date.now()): boolean {
  try {
    const age = now - statSync(path).mtimeMs
    return age > -CLOCK_SLACK_MS && age < ISO_SETTLE_MS
  } catch {
    return false
  }
}

export interface IsoList {
  isos: string[]
  /** .iso files in the folder left out because they may still be being copied in, see stillWriting */
  writing: string[]
}

/**
 * Every .iso in the ISOs folder, plus ISOs a VM points at somewhere else on disk,
 * as long as that file still exists. Missing ones are left out so the UI can flag them.
 * Files that were written to a moment ago are left out too, and listed in `writing` so the
 * caller can look again once they've settled.
 */
export function listIsos(isosDir: string, configs: VmConfig[], exists: (p: string) => boolean = existsSync, now: number = Date.now()): IsoList {
  const isos: string[] = []
  const writing: string[] = []
  try {
    for (const f of readdirSync(isosDir)) {
      if (!f.toLowerCase().endsWith('.iso')) continue
      const p = join(isosDir, f)
      if (stillWriting(p, now)) writing.push(p)
      else isos.push(p)
    }
  } catch {
    /* folder missing */
  }
  for (const c of configs) {
    // a VM set up with an ISO that is being copied over again must not bring it back early
    if (c.iso && !isos.some((i) => same(i, c.iso)) && !writing.some((w) => same(w, c.iso)) && exists(c.iso)) isos.push(c.iso)
  }
  return { isos, writing }
}

/**
 * Calls onChange once things settle after files in dir are added, removed or renamed.
 * A big ISO being copied in fires lots of events, the delay folds them into one.
 * Returns a function that stops watching. If the folder can't be watched, nothing happens.
 */
export function watchFolder(dir: string, onChange: () => void, delayMs = 400): () => void {
  let timer: NodeJS.Timeout | null = null
  const stopTimer = () => {
    if (timer) clearTimeout(timer)
    timer = null
  }
  try {
    const w = watch(dir, () => {
      stopTimer()
      // On Windows, deleting the watched folder doesn't emit 'error', it fires 'rename'
      // for the folder in a tight loop. Stop there and report the (now empty) list once.
      if (!existsSync(dir)) {
        w.close()
        onChange()
        return
      }
      timer = setTimeout(() => {
        timer = null
        onChange()
      }, delayMs)
    })
    // without a listener, an error (say the folder gets deleted) would crash the main process
    w.on('error', () => {
      stopTimer()
      w.close()
    })
    return () => {
      stopTimer()
      w.close()
    }
  } catch {
    return () => undefined
  }
}
