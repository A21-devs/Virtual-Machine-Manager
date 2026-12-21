import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { VmConfig } from '@shared/config'
import { resumeHardware, type HibernatedInfo, type Profile, type ProfileWork, type ResumeHardware } from '@shared/ipc'
import type { DataPaths } from './paths'
import { agentHibernate } from './agent'
import { needDiskBack } from './disks'
import { QUICKSAVE, type VmRunner } from './vmRunner'
import { freeBytesAt, needSaveRoom, reserveSave, type FreeAt } from './space'

interface Meta {
  label: string
  note: string
  created: number
  session?: boolean
}

type MetaFile = Record<string, Meta>

/** how long a guest gets to write its memory to disk and power off */
const HIBERNATE_TIMEOUT_MS = 5 * 60_000
const MAX_LABEL = 80

/** Tags end up in file names, so anything that could step out of the profiles folder is refused. */
function checkTag(tag: string): void {
  if (typeof tag !== 'string' || !tag || /[\\/]|\.\./.test(tag)) throw new Error('Bad profile id')
}

function cleanLabel(label: string): string {
  const clean = label.trim()
  if (!clean) throw new Error('Give the profile a name')
  if (clean.length > MAX_LABEL) throw new Error(`Profile name is too long (${MAX_LABEL} max)`)
  return clean
}

/** Profiles are internal qcow2 snapshots. Labels, notes and screenshots live next to them in profiles/<vm>/. */
/**
 * The hardware stored with a hibernated marker, or null when it's missing (a marker from before
 * #260) or doesn't look right. Half a set would make wrong comparisons, so it's all or nothing.
 */
function readHardware(v: unknown): ResumeHardware | null {
  if (typeof v !== 'object' || v === null) return null
  const h = v as Record<string, unknown>
  const num = (k: string) => typeof h[k] === 'number' && Number.isFinite(h[k])
  const str = (k: string) => typeof h[k] === 'string'
  if (!num('cpus') || !num('ramMB') || !str('diskBus') || !str('firmware') || !str('network') || !str('nic') || !str('video')) return null
  return resumeHardware(h as unknown as ResumeHardware)
}

export class Profiles {
  /** VMs with a take/launch/remove in flight */
  private busy = new Map<string, ProfileWork>()
  /** the profile a launch or delete is working on, so the Profiles tab can mark its row */
  private tags = new Map<string, string>()
  /** VMs with an edit in flight. Edits are quick, so a take/launch/remove waits for them instead of refusing */
  private editing = new Map<string, Promise<void>>()

  constructor(
    private readonly paths: DataPaths,
    private readonly runner: VmRunner,
    /** told when a VM starts or finishes a profile operation, so the toolbar can show it */
    private readonly onWork: (vm: string, work: ProfileWork | null, tag?: string) => void = () => undefined,
    private readonly freeAt: FreeAt = freeBytesAt
  ) {}

  private dir(vm: string): string {
    return join(this.paths.profiles, vm)
  }

  /**
   * One profile operation per VM at a time. A take waits minutes for the guest to hibernate,
   * and a launch or a second take during that would kill it or ask it to hibernate twice.
   */
  private async exclusive<T>(vm: string, work: ProfileWork, fn: () => Promise<T>, tag?: string): Promise<T> {
    if (this.busy.has(vm)) throw new Error(`${vm} is still busy with another profile. Wait for it to finish.`)
    this.busy.set(vm, work)
    if (tag) this.tags.set(vm, tag)
    this.onWork(vm, work, tag)
    try {
      // an edit that checked the profile exists could otherwise write its meta entry back after a remove
      await this.editing.get(vm)?.catch(() => undefined)
      return await fn()
    } finally {
      this.busy.delete(vm)
      this.tags.delete(vm)
      this.onWork(vm, null)
    }
  }

  /** true while a take/launch/remove runs for this VM. The VM can be off in the middle of one. */
  isBusy(vm: string): boolean {
    return this.busy.has(vm)
  }

  /** true while a label or note edit is writing this VM's profiles.json */
  isEditing(vm: string): boolean {
    return this.editing.has(vm)
  }

  /** every VM with a profile operation running, and which one */
  work(): Record<string, ProfileWork> {
    return Object.fromEntries(this.busy)
  }

  /** for a running launch or delete, the profile it works on, by VM */
  workTags(): Record<string, string> {
    return Object.fromEntries(this.tags)
  }

  private shotFile(vm: string, tag: string): string {
    checkTag(tag)
    return join(this.dir(vm), `${tag}.png`)
  }

