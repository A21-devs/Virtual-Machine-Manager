import type { VmConfig } from './config'

export type VmStatus = 'off' | 'starting' | 'running' | 'paused'

export interface VmRuntimeState {
  name: string
  status: VmStatus
  pid: number | null
  startedAt: number | null
}

/** a profile operation running on a VM. Everything but Force off waits for it */
export type ProfileWork = 'saving' | 'launching' | 'removing'
/** a clone, compact or grow working on a VM's disk. Nothing may start or change the VM meanwhile */
export type DiskWork = 'cloning' | 'compacting' | 'growing'
/** anything long running on a VM that the toolbar has to wait for */
export type VmWork = ProfileWork | DiskWork

/** what vmWork() answers */
export interface VmWorkState {
  /** VMs with a profile operation or disk work running, by name */
  work: Record<string, VmWork>
  /** for a profile launch or delete, the tag of the profile it works on, by VM name */
  tags: Record<string, string>
}

/** shown instead of the status while a profile operation or disk work runs (toolbar, library, tray) */
export const workLabel = {
  saving: 'Saving profile',
  launching: 'Launching profile',
  removing: 'Deleting profile',
  cloning: 'Cloning',
  compacting: 'Compacting disk',
  growing: 'Growing disk'
} as const satisfies Record<VmWork, string>

/** the work in a sentence: "Kali is having its disk compacted" */
export const workText = {
  saving: 'saving a profile',
  launching: 'launching a profile',
  removing: 'deleting a profile',
  cloning: 'being cloned',
  compacting: 'having its disk compacted',
  growing: 'getting a bigger disk'
} as const satisfies Record<VmWork, string>

export interface HostInfo {
  /** this app's version, from package.json */
  appVersion: string
  qemuPath: string | null
  qemuVersion: string | null
  accel: 'whpx' | 'tcg' | null
  dataRoot: string
  isos: string[]
  /** .iso files in the ISOs folder left out of isos because they look like they're still being copied in */
  isosWriting: string[]
  cpuCount: number
  totalRamMB: number
}

/** What a running VM's QEMU process uses. cpuPercent is of the whole PC (all cores = 100) */
export interface VmUsage {
  cpuPercent: number
  memMB: number
}

export type PowerAction = 'pause' | 'resume' | 'reset' | 'shutdown' | 'kill'

/**
 * savevm: RAM written into the qcow2 (TCG only). hibernate: the guest saves itself and powers off (WHPX).
 * needs-setup: the guest agent didn't answer, the guest needs the one-time setup first.
 */
export type SaveStateResult = { method: 'savevm' } | { method: 'hibernate' } | { method: 'needs-setup'; reason: string }

/**
 * How a toolbar Save state that hibernates the guest ended. guest: it powered itself off, saved.
 * host: it was turned off from outside before it finished, nothing was saved. timeout: still running.
 */
/** how long a toolbar Save state waits for a hibernating guest to turn off, same as a profile save */
export const HIBERNATE_WAIT_MS = 5 * 60_000
/**
 * How much longer the app keeps watching a Save state that timed out. A big guest on a slow disk
 * can take that long, after this a guest turning itself off is more likely a shutdown from inside.
 */
export const HIBERNATE_LATE_MS = 25 * 60_000

export interface HibernateEnd {
  name: string
  /** 'late': it had timed out, then the guest powered itself off within HIBERNATE_LATE_MS */
  how: 'guest' | 'host' | 'timeout' | 'late'
}

/** resumed: a save state was loaded. warning: something the user has to know about (it's still running) */
export interface StartResult {
  resumed: boolean
  warning?: string
}

/** A VM auto-start has to tell the user about. error: it didn't start. warning: it started, but read this. */
export interface AutostartIssue {
  name: string
  error?: string
  warning?: string
}

/** a host port: free, taken by a program, or in a range Windows keeps for itself */
export type PortState = 'free' | 'in-use' | 'reserved'

const FILE_PREFIX = 'with-file:'

/**
 * An error that comes with a file the user has to do something about, like a disk a failed linked
 * clone couldn't move back. IPC only keeps an error's message, so the path rides at its start
 * ("with-file:<path>" and a line break) and splitFileError takes it off again in the renderer.
 */
export function errorWithFile(file: string, message: string): Error {
  return new Error(`${FILE_PREFIX}${file}\n${message}`)
}

/** the file an errorWithFile carries and the message to show, or no file for any other error text */
export function splitFileError(text: string): { file: string | null; message: string } {
  const nl = text.indexOf('\n')
  if (!text.startsWith(FILE_PREFIX) || nl < 0) return { file: null, message: text }
  const file = text.slice(FILE_PREFIX.length, nl)
  return file ? { file, message: text.slice(nl + 1) } : { file: null, message: text }
}

const NO_ROOM_PREFIX = 'no-room-to-save:'

/** bytes in GB the way the free space messages put them: 4.5 GB, 18 GB. The clone dialog uses it too */
export function gbText(n: number): string {
  const tenths = Math.round((n / 1024 ** 3) * 10) / 10
  return `${tenths < 10 ? tenths.toFixed(1) : Math.round(tenths)} GB`
}

