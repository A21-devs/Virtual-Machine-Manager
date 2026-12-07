import { chmodSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, parse, resolve } from 'node:path'
import { validateVmName, type PortForward, type VmConfig } from '@shared/config'
import type { DataPaths } from './paths'
import type { ImgSnapshot } from './qemuImg'
import { QUICKSAVE, type VmRunner } from './vmRunner'

const GB = 1024 ** 3

/**
 * Suffixes of a disk this app is in the middle of writing. Neither is .part on purpose: a
 * browser downloading a disk image into the disks folder writes <name>.qcow2.part, and the
 * startup cleanup must never touch another program's file.
 */
export const CLONE_SUFFIX = '.vmm-clone'
export const COMPACT_SUFFIX = '.compact.tmp'
/** a linked clone being set up, see recoverLinkedClones */
export const LINK_SUFFIX = '.vmm-linking'

/** What a linked clone writes down before it moves the source's disk out of the way. */
interface LinkMarker {
  /** the source VM's disk, which becomes an overlay */
  diskPath: string
  /** where the source's disk was moved to, the shared base */
  base: string
  /** the new VM's overlay */
  target: string
}

/**
 * Deletes the clone and compact files the app was writing when it last stopped, so a Quit
 * anyway in the middle of either doesn't leave a big file behind for good. Returns their names.
 *
 * Only files it knows it wrote: a disk in here with no VM may well be one the user kept on
 * purpose, because deleting a VM leaves its disk. A disk the config points at outside this
 * folder is handled by removeUnfinishedCompacts.
 */
export function removeUnfinishedDisks(disksDir: string): string[] {
  let names: string[]
  try {
    names = readdirSync(disksDir)
  } catch {
    return [] // folder missing
  }
  return names.filter((f) => {
    const l = f.toLowerCase()
    if (!l.endsWith(`.qcow2${CLONE_SUFFIX}`) && !l.endsWith(`.qcow2${COMPACT_SUFFIX}`)) return false
    try {
      rmSync(join(disksDir, f))
      return true
    } catch {
      return false // in use or no permission: the next compact or clone overwrites it
    }
  })
}

/**
 * The compact leftovers removeUnfinishedDisks can't see: a compact writes its temporary file
 * next to the disk, and a VM's disk can be anywhere. Looks only at the exact path a compact of
 * each VM would have written, never through those folders. Call it before any VM is started:
 * a compact only runs with its VM off. Returns the paths it removed.
 */
export function removeUnfinishedCompacts(configs: VmConfig[]): string[] {
  const removed: string[] = []
  for (const cfg of configs) {
    // in the disks folder this also catches a disk not named .qcow2, which the folder scan skips
    const tmp = `${cfg.diskPath}${COMPACT_SUFFIX}`
    if (!existsSync(tmp)) continue
    try {
      rmSync(tmp)
      removed.push(tmp)
    } catch {
      // in use or no permission: the next compact of this VM overwrites it
    }
  }
  return removed
}

/** Windows paths ignore case, and a config may spell the folder differently */
export const samePath = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase()

/** a cut-off linked clone whose source VM has no disk, see recoverLinkedClones */
export interface StuckClone {
  diskPath: string
  message: string
}

/** what the user is told about a linked clone that was put right at startup */
export interface CloneNote {
  title: string
  body: string
}

/**
 * Finishes or undoes linked clones the app was stopped in the middle of. A linked clone moves
 * the source's disk to the base before it creates the overlays, and cut off in between, the
 * source VM points at a disk that isn't there: its next Power on would make a blank one. Each
 * clone leaves a marker in the disks folder until it is done, so this knows which base is whose.
 *
 * - source disk missing: move the base back, the clone never happened
 * - source overlay there (always a whole one, it is renamed into place): the source works on top
 *   of the base, so make the base read-only like a finished clone does, and drop the new VM's
 *   overlay if no VM got saved with it
 *
 * Call it at startup before any VM can start. Returns what it did, for the log, what it couldn't
 * do, in which case a VM may have no disk, and notes for the user: a clone they started is gone.
 */