  private hibernatedFile(vm: string): string {
    return join(this.dir(vm), 'hibernated.json')
  }

  /**
   * Remembers that the VM was put away with a toolbar Save state that hibernated the guest: QEMU
   * is off, but the guest's disk holds its whole session and the next boot resumes it. Nothing
   * else on the host shows that. Cleared by the next start (see clearHibernated).
   *
   * Keeps the hardware the guest hibernated with (#260). The Hardware tab is locked while the VM
   * runs, so the saved config is what it ran with.
   */
  markHibernated(cfg: VmConfig): void {
    mkdirSync(this.dir(cfg.name), { recursive: true })
    writeFileSync(this.hibernatedFile(cfg.name), JSON.stringify({ at: Date.now(), hardware: resumeHardware(cfg) }), 'utf8')
  }

  /** the VM booted (which resumes or throws away the hibernated session) or was removed */
  clearHibernated(vm: string): void {
    rmSync(this.hibernatedFile(vm), { force: true })
  }

  /** true while the VM is off with a hibernated session on its disk, see markHibernated */
  isHibernated(vm: string): boolean {
    return existsSync(this.hibernatedFile(vm))
  }

  /**
   * The marker with when the guest hibernated, or null when there is none. A marker that can't be
   * read (cut off while it was written, or held open by another program) still means the session
   * is there, just not since when, the same answer isHibernated gives.
   */
  hibernatedInfo(vm: string): HibernatedInfo | null {
    let text: string
    try {
      text = readFileSync(this.hibernatedFile(vm), 'utf8')
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : { at: null, hardware: null }
    }
    try {
      const { at, hardware } = JSON.parse(text) as { at?: unknown; hardware?: unknown }
      return { at: typeof at === 'number' && Number.isFinite(at) ? at : null, hardware: readHardware(hardware) }
    } catch {
      return { at: null, hardware: null }
    }
  }

  /**
   * A clone copies the disk as it is, so a hibernated source's session is on the new VM's disk
   * too and its first boot resumes it. Gives the new VM the same marker, keeping the source's
   * `at`: the session is from then, not from the clone. A source that isn't hibernated clears
   * any marker a deleted VM of the same name left behind.
   */
  copyHibernated(from: string, to: string): void {
    if (!this.isHibernated(from)) {
      this.clearHibernated(to)
      return
    }
    mkdirSync(this.dir(to), { recursive: true })
    copyFileSync(this.hibernatedFile(from), this.hibernatedFile(to))
  }

  private readMeta(vm: string): MetaFile {
    try {
      return JSON.parse(readFileSync(join(this.dir(vm), 'profiles.json'), 'utf8')) as MetaFile
    } catch {
      return {}
    }
  }

  private writeMeta(vm: string, meta: MetaFile): void {
    mkdirSync(this.dir(vm), { recursive: true })
    const f = join(this.dir(vm), 'profiles.json')
    writeFileSync(`${f}.tmp`, JSON.stringify(meta, null, 2), 'utf8')
    renameSync(`${f}.tmp`, f)
  }

  async list(cfg: VmConfig): Promise<Profile[]> {
    if (!existsSync(cfg.diskPath)) return []
    const info = await this.runner.img().info(cfg.diskPath)
    const meta = this.readMeta(cfg.name)
    return info.snapshots
      .filter((s) => s.name !== QUICKSAVE)
      .map((s) => ({
        tag: s.name,
        // snapshots made outside the app just show their QEMU name
        label: meta[s.name]?.label ?? s.name,
        note: meta[s.name]?.note ?? '',
        created: meta[s.name]?.created ?? s.dateSec * 1000,
        kind: s.vmStateSize > 0 ? ('full' as const) : meta[s.name]?.session ? ('session' as const) : ('disk' as const),
        hasShot: existsSync(this.shotFile(cfg.name, s.name))
      }))
      .sort((a, b) => b.created - a.created)
  }