/**
 * The free space check before saving a running session failed. It's a guess on purpose (the app
 * can't tell how much the save really adds to the disk file), so the UI offers Save anyway.
 */
export function noRoomError(message: string): Error {
  return new Error(`${NO_ROOM_PREFIX}${message}`)
}

/** the message of a noRoomError without its marker, or null for any other error text */
export function splitNoRoom(text: string): string | null {
  return text.startsWith(NO_ROOM_PREFIX) ? text.slice(NO_ROOM_PREFIX.length) : null
}

/**
 * Something the app put right at startup that the user should hear about, shown once as a toast.
 * error: they have to do something before a VM can start.
 */
export interface StartupNote {
  kind: 'info' | 'error'
  title: string
  body: string
  /** a file the note asks the user to do something with, offered as Show in folder */
  path?: string
}

/**
 * A named save point ("profile"), stored as an internal qcow2 snapshot.
 * session = taken while running: the guest hibernated first, so launching it brings back
 *           everything that was open.
 * full = has QEMU memory in it (savevm, only possible without WHPX).
 * disk = plain disk snapshot, launching it cold boots that disk.
 */
export interface Profile {
  tag: string
  label: string
  note: string
  created: number
  kind: 'disk' | 'full' | 'session'
  hasShot: boolean
}

/** What closing the window does while VMs run. ask: the dialog, tray: keep them running, quit: shut them down */
export type CloseBehavior = 'ask' | 'tray' | 'quit'

/** App-wide settings, from settings.json in Electron's userData folder */
export interface AppSettings {
  /** where vms, disks, ISOs, logs and profiles live */
  dataRoot: string
  /** full path to qemu-system-x86_64.exe, '' = find it automatically */
  qemuPath: string
  closeBehavior: CloseBehavior
}

/** What qemu-img says about a VM's disk file. exists is false before the VM's first boot. */
export interface DiskInfo {
  exists: boolean
  /** the size the guest sees */
  virtualBytes: number
  /** what the file takes on the host's drive */
  actualBytes: number
  /** set for a linked clone: the shared read-only disk it is built on */
  backingFile: string | null
  /** profiles plus the save state, if any. Resize and compact refuse while there are some */
  snapshotCount: number
}

/**
 * The hardware a hibernated guest is likely to notice at resume (#30, #260): what resumeRisks
 * compares. Stored with the marker, so an edit is compared with what the guest hibernated with.
 */
export type ResumeHardware = Pick<VmConfig, 'cpus' | 'ramMB' | 'diskBus' | 'firmware' | 'network' | 'nic' | 'video'>

export function resumeHardware(cfg: ResumeHardware): ResumeHardware {
  return { cpus: cfg.cpus, ramMB: cfg.ramMB, diskBus: cfg.diskBus, firmware: cfg.firmware, network: cfg.network, nic: cfg.nic, video: cfg.video }
}

/** A VM put away with its guest hibernated, see VmmApi.hibernated */
export interface HibernatedInfo {
  /** when the guest hibernated (ms). A clone keeps its source's time. null if the marker can't be read */
  at: number | null
  /** the hardware it hibernated with. null for a marker written before this was kept, or unreadable */
  hardware: ResumeHardware | null
}

/** What the clone dialog needs to know before Clone is clicked. The clone itself checks again. */
export interface CloneInfo {
  /** why a linked clone would be refused (profiles or a save state on the disk), or null */
  linkedRefusal: string | null
  /** about what a full clone writes: the disk plus a linked clone's base, which the copy flattens */
  fullBytes: number
  /** free bytes on the drive of the disks folder, less what other copies there still write. null when Windows won't say */
  free: number | null
  /** that drive, "C:" */
  drive: string
  /** the free space refusal a full clone would get right now, or null */
  fullRefusal: string | null
}