export function recoverLinkedClones(disksDir: string, library: VmConfig[]): { done: string[]; stuck: StuckClone[]; notes: CloneNote[] } {
  let names: string[]
  try {
    names = readdirSync(disksDir).filter((f) => f.toLowerCase().endsWith(LINK_SUFFIX))
  } catch {
    return { done: [], stuck: [], notes: [] } // folder missing
  }
  const done: string[] = []
  const stuck: StuckClone[] = []
  const notes: CloneNote[] = []
  for (const f of names) {
    const file = join(disksDir, f)
    let m: LinkMarker
    try {
      m = JSON.parse(readFileSync(file, 'utf8')) as LinkMarker
      if (typeof m.diskPath !== 'string' || typeof m.base !== 'string' || typeof m.target !== 'string') throw new Error('bad marker')
    } catch {
      continue // not one we can read: leave it rather than guess
    }
    try {
      // half-written overlays, see cloneVm. The disks folder scan gets the new VM's, not the source's
      for (const f of [m.diskPath, m.target]) tryRemove(`${f}${CLONE_SUFFIX}`)
      // the clone is named after its overlay, see cloneVm
      const source = library.find((c) => samePath(c.diskPath, m.diskPath))?.name ?? basename(m.diskPath)
      const copy = basename(m.target).replace(/\.qcow2$/i, '')
      if (!existsSync(m.diskPath)) {
        if (existsSync(m.base)) {
          renameSync(m.base, m.diskPath)
          done.push(`moved ${m.base} back to ${m.diskPath}`)
          notes.push({
            title: `The linked clone ${copy} wasn't made`,
            body: `The app was closed while it was cloning ${source}. ${source}'s disk is back where it was and nothing on it changed. Clone it again to make the copy.`
          })
        }
        tryRemove(m.target) // an overlay is only made after the source's, so this is a no-op
      } else {
        if (existsSync(m.base)) chmodSync(m.base, 0o444)
        if (existsSync(m.target) && !library.some((c) => samePath(c.diskPath, m.target))) {
          tryRemove(m.target)
          done.push(`removed ${m.target}, a linked clone that was never saved`)
          notes.push({
            title: `The linked clone ${copy} wasn't made`,
            body: `The app was closed just before the clone of ${source} was saved, so its half-made disk was removed. ${source} works as before, now as a linked clone on ${m.base}. Clone it again to make the copy.`
          })
        }
      }
      rmSync(file)
    } catch (e) {
      // the base is in use or can't be moved: keep the marker and try again at the next start
      if (!existsSync(m.diskPath) && existsSync(m.base)) {
        const why = e instanceof Error ? e.message : String(e)
        stuck.push({
          diskPath: m.diskPath,
          message: `A linked clone was cut off and the disk couldn't be moved back (${why}). Move ${m.base} back to ${m.diskPath} before you start that VM, or restart the app to try again.`
        })
      }
    }
  }
  return { done, stuck, notes }
}

function needOff(runner: VmRunner, cfg: VmConfig, what: string): void {
  if (runner.isRunning(cfg.name)) throw new Error(`Power off ${cfg.name} before you ${what}.`)
}

/** tidy-up after a failure must never replace the error that caused it */
function tryRemove(path: string): void {
  try {
    rmSync(path, { force: true })
  } catch {
    // in use or no permission: leave it, the startup cleanup or the next write deals with it
  }
}

/** "save state" when the only snapshot is the quick save, "profiles" otherwise */
const snapshotWord = (snaps: ImgSnapshot[]) => (snaps.every((s) => s.name === QUICKSAVE) ? 'save state' : 'profiles')

/** Only growing is allowed. Shrinking a disk under the guest's partitions destroys data. */
export async function resizeDisk(runner: VmRunner, cfg: VmConfig, sizeGB: number): Promise<void> {
  needOff(runner, cfg, 'resize its disk')
  if (!Number.isInteger(sizeGB) || sizeGB < 1 || sizeGB > 16384) throw new Error('Pick a whole number of GB between 1 and 16384')
  if (!existsSync(cfg.diskPath)) return // no disk file yet, the new size is used when it's created
  const img = runner.img()
  const info = await img.info(cfg.diskPath)
  if (sizeGB * GB < info.virtualBytes) throw new Error(`The disk is already ${Math.round(info.virtualBytes / GB)} GB. It can only grow.`)
  if (sizeGB * GB === info.virtualBytes) return
  if (info.snapshots.length > 0) throw new Error(`qemu-img can't resize a disk that has snapshots. Delete this VM's ${snapshotWord(info.snapshots)} first.`)
  await img.resize(cfg.diskPath, sizeGB)
}