  /**
   * Saves a new profile. A running VM saves its whole session (see takeSession). A VM that is
   * off gets a disk-only snapshot, which is quick and needs nothing from the guest.
   */
  take(cfg: VmConfig, label: string, note: string, anyway = false): Promise<Profile> {
    return this.exclusive(cfg.name, 'saving', async () => {
      const clean = cleanLabel(label)
      // before the off branch, which would say the VM has no disk yet and to power it on
      needDiskBack(this.runner, cfg)
      const status = this.runner.state(cfg.name).status
      // Save anyway was offered for a running session. Turned off since, it would quietly make a
      // disk-only profile instead, which isn't what was asked for
      if (status === 'off' && anyway) throw new Error(`${cfg.name} is off now, so there's no running session to save. Save the profile again to save its disk.`)
      if (status === 'off') return this.takeDisk(cfg, clean, note.trim())
      if (status === 'starting') throw new Error(`${cfg.name} is still starting. Try again once it is up.`)
      // a stopped guest can't answer the agent, and that would look like the agent is missing
      if (status !== 'running') throw new Error('Resume the VM first, a paused guest cannot save itself')
      // before the guest is asked to hibernate, a refusal afterwards would leave it off.
      // anyway: the user saw this refusal and chose to save regardless
      if (!anyway) needSaveRoom(cfg, this.freeAt)
      // right after the check, so a compact or clone on another VM leaves room for this save
      const release = reserveSave(cfg)
      try {
        return await this.takeSession(cfg, clean, note.trim(), release)
      } finally {
        release()
      }
    })
  }

  /**
   * qemu-img snapshot -c on the powered-off disk. Launching it later rolls back and boots cold,
   * unless the guest was put away hibernated: then the disk holds the session and launching it
   * resumes that, so it is a session profile.
   */
  private async takeDisk(cfg: VmConfig, label: string, note: string): Promise<Profile> {
    if (!existsSync(cfg.diskPath)) throw new Error(`${cfg.name} has no disk yet. Power it on once first.`)
    const tag = `p${Date.now().toString(36)}`
    const session = this.isHibernated(cfg.name)
    await this.runner.img().snapshotCreate(cfg.diskPath, tag)
    const meta = this.readMeta(cfg.name)
    meta[tag] = session ? { label, note, created: Date.now(), session: true } : { label, note, created: Date.now() }
    this.writeMeta(cfg.name, meta)
    return { tag, label, note, created: meta[tag].created, kind: session ? 'session' : 'disk', hasShot: false }
  }

  /**
   * Saves the running session. QEMU can't save WHPX memory, so the guest hibernates:
   * everything open is written to its own disk and it powers off. Snapshotting that disk
   * captures the whole session, and booting the snapshot later resumes it.
   */
  private async takeSession(cfg: VmConfig, clean: string, note: string, saved: () => void): Promise<Profile> {
    const tag = `p${Date.now().toString(36)}`

    mkdirSync(this.dir(cfg.name), { recursive: true })
    // a missing screenshot isn't worth failing the save over
    await this.runner.screendump(cfg.name, this.shotFile(cfg.name, tag)).catch(() => undefined)
    try {
      await agentHibernate(this.runner.agentPortOf(cfg.name))
    } catch (e) {
      rmSync(this.shotFile(cfg.name, tag), { force: true })
      throw new Error(`needs-guest-setup: ${e instanceof Error ? e.message : String(e)}`)
    }
    this.runner.markExpectedExit(cfg.name)
    const how = await this.runner.waitForPowerOff(cfg.name, HIBERNATE_TIMEOUT_MS)
    // the guest has written what it's going to write, the snapshot and boot after it take no room
    saved()
    if (how === 'timeout') {
      // still running, so a later crash should be reported again, and there's no profile for the screenshot
      this.runner.markExpectedExit(cfg.name, false)
      rmSync(this.shotFile(cfg.name, tag), { force: true })
      throw new Error(`${cfg.name} did not finish saving within 5 minutes. Check its window.`)
    }
    if (how !== 'guest') {
      // Force off or QEMU's window was closed mid-hibernate. The disk holds a half-written
      // image the guest throws away on its next boot, so a snapshot of it would resume nothing.
      rmSync(this.shotFile(cfg.name, tag), { force: true })
      throw new Error(`${cfg.name} was turned off before the guest finished saving, so no profile was made.`)
    }
    // the live disk is hibernated now, until the boot below. That boot may wait or not happen at
    // all during a quit, and the snapshot can still fail
    this.markHibernated(cfg)

    await this.runner.img().snapshotCreate(cfg.diskPath, tag)
    const meta = this.readMeta(cfg.name)
    meta[tag] = { label: clean, note, created: Date.now(), session: true }
    this.writeMeta(cfg.name, meta)
    // pick up right where it was, so saving a profile doesn't end the session. During a quit that
    // no longer waits for this save, the boot waits for Don't quit: the profile is made either way
    await this.runner.startAfterWork(cfg)
    return { tag, label: clean, note, created: meta[tag].created, kind: 'session', hasShot: existsSync(this.shotFile(cfg.name, tag)) }
  }

  /** Rolls back to the profile and boots it. A session profile resumes everything that was open. */
  launch(cfg: VmConfig, tag: string, force: boolean): Promise<void> {
    return this.exclusive(cfg.name, 'launching', () => this.launchNow(cfg, tag, force), tag)
  }

