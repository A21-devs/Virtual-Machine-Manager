import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultConfig, type VmConfig } from '@shared/config'
import { resumeHardware, type HibernateEnd } from '@shared/ipc'
import type { BrowserWindow } from 'electron'
import { registerIpc, type Backend } from '../src/main/ipc'
import { normalizeSettings } from '../src/main/settings'
import { dataPaths, type DataPaths } from '../src/main/paths'
import { Profiles } from '../src/main/profiles'
import { saveConfig } from '../src/main/store'
import { QUICKSAVE, VmRunner } from '../src/main/vmRunner'

/**
 * A harness for the handlers in src/main/ipc.ts (#270). Electron's ipcMain is replaced by a map
 * of channel -> handler, so a test calls a handler the way the renderer's invoke would. The data
 * folder is a temp dir, and qemu-img is a fake on the runner, so nothing boots or runs QEMU.
 */
const electron = vi.hoisted(() => ({ handlers: new Map<string, (e: unknown, ...args: unknown[]) => unknown>() }))
vi.mock('electron', () => ({
  app: { getVersion: () => '0.0.0-test' },
  dialog: {},
  shell: {},
  nativeImage: { createFromBuffer: () => ({ isEmpty: () => true }) },
  ipcMain: { handle: (channel: string, fn: (e: unknown, ...args: unknown[]) => unknown) => electron.handlers.set(channel, fn) }
}))

/**
 * Save state on WHPX asks the guest agent to hibernate, then watchHibernate reports how it ended.
 * Both are replaced: the agent always accepts, and the report callback is kept so a test can
 * end the hibernate by hand (#287).
 */
const hibernate = vi.hoisted(() => ({ reports: [] as ((end: HibernateEnd) => void)[] }))
const agent = vi.hoisted(() => ({ hibernate: async (_port: number): Promise<void> => undefined }))
vi.mock('../src/main/agent', () => ({ agentHibernate: (port: number) => agent.hibernate(port) }))
vi.mock('../src/main/saveWatch', () => ({
  watchHibernate: (_runner: unknown, _name: string, report: (end: HibernateEnd) => void) => {
    hibernate.reports.push(report)
    // never settles: the handler's own .finally(release) doesn't run here, the report callback
    // releases the save's space reservation, which is the path these tests are about
    return new Promise<void>(() => undefined)
  }
}))

const GB = 1024 ** 3
let root: string
let paths: DataPaths
let dispose: () => void
let backend: Backend
/** what the handlers sent to the window, as [channel, payload] */
let sent: [string, unknown][]

/** what ipcRenderer.invoke(channel, ...args) would get, errors as rejections */
async function invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
  const fn = electron.handlers.get(channel)
  if (!fn) throw new Error(`no handler for ${channel}`)
  return (await fn({}, ...args)) as T
}

/** copies that stay open until released, by the new VM's name, see holdCopy */
const heldCopies = new Map<string, Promise<void>>()

/** keeps the full clone into `newName` copying until the returned function is called */
function holdCopy(newName: string): () => void {
  let release: () => void = () => undefined
  heldCopies.set(newName, new Promise((r) => (release = r)))
  return () => release()
}

/** a fake qemu-img: info answers for any disk, convert writes the copy unless it's held */
const img = {
  info: async () => ({ snapshots: [], virtualBytes: 64 * GB, actualBytes: 1024, backingFile: null }),
  convert: async (_src: string, dst: string) => {
    // the clone writes <name>.qcow2.vmm-clone first
    await heldCopies.get(basename(dst).replace(/\.qcow2.*$/i, ''))
    writeFileSync(dst, 'copy')
  }
}

/** a VM saved in the temp data folder, with a disk file so it can be cloned */
function addVm(name: string): VmConfig {
  const cfg = saveConfig(paths, defaultConfig(name, paths.disks))
  writeFileSync(cfg.diskPath, 'disk')
  return cfg
}

/** the same marker files the handlers use, read from outside */
const markers = () => new Profiles(paths, new VmRunner(paths, () => null), () => undefined)

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vmm-ipc-'))
  paths = dataPaths(join(root, 'data'))
  electron.handlers.clear()
  heldCopies.clear()
  hibernate.reports.length = 0
  agent.hibernate = async () => undefined
  sent = []
  vi.spyOn(VmRunner.prototype, 'img').mockReturnValue(img as unknown as ReturnType<VmRunner['img']>)
  backend = registerIpc({
    paths,
    getWindow: () => ({ webContents: { send: (channel: string, payload?: unknown) => sent.push([channel, payload]) } }) as unknown as BrowserWindow,
    settingsDir: join(root, 'settings'),
    getSettings: () => normalizeSettings({}),
    setSettings: () => undefined,
    relaunch: () => undefined
  })
  dispose = backend.dispose
})