/** "D:" for a path on a drive, the \\server\share root for a network path */
export function driveOf(path: string): string {
  const root = parse(resolve(path)).root.replace(/[\\/]+$/, '')
  return root || resolve(path)
}

function gbText(n: number): string {
  const tenths = Math.round((n / GB) * 10) / 10
  return `${tenths < 10 ? tenths.toFixed(1) : Math.round(tenths)} GB`
}

/** Left free on top of a copy, so a compact or clone never runs the drive (maybe C:) down to nothing. */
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
function freeBytesAt(path: string): number | null {
  try {
    const s = statfsSync(dirname(path))
    return s.bavail * s.bsize
  } catch {
    return null
  }
}

function sizeOrZero(path: string): number {
  try {
    return statSync(path).size
  } catch {
    return 0
  }
}

type FreeAt = (path: string) => number | null

/** Throws when the drive `target` goes on can't hold `size` bytes. `target` itself counts as free. */
function needRoom(doing: string, size: number, target: string, freeAt: FreeAt, tip?: string): void {
  const free = freeAt(target)
  if (free === null) return
  const err = spaceError(doing, size, free + sizeOrZero(target), driveOf(target), tip)
  if (err) throw new Error(err)
}

/** Rewrites the disk into a fresh file, which gives back the space the guest has freed. */
export async function compactDisk(runner: VmRunner, cfg: VmConfig, freeAt: FreeAt = freeBytesAt): Promise<{ before: number; after: number }> {
  needOff(runner, cfg, 'compact its disk')
  if (!existsSync(cfg.diskPath)) throw new Error('This VM has no disk file yet')
  const img = runner.img()
  const info = await img.info(cfg.diskPath)
  // convert doesn't copy internal snapshots, they would be gone afterwards
  if (info.snapshots.length > 0) throw new Error(`Compacting would throw away this VM's ${snapshotWord(info.snapshots)}. Delete them first if you really want to.`)
  if (info.backingFile) throw new Error('This disk is a linked clone. Compacting it would copy the whole base disk into it.')
  const tmp = `${cfg.diskPath}${COMPACT_SUFFIX}`
  needRoom('Compacting', info.actualBytes, tmp, freeAt)
  try {
    // convert overwrites a leftover from a compact that was cut off
    await img.convert(cfg.diskPath, tmp)
    // one rename that replaces the disk. With two (disk -> .old, tmp -> disk) a crash in between
    // leaves no file at diskPath, and the next Power on would create a blank disk there
    renameSync(tmp, cfg.diskPath)
  } catch (e) {
    tryRemove(tmp) // the original is untouched
    throw e
  }
  return { before: info.actualBytes, after: (await img.info(cfg.diskPath)).actualBytes }
}

/**
 * The clone gets the same forwards on the next host ports no other VM uses, so both can
 * run at once. Two VMs on one host port means whichever starts second fails.
 */
export function shiftForwards(forwards: PortForward[], others: VmConfig[]): PortForward[] {
  const used = new Set(others.flatMap((c) => c.forwards.map((f) => `${f.proto}:${f.hostPort}`)))
  return forwards.map((f) => {
    let port = f.hostPort
    while (used.has(`${f.proto}:${port}`) && port < 65535) port++
    used.add(`${f.proto}:${port}`)
    return { ...f, hostPort: port }
  })
}

/**
 * Full clone: an independent copy of the disk.
 * Linked clone: both VMs become thin overlays on a shared read-only base, so the copy
 * takes seconds and almost no space. The source's current disk turns into that base.
 * `library` is every VM, the source included. `save` stores the new VM's config and returns it
 * as stored; it runs before a linked clone's marker is removed, so a stop in between still gets
 * the unused overlay cleaned up.
 */