/** Everything the renderer can call. Implemented in main/ipc.ts, exposed in preload. */
export interface VmmApi {
  host(): Promise<HostInfo>
  list(): Promise<VmConfig[]>
  /** defaults for a new VM. With a name, the disk file is named after it and never one that already exists */
  newConfig(name?: string): Promise<VmConfig>
  save(cfg: VmConfig, previousName?: string): Promise<VmConfig>
  remove(name: string): Promise<void>
  /** resume: load the save state if the disk has one */
  start(name: string, opts?: { resume?: boolean }): Promise<StartResult>
  /**
   * Starts the VMs marked for auto-start. Called by the UI once it's listening for events,
   * onAutostartIssue among them. Only the first call per app run does anything. Resolves when
   * the last one has been tried.
   */
  autostart(): Promise<void>
  /** what startup put right, see StartupNote. Only the first call per app run returns anything */
  startupNotes(): Promise<StartupNote[]>
  power(name: string, action: PowerAction): Promise<void>
  states(): Promise<VmRuntimeState[]>
  /** VMs with a profile operation or disk work running, and for a launch or delete which profile */
  vmWork(): Promise<VmWorkState>
  /** VMs that can't be powered on because their disk isn't back in place, with the reason */
  diskHolds(): Promise<Record<string, string>>
  /** anyway = skip the free space check, after the user saw it fail (see splitNoRoom) */
  saveState(name: string, anyway?: boolean): Promise<SaveStateResult>
  hasSaveState(name: string): Promise<boolean>
  /**
   * Set while the VM is off after a Save state that hibernated the guest (WHPX): its session is on
   * its own disk and the next Power on resumes it. null once it runs again, or when it never did
   */
  hibernated(name: string): Promise<HibernatedInfo | null>
  discardSaveState(name: string): Promise<void>
  /** named save points, newest first */
  profiles(name: string): Promise<Profile[]>
  /**
   * saves the running session. Errors starting with needs-guest-setup mean the guest agent is
   * missing. anyway = skip the free space check of a running VM, as for saveState
   */
  takeProfile(name: string, label: string, note: string, anyway?: boolean): Promise<Profile>
  /** rolls back to the profile and boots it. force = turn the VM off first if it's running */
  launchProfile(name: string, tag: string, force: boolean): Promise<void>
  deleteProfile(name: string, tag: string): Promise<void>
  editProfile(name: string, tag: string, label: string, note: string): Promise<void>
  /** the VM's current screen as a PNG data: URL, null when it's off or QEMU isn't answering yet */
  preview(name: string): Promise<string | null>
  /** false when something on this PC already has 127.0.0.1:port bound for that protocol */
  portState(port: number, proto: 'tcp' | 'udp'): Promise<PortState>
  /** the screenshot as a data: URL */
  profileShot(name: string, tag: string): Promise<string | null>
  /** the command to type into a Linux guest once so Save state (hibernate) works there */
  guestSetupCommand(): Promise<string>
  /** the full path of a file dropped on the window */
  pathForFile(file: File): string
  /** reference: keep it where it is. copy: copy it into the ISOs folder. Returns the path to use */
  importIso(path: string, mode: 'copy' | 'reference'): Promise<string>
  /** copies a powered-off VM under a new name and returns the new VM's config. linked = share the disk as a base */
  clone(name: string, newName: string, linked: boolean): Promise<VmConfig>
  /** what the clone dialog shows before a clone, see CloneInfo */
  cloneInfo(name: string): Promise<CloneInfo>
  diskInfo(name: string): Promise<DiskInfo>
  /** grows the disk to sizeGB (never shrinks) and saves that size in the config. VM must be off */
  resizeDisk(name: string, sizeGB: number): Promise<void>
  /** rewrites the disk to give back space the guest freed. Returns the file size before and after */
  compactDisk(name: string): Promise<{ before: number; after: number }>
  /** Windows file picker for an .iso (starts in the ISOs folder) or QEMU's .exe. null when cancelled */
  pickFile(current: string, kind: 'iso' | 'qemu'): Promise<string | null>
  /** folder picker, null when cancelled */
  pickFolder(current: string): Promise<string | null>
  settings(): Promise<AppSettings>
  /** a bad QEMU path is refused. restartNeeded: the data folder changed, it's used after relaunch() */
  saveSettings(s: AppSettings): Promise<{ restartNeeded: boolean }>
  /** the QEMU version at that path, null if it isn't a QEMU that runs */
  checkQemu(path: string): Promise<string | null>
  /** restarts the app. Refused while VMs are running */
  relaunch(): Promise<void>
  openDataFolder(): Promise<void>
  /** opens Explorer with the file selected. Only files in the data folder or next to a VM's disk */
  showInFolder(path: string): Promise<void>
  /** brings the window back from the tray, for a tray action that needs an answer */
  showWindow(): Promise<void>
  /** empty when the log opened, otherwise the reason it didn't */
  openLog(name: string): Promise<string>
  readLog(name: string): Promise<string>
  onState(cb: (s: VmRuntimeState) => void): () => void
  onCrash(cb: (c: { name: string; message: string }) => void): () => void
  /** a Save state that hibernates the guest (saveState returned 'hibernate') is over, see HibernateEnd */
  onHibernateEnd(cb: (end: HibernateEnd) => void): () => void
  /** a VM marked for auto-start didn't start, or started with a warning. Sent right when it's tried */
  onAutostartIssue(cb: (issue: AutostartIssue) => void): () => void
  /** a VM started (work) or finished (null) a profile operation or disk work */
  onVmWork(cb: (w: { name: string; work: VmWork | null; tag?: string }) => void): () => void
  /** the VMs held by diskHolds() changed, with the new list */
  onDiskHolds(cb: (holds: Record<string, string>) => void): () => void
  /** every 2 s while VMs run: CPU and memory of each running VM, by name */
  onUsage(cb: (u: Record<string, VmUsage>) => void): () => void
  /** something in host() changed, for now the list of ISOs */
  onHostChanged(cb: () => void): () => void
  /** Save state was picked in the tray menu for this VM */
  onTraySaveState(cb: (name: string) => void): () => void
}