afterEach(() => {
  dispose()
  // the node tests have no setup file that does this
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

describe('clone handler', () => {
  it("gives a clone of a hibernated VM the source's marker (#269)", async () => {
    const src = addVm('Kali')
    markers().markHibernated(src)
    const before = markers().hibernatedInfo('Kali')
    const copy = await invoke<VmConfig>('clone', 'Kali', 'Kali copy', false)
    expect(copy.name).toBe('Kali copy')
    expect(markers().hibernatedInfo('Kali copy')).toEqual(before)
  })

  it("doesn't mark anything when the clone fails", async () => {
    const src = addVm('Kali')
    addVm('Taken')
    markers().markHibernated(src)
    await expect(invoke('clone', 'Kali', 'Taken', false)).rejects.toThrow(/already exists/)
    expect(markers().hibernatedInfo('Taken')).toBeNull()
  })

  it("doesn't mark a clone of a VM that isn't hibernated", async () => {
    addVm('Parrot')
    await invoke('clone', 'Parrot', 'Parrot copy', false)
    expect(markers().hibernatedInfo('Parrot copy')).toBeNull()
  })
})

describe('disk info handlers', () => {
  it('cloneInfo answers for the VM by name, and refuses one that is not there', async () => {
    addVm('Kali')
    await expect(invoke('cloneInfo', 'Kali')).resolves.toMatchObject({ linkedRefusal: null, fullBytes: 1024, fullRefusal: null })
    await expect(invoke('cloneInfo', 'Nope')).rejects.toThrow(/No VM called "Nope"/)
  })

  it("diskInfo says there's no disk before the first boot, without asking qemu-img", async () => {
    const cfg = addVm('Fresh')
    rmSync(cfg.diskPath)
    const info = vi.spyOn(img, 'info')
    await expect(invoke('diskInfo', 'Fresh')).resolves.toEqual({ exists: false, virtualBytes: 0, actualBytes: 0, backingFile: null, snapshotCount: 0 })
    expect(info).not.toHaveBeenCalled()
  })
})

describe('remove handler', () => {
  it('clears the marker and keeps the profiles folder', async () => {
    const src = addVm('Kali')
    markers().markHibernated(src)
    const shots = join(paths.profiles, 'Kali')
    writeFileSync(join(shots, 'p1.png'), 'png')
    await invoke('remove', 'Kali')
    expect(await invoke('list')).toEqual([])
    expect(markers().hibernatedInfo('Kali')).toBeNull()
    expect(existsSync(join(shots, 'p1.png'))).toBe(true)
    // the disk is kept on purpose
    expect(existsSync(src.diskPath)).toBe(true)
  })

  it('refuses a name that is not a VM', async () => {
    await expect(invoke('remove', '..\\vms')).rejects.toThrow(/No VM called/)
  })
})

describe('save handler', () => {
  it('moves the marker and its hardware with a rename', async () => {
    const src = addVm('Kali')
    markers().markHibernated(src)
    const before = markers().hibernatedInfo('Kali')
    await invoke('save', { ...src, name: 'Kali 2026' }, 'Kali')
    expect(markers().hibernatedInfo('Kali')).toBeNull()
    expect(markers().hibernatedInfo('Kali 2026')).toEqual(before)
  })

  it('refuses a rename of a VM that is not there', async () => {
    await expect(invoke('save', defaultConfig('New', paths.disks), 'Gone')).rejects.toThrow(/No VM called "Gone"/)
  })
})

describe('disk work', () => {
  it('refuses a second job on the same VM until the first is done', async () => {
    addVm('Kali')
    const finish = holdCopy('Kali copy')
    // withDiskWork marks the VM before its first await, so it's cloning from here on
    const first = invoke('clone', 'Kali', 'Kali copy', false)
    await expect(invoke('compactDisk', 'Kali')).rejects.toThrow('Kali is being cloned. Wait for it to finish.')
    await expect(invoke('clone', 'Kali', 'Kali copy 2', false)).rejects.toThrow('Kali is being cloned. Wait for it to finish.')
    await expect(invoke('remove', 'Kali')).rejects.toThrow('Kali is being cloned. Wait for it to finish.')
    finish()
    await first
    // and lets the next one through once it's done
    await expect(invoke('clone', 'Kali', 'Kali copy 2', false)).resolves.toMatchObject({ name: 'Kali copy 2' })
  })

  it("doesn't hold up another VM", async () => {
    addVm('Kali')
    addVm('Parrot')
    const finish = holdCopy('Kali copy')
    let kaliDone = false
    const first = invoke('clone', 'Kali', 'Kali copy', false).then(() => (kaliDone = true))
    await expect(invoke('clone', 'Parrot', 'Parrot copy', false)).resolves.toMatchObject({ name: 'Parrot copy' })
    // Kali's copy really was still open while Parrot's went through
    expect(kaliDone).toBe(false)
    finish()
    await first
  })
})

/** makes the runner say `name` is running on WHPX, without starting anything */
function running(name: string): void {
  vi.spyOn(VmRunner.prototype, 'accelOf').mockImplementation((n) => (n === name ? 'whpx' : null))
  vi.spyOn(VmRunner.prototype, 'agentPortOf').mockReturnValue(5555)
}

describe('saveState handler, hibernate end (#287)', () => {
  it('marks the VM hibernated with its hardware and sends the end on a guest power off', async () => {
    const cfg = addVm('Kali')
    running('Kali')
    const expected = vi.spyOn(VmRunner.prototype, 'markExpectedExit')
    await expect(invoke('saveState', 'Kali', true)).resolves.toEqual({ method: 'hibernate' })
    expect(expected).toHaveBeenCalledWith('Kali')
    expect(hibernate.reports).toHaveLength(1)
    expect(markers().hibernatedInfo('Kali')).toBeNull()
    // the renderer asks `hibernated` as soon as it hears the end, so the marker has to be there first
    let markedWhenSent: boolean | null = null
    const record = sent.push.bind(sent)
    sent.push = (...items) => {
      if (items[0][0] === 'vm:hibernate-end' && markedWhenSent === null) markedWhenSent = markers().hibernatedInfo('Kali') !== null
      return record(...items)
    }
    hibernate.reports[0]({ name: 'Kali', how: 'guest' })
    expect(markedWhenSent).toBe(true)
    const info = markers().hibernatedInfo('Kali')
    expect(info).not.toBeNull()
    expect(info?.hardware).toEqual(resumeHardware(cfg))
    expect(sent).toContainEqual(['vm:hibernate-end', { name: 'Kali', how: 'guest' }])
  })

  it('marks it on a late power off too, and not when it was turned off from outside', async () => {
    addVm('Kali')
    addVm('Parrot')
    running('Kali')
    await invoke('saveState', 'Kali', true)
    hibernate.reports[0]({ name: 'Kali', how: 'host' })
    expect(markers().hibernatedInfo('Kali')).toBeNull()
    expect(sent).toContainEqual(['vm:hibernate-end', { name: 'Kali', how: 'host' }])
    running('Parrot')
    await invoke('saveState', 'Parrot', true)
    hibernate.reports[1]({ name: 'Parrot', how: 'late' })
    expect(markers().hibernatedInfo('Parrot')).not.toBeNull()
  })

  it('still sends the end, and only logs, when the config is gone before the guest is done', async () => {
    const cfg = addVm('Kali')
    running('Kali')
    await invoke('saveState', 'Kali', true)
    rmSync(join(paths.vms, `${cfg.name}.json`))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    expect(() => hibernate.reports[0]({ name: 'Kali', how: 'guest' })).not.toThrow()
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^Kali hibernated, but it couldn't be marked as hibernated/))
    expect(sent).toContainEqual(['vm:hibernate-end', { name: 'Kali', how: 'guest' }])
  })

  it('makes a crash news again after a timeout, and leaves the VM unmarked', async () => {
    addVm('Kali')
    running('Kali')
    const expected = vi.spyOn(VmRunner.prototype, 'markExpectedExit')
    await invoke('saveState', 'Kali', true)
    hibernate.reports[0]({ name: 'Kali', how: 'timeout' })
    expect(expected).toHaveBeenLastCalledWith('Kali', false)
    expect(markers().hibernatedInfo('Kali')).toBeNull()
    expect(sent).toContainEqual(['vm:hibernate-end', { name: 'Kali', how: 'timeout' }])
  })
})

describe('start handler with a save state (#287)', () => {
  it('loads QUICKSAVE and drops it once, right after', async () => {
    addVm('Kali')
    vi.spyOn(VmRunner.prototype, 'hasSaveState').mockResolvedValue(true)
    const start = vi.spyOn(VmRunner.prototype, 'start').mockResolvedValue()
    const drop = vi.spyOn(VmRunner.prototype, 'deleteSnapshotLive').mockResolvedValue()
    await expect(invoke('start', 'Kali', { resume: true })).resolves.toEqual({ resumed: true })
    expect(start).toHaveBeenCalledTimes(1)
    expect(start.mock.calls[0][1]).toEqual({ loadState: QUICKSAVE })
    expect(drop).toHaveBeenCalledTimes(1)
    expect(drop).toHaveBeenCalledWith('Kali', QUICKSAVE)
    expect(drop.mock.invocationCallOrder[0]).toBeGreaterThan(start.mock.invocationCallOrder[0])
  })

  it("says so when the used save state can't be dropped, the VM still counts as resumed", async () => {
    addVm('Kali')
    vi.spyOn(VmRunner.prototype, 'hasSaveState').mockResolvedValue(true)
    vi.spyOn(VmRunner.prototype, 'start').mockResolvedValue()
    vi.spyOn(VmRunner.prototype, 'deleteSnapshotLive').mockRejectedValue(new Error('Snapshot is in use'))
    const result = await invoke<{ resumed: boolean; warning?: string }>('start', 'Kali', { resume: true })
    expect(result.resumed).toBe(true)
    expect(result.warning).toMatch(/could not be removed after loading it \(Snapshot is in use\)/)
  })

  it('boots normally without resume, or when there is no save state', async () => {
    addVm('Kali')
    const has = vi.spyOn(VmRunner.prototype, 'hasSaveState').mockResolvedValue(false)
    const start = vi.spyOn(VmRunner.prototype, 'start').mockResolvedValue()
    const drop = vi.spyOn(VmRunner.prototype, 'deleteSnapshotLive').mockResolvedValue()
    await expect(invoke('start', 'Kali', { resume: true })).resolves.toEqual({ resumed: false })
    has.mockResolvedValue(true)
    await expect(invoke('start', 'Kali')).resolves.toEqual({ resumed: false })
    expect(start.mock.calls.map((c) => c[1])).toEqual([undefined, undefined])
    expect(drop).not.toHaveBeenCalled()
  })
})

describe('saveState while the guest is hibernating (#93)', () => {
  it('refuses a second save until the hibernate ends, and says so to the tray', async () => {
    addVm('Kali')
    running('Kali')
    const changed = vi.fn()
    backend.onWork(changed)
    expect(backend.isHibernating('Kali')).toBe(false)
    await invoke('saveState', 'Kali', true)
    expect(backend.isHibernating('Kali')).toBe(true)
    expect(changed).toHaveBeenCalledTimes(1)
    await expect(invoke('saveState', 'Kali', true)).rejects.toThrow("Kali is already saving. It turns off by itself when it's done.")
    expect(hibernate.reports).toHaveLength(1)
    // timed out: still running, so it can be tried again
    hibernate.reports[0]({ name: 'Kali', how: 'timeout' })
    expect(backend.isHibernating('Kali')).toBe(false)
    expect(changed).toHaveBeenCalledTimes(2)
    await expect(invoke('saveState', 'Kali', true)).resolves.toEqual({ method: 'hibernate' })
  })

  it('clears it when the guest is off, either way', async () => {
    addVm('Kali')
    running('Kali')
    await invoke('saveState', 'Kali', true)
    hibernate.reports[0]({ name: 'Kali', how: 'host' })
    expect(backend.isHibernating('Kali')).toBe(false)
    await invoke('saveState', 'Kali', true)
    hibernate.reports[1]({ name: 'Kali', how: 'guest' })
    expect(backend.isHibernating('Kali')).toBe(false)
  })
  it('refuses a second save while the guest agent is still answering the first', async () => {
    addVm('Kali')
    running('Kali')
    let answer: () => void = () => undefined
    agent.hibernate = () => new Promise<void>((r) => (answer = r))
    const first = invoke('saveState', 'Kali', true)
    // the guest hasn't accepted yet, but the tray already greys out Save state
    await vi.waitFor(() => expect(backend.isHibernating('Kali')).toBe(true))
    await expect(invoke('saveState', 'Kali', true)).rejects.toThrow(/Kali is already saving/)
    answer()
    await expect(first).resolves.toEqual({ method: 'hibernate' })
    expect(hibernate.reports).toHaveLength(1)
  })

  it('clears it when the guest agent refuses, so the setup can be done and saved again', async () => {
    addVm('Kali')
    running('Kali')
    agent.hibernate = async () => {
      throw new Error('connect ECONNREFUSED')
    }
    await expect(invoke('saveState', 'Kali', true)).resolves.toMatchObject({ method: 'needs-setup' })
    expect(backend.isHibernating('Kali')).toBe(false)
  })

  it('marks a TCG savevm while it runs and clears it after, also when it fails', async () => {
    addVm('Kali')
    vi.spyOn(VmRunner.prototype, 'accelOf').mockReturnValue('tcg')
    let seen: boolean | null = null
    const save = vi.spyOn(VmRunner.prototype, 'saveAndQuit').mockImplementation(async () => {
      seen = backend.isHibernating('Kali')
    })
    await expect(invoke('saveState', 'Kali', true)).resolves.toEqual({ method: 'savevm' })
    expect(seen).toBe(true)
    expect(backend.isHibernating('Kali')).toBe(false)
    save.mockRejectedValue(new Error('savevm failed'))
    await expect(invoke('saveState', 'Kali', true)).rejects.toThrow('savevm failed')
    expect(backend.isHibernating('Kali')).toBe(false)
  })
})
