import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultConfig } from '@shared/config'
import { dataPaths } from '../src/main/paths'
import { Profiles } from '../src/main/profiles'
import type { ExitKind, VmRunner } from '../src/main/vmRunner'

// the guest "agrees" to hibernate, how QEMU then goes away is up to each test
vi.mock('../src/main/agent', () => ({ agentHibernate: vi.fn(async () => undefined) }))

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

function setup(how: ExitKind | 'timeout') {
  root = mkdtempSync(join(tmpdir(), 'vmm-prof-save-'))
  const paths = dataPaths(root)
  const cfg = defaultConfig('save vm', paths.disks)
  writeFileSync(cfg.diskPath, '')
  const snapshotCreate = vi.fn(async () => undefined)
  const runner = {
    state: () => ({ name: cfg.name, status: 'running' }),
    screendump: async (_n: string, file: string) => writeFileSync(file, 'png'),
    agentPortOf: () => 1,
    markExpectedExit: vi.fn(),
    waitForPowerOff: vi.fn(async () => how),
    img: () => ({ snapshotCreate }),
    start: vi.fn(async () => undefined),
    startAfterWork: vi.fn(async () => 'started')
  }
  const onWork = vi.fn()
  return { cfg, paths, runner, snapshotCreate, onWork, profiles: new Profiles(paths, runner as unknown as VmRunner, onWork) }
}

describe('saving a session profile', () => {
  it('snapshots and restarts once the guest has powered itself off', async () => {
    const { cfg, profiles, runner, snapshotCreate } = setup('guest')
    const p = await profiles.take(cfg, 'work', '')
    expect(p).toMatchObject({ label: 'work', kind: 'session', hasShot: true })
    expect(snapshotCreate).toHaveBeenCalledWith(cfg.diskPath, p.tag)
    expect(runner.startAfterWork).toHaveBeenCalledWith(cfg)
  })

  it('makes no profile when the VM is forced off mid-save', async () => {
    const { cfg, paths, profiles, runner, snapshotCreate } = setup('host')
    await expect(profiles.take(cfg, 'work', '')).rejects.toThrow(/turned off before the guest finished saving/)
    expect(snapshotCreate).not.toHaveBeenCalled()
    // left off: booting it would just start fresh, the user decides
    expect(runner.start).not.toHaveBeenCalled()
    expect(runner.startAfterWork).not.toHaveBeenCalled()
    expect(existsSync(join(paths.profiles, cfg.name, 'profiles.json'))).toBe(false)
    expect(profiles.isBusy(cfg.name)).toBe(false)
  })

  it('gives up and keeps the VM running when the guest never powers off', async () => {
    const { cfg, profiles, runner, snapshotCreate } = setup('timeout')
    await expect(profiles.take(cfg, 'work', '')).rejects.toThrow(/did not finish saving/)
    expect(snapshotCreate).not.toHaveBeenCalled()
    expect(runner.markExpectedExit).toHaveBeenLastCalledWith(cfg.name, false)
  })

  it('reports the save as running until it ends, also when it fails', async () => {
    const { cfg, profiles, onWork } = setup('host')
    const take = profiles.take(cfg, 'work', '')
    expect(profiles.work()).toEqual({ [cfg.name]: 'saving' })
    await take.catch(() => undefined)
    // a save has no profile yet, so no tag goes with it
    expect(onWork.mock.calls).toEqual([
      [cfg.name, 'saving', undefined],
      [cfg.name, null]
    ])
    expect(profiles.work()).toEqual({})
    expect(profiles.workTags()).toEqual({})
  })
})

describe('profile work with a tag', () => {
  it('says which profile a delete works on until it ends', async () => {
    root = mkdtempSync(join(tmpdir(), 'vmm-prof-save-'))
    const paths = dataPaths(root)
    const cfg = defaultConfig('tag vm', paths.disks)
    let release = () => undefined as void
    const gate = new Promise<void>((r) => (release = r))
    const runner = {
      isRunning: () => false,
      img: () => ({ snapshotDelete: async () => gate })
    }
    const onWork = vi.fn()
    const profiles = new Profiles(paths, runner as unknown as VmRunner, onWork)
    const remove = profiles.remove(cfg, 'p1')
    expect(profiles.workTags()).toEqual({ [cfg.name]: 'p1' })
    expect(onWork).toHaveBeenLastCalledWith(cfg.name, 'removing', 'p1')
    release()
    await remove
    expect(profiles.workTags()).toEqual({})
    expect(onWork).toHaveBeenLastCalledWith(cfg.name, null)
  })
})