  private async launchNow(cfg: VmConfig, tag: string, force: boolean): Promise<void> {
    checkTag(tag)
    needDiskBack(this.runner, cfg)
    if (this.runner.isRunning(cfg.name)) {
      if (!force) throw new Error('vm-running')
      this.runner.kill(cfg.name)
      await this.runner.waitForExit(cfg.name, 15_000)
    }
    if ((await this.restore(cfg, tag)) === 'applied') await this.runner.start(cfg)
  }

  /** Rolls the disk back to the profile. Full (RAM) profiles boot straight into the saved state instead. */
  async restore(cfg: VmConfig, tag: string): Promise<'applied' | 'booted'> {
    if (this.runner.isRunning(cfg.name)) {
      throw new Error('Power off the VM first. Rolling back the disk under a running guest would corrupt it.')
    }
    const snap = (await this.runner.img().info(cfg.diskPath)).snapshots.find((s) => s.name === tag)
    if (!snap) throw new Error('That profile no longer exists on the disk')
    if (snap.vmStateSize > 0) {
      await this.runner.start(cfg, { loadState: tag })
      return 'booted'
    }
    await this.runner.img().snapshotApply(cfg.diskPath, tag)
    return 'applied'
  }

  remove(cfg: VmConfig, tag: string): Promise<void> {
    return this.exclusive(cfg.name, 'removing', () => this.removeNow(cfg, tag), tag)
  }

  private async removeNow(cfg: VmConfig, tag: string): Promise<void> {
    checkTag(tag)
    needDiskBack(this.runner, cfg)
    if (this.runner.isRunning(cfg.name)) await this.runner.deleteSnapshotLive(cfg.name, tag)
    else await this.runner.img().snapshotDelete(cfg.diskPath, tag)
    const meta = this.readMeta(cfg.name)
    delete meta[tag]
    this.writeMeta(cfg.name, meta)
    rmSync(this.shotFile(cfg.name, tag), { force: true })
  }

  /**
   * Changes a profile's label and note. Refused while a take/launch/remove runs, and those wait for
   * an edit that is already going, so the edit never writes profiles.json under them. Two edits of
   * the same VM run one after the other.
   */
  edit(cfg: VmConfig, tag: string, label: string, note: string): Promise<void> {
    const vm = cfg.name
    if (this.busy.has(vm)) return Promise.reject(new Error(`${vm} is still busy with another profile. Wait for it to finish.`))
    const before = this.editing.get(vm)
    const run = (async () => {
      await before?.catch(() => undefined)
      await this.editNow(cfg, tag, label, note)
    })()
    this.editing.set(vm, run)
    const done = () => {
      if (this.editing.get(vm) === run) this.editing.delete(vm)
    }
    run.then(done, done)
    return run
  }

  private async editNow(cfg: VmConfig, tag: string, label: string, note: string): Promise<void> {
    checkTag(tag)
    const clean = cleanLabel(label)
    if (!(await this.list(cfg)).some((p) => p.tag === tag)) throw new Error('That profile no longer exists on the disk')
    const meta = this.readMeta(cfg.name)
    meta[tag] = { ...meta[tag], label: clean, note: note.trim(), created: meta[tag]?.created ?? Date.now() }
    this.writeMeta(cfg.name, meta)
  }

  /** the screenshot as a data: URL, or null if there isn't one */
  shot(vm: string, tag: string): string | null {
    const f = this.shotFile(vm, tag)
    if (!existsSync(f)) return null
    return `data:image/png;base64,${readFileSync(f).toString('base64')}`
  }

  /** keeps labels and screenshots attached when a VM is renamed */
  rename(from: string, to: string): void {
    if (from === to || !existsSync(this.dir(from))) return
    // a case-only rename is the same folder on Windows, the merge below would delete it
    if (!existsSync(this.dir(to)) || from.toLowerCase() === to.toLowerCase()) {
      renameSync(this.dir(from), this.dir(to))
      return
    }
    // a deleted VM can leave its folder under the new name. Tags are unique per snapshot,
    // so the two merge without clashing, and the renamed VM's entries win.
    const merged = { ...this.readMeta(to), ...this.readMeta(from) }
    for (const f of readdirSync(this.dir(from))) {
      if (f.endsWith('.png') || f === 'hibernated.json') renameSync(join(this.dir(from), f), join(this.dir(to), f))
    }
    this.writeMeta(to, merged)
    rmSync(this.dir(from), { recursive: true, force: true })
  }
}