export async function cloneVm(
  runner: VmRunner,
  paths: DataPaths,
  cfg: VmConfig,
  newName: string,
  linked: boolean,
  library: VmConfig[],
  save: (copy: VmConfig) => VmConfig = (c) => c,
  freeAt: FreeAt = freeBytesAt
): Promise<VmConfig> {
  const name = newName.trim()
  const err = validateVmName(name)
  if (err) throw new Error(err)
  // config files are per name and Windows file names ignore case
  if (library.some((o) => o.name.toLowerCase() === name.toLowerCase())) throw new Error(`A VM called "${name}" already exists`)
  needOff(runner, cfg, 'clone it')
  if (!existsSync(cfg.diskPath)) throw new Error('This VM has no disk yet, there is nothing to clone')
  const target = join(paths.disks, `${name}.qcow2`)
  if (existsSync(target)) throw new Error(`${target} already exists`)

  const img = runner.img()
  let marker: string | null = null
  if (!linked) {
    // written under a name no VM can use, so a copy the app is killed in the middle of is
    // recognisable as ours and cleaned up at the next start instead of looking like a real disk
    const part = `${target}${CLONE_SUFFIX}`
    // the copy is flattened, so a full clone of a linked clone also holds its base's data
    const info = await img.info(cfg.diskPath)
    const base = info.backingFile ? await img.info(resolve(dirname(cfg.diskPath), info.backingFile)).then((b) => b.actualBytes, () => 0) : 0
    // a linked clone refuses a disk with snapshots and points back here, so only offer it when it works
    const tip = info.snapshots.length > 0 ? undefined : 'Free up some space, or make a linked clone, which takes almost none.'
    needRoom('A full clone', info.actualBytes + base, part, freeAt, tip)
    try {
      // convert overwrites a leftover from a clone that was cut off
      await img.convert(cfg.diskPath, part)
      renameSync(part, target)
    } catch (e) {
      tryRemove(part) // don't leave a half-written disk that blocks the next try
      throw e
    }
  } else {
    const info = await img.info(cfg.diskPath)
    if (info.snapshots.length > 0) {
      const what = snapshotWord(info.snapshots)
      throw new Error(`A linked clone freezes the current disk as a shared base, and this VM's ${what} would be stuck inside it. Delete them first, or make a full clone.`)
    }
    const base = cfg.diskPath.replace(/\.qcow2$/i, '') + `.base-${Date.now().toString(36)}.qcow2`
    // written first, so a clone the app is stopped in the middle of can be put right at the next start
    marker = join(paths.disks, `${basename(base)}${LINK_SUFFIX}`)
    writeFileSync(marker, JSON.stringify({ diskPath: cfg.diskPath, base, target } satisfies LinkMarker))
    try {
      renameSync(cfg.diskPath, base)
    } catch (e) {
      tryRemove(marker)
      throw e
    }
    // each overlay is written under a temporary name and renamed into place, so a file at either
    // path is always a whole overlay. qemu-img killed mid-write would otherwise leave half of one
    // where recoverLinkedClones takes it for finished. The overlay stores the base's path, not its own
    const overlay = async (file: string) => {
      await img.createOverlay(`${file}${CLONE_SUFFIX}`, base)
      renameSync(`${file}${CLONE_SUFFIX}`, file)
    }
    try {
      await overlay(cfg.diskPath)
      await overlay(target)
    } catch (e) {
      for (const f of [target, cfg.diskPath]) {
        tryRemove(`${f}${CLONE_SUFFIX}`)
        tryRemove(f)
      }
      try {
        renameSync(base, cfg.diskPath) // put the original back
      } catch {
        // something still has a file open. The marker stays, and recoverLinkedClones finishes the
        // job at the next start of the app, which is when whatever had it open is gone
        const why = e instanceof Error ? e.message : String(e)
        if (existsSync(cfg.diskPath)) {
          // the source's overlay couldn't be removed: it is a whole one, so the VM works on top of
          // the base, and the next start only tidies up
          throw new Error(`${why}

${cfg.name} still works, on top of ${base}. Restart the app to finish tidying up.`)
        }
        // no disk at the VM's path: a Power on now would make a blank one there
        runner.holdStarts(cfg.name, true, `${cfg.name}'s disk is still at ${base}. Restart the app and it moves it back.`)
        throw new Error(`${why}

${cfg.name}'s disk couldn't be moved back yet. Restart the app before you start ${cfg.name}: it moves the disk back from ${base}.`)
      }
      tryRemove(marker)
      throw e
    }
    // the base must never change again or both overlays break
    chmodSync(base, 0o444)
  }
  const saved = save({ ...cfg, name, diskPath: target, forwards: shiftForwards(cfg.forwards, library), autostart: false, resumeLast: false })
  if (marker) tryRemove(marker)
  return saved
}
