import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultConfig, type VmConfig } from '@shared/config'
import { registerIpc } from '../src/main/ipc'
import { normalizeSettings } from '../src/main/settings'
import { dataPaths, type DataPaths } from '../src/main/paths'
import { Profiles } from '../src/main/profiles'
import { saveConfig } from '../src/main/store'
import { VmRunner } from '../src/main/vmRunner'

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

const GB = 1024 ** 3
let root: string
let paths: DataPaths
let dispose: () => void

/** what ipcRenderer.invoke(channel, ...args) would get, errors as rejections */
async function invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
  const fn = electron.handlers.get(channel)
  if (!fn) throw new Error(`no handler for ${channel}`)
  return (await fn({}, ...args)) as T
}

/** a fake qemu-img: info answers for any disk, convert waits for `copyDone` when it's set */
let copyDone: Promise<void> | null = null
const img = {
  info: async () => ({ snapshots: [], virtualBytes: 64 * GB, actualBytes: 1024, backingFile: null }),
  convert: async (_src: string, dst: string) => {
    if (copyDone) await copyDone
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
  copyDone = null
  vi.spyOn(VmRunner.prototype, 'img').mockReturnValue(img as unknown as ReturnType<VmRunner['img']>)
  const backend = registerIpc({
    paths,
    getWindow: () => null,
    settingsDir: join(root, 'settings'),
    getSettings: () => normalizeSettings({}),
    setSettings: () => undefined,
    relaunch: () => undefined
  })
  dispose = backend.dispose
})

afterEach(() => {
  dispose()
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
    let finish: () => void = () => undefined
    copyDone = new Promise((r) => (finish = r))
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
    let finish: () => void = () => undefined
    copyDone = new Promise((r) => (finish = r))
    const first = invoke('clone', 'Kali', 'Kali copy', false)
    copyDone = null
    await expect(invoke('clone', 'Parrot', 'Parrot copy', false)).resolves.toMatchObject({ name: 'Parrot copy' })
    finish()
    await first
  })
})
