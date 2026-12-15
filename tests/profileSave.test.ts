import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultConfig } from '@shared/config'
import { splitNoRoom } from '@shared/ipc'
import { dataPaths } from '../src/main/paths'
import { Profiles } from '../src/main/profiles'
import { COPY_HEADROOM, driveOf, pendingOn } from '../src/main/space'
import { agentHibernate } from '../src/main/agent'
import type { ExitKind, VmRunner } from '../src/main/vmRunner'

// the guest "agrees" to hibernate, how QEMU then goes away is up to each test
vi.mock('../src/main/agent', () => ({ agentHibernate: vi.fn(async () => undefined) }))

let root = ''
// set in the config, so the free space tests don't depend on defaultConfig's RAM
const RAM_MB = 4096
afterEach(() => rmSync(root, { recursive: true, force: true }))

function setup(how: ExitKind | 'timeout', free: number | null = null) {
  root = mkdtempSync(join(tmpdir(), 'vmm-prof-save-'))
  const paths = dataPaths(root)
  const cfg = { ...defaultConfig('save vm', paths.disks), ramMB: RAM_MB }
  writeFileSync(cfg.diskPath, '')
  const snapshotCreate = vi.fn(async () => undefined)
  const runner = {
    state: () => ({ name: cfg.name, status: 'running' }),
    diskHolds: () => ({}),
    screendump: async (_n: string, file: string) => writeFileSync(file, 'png'),
    agentPortOf: () => 1,
    markExpectedExit: vi.fn(),
    waitForPowerOff: vi.fn(async () => how),
    img: () => ({ snapshotCreate }),
    start: vi.fn(async () => undefined),
    startAfterWork: vi.fn(async () => 'started')
  }
  const onWork = vi.fn()
  return { cfg, paths, runner, snapshotCreate, onWork, profiles: new Profiles(paths, runner as unknown as VmRunner, onWork, () => free) }
}

describe('saving a session profile', () => {
  it('snapshots and restarts once the guest has powered itself off', async () => {
    const { cfg, profiles, runner, snapshotCreate } = setup('guest')
    const p = await profiles.take(cfg, 'work', '')
    expect(p).toMatchObject({ label: 'work', kind: 'session', hasShot: true })
    expect(snapshotCreate).toHaveBeenCalledWith(cfg.diskPath, p.tag)
    expect(runner.startAfterWork).toHaveBeenCalledWith(cfg)
  })

  it('marks the VM hibernated until the boot after the snapshot clears it', async () => {
    const { cfg, profiles, runner } = setup('guest')
    // the boot is what clears it (ipc does that on 'starting'), here it never comes
    runner.startAfterWork.mockImplementation(async () => 'put off')
    await profiles.take(cfg, 'work', '')
    expect(profiles.isHibernated(cfg.name)).toBe(true)
  })

  it('marks it even when the snapshot fails, the guest has hibernated by then', async () => {
    const { cfg, profiles, snapshotCreate } = setup('guest')
    snapshotCreate.mockRejectedValueOnce(new Error('qemu-img: Failed to get "write" lock'))
    await expect(profiles.take(cfg, 'work', '')).rejects.toThrow(/write" lock/)
    expect(profiles.isHibernated(cfg.name)).toBe(true)
  })

  it("doesn't mark it when the guest was turned off from outside mid-save", async () => {
    const { cfg, profiles } = setup('host')
    await expect(profiles.take(cfg, 'work', '')).rejects.toThrow(/turned off before the guest finished/)
    expect(profiles.isHibernated(cfg.name)).toBe(false)
  })

  it('refuses before asking the guest to hibernate when the drive is too full', async () => {
    const { cfg, profiles, runner, snapshotCreate } = setup('guest', 1024 ** 3)
    vi.mocked(agentHibernate).mockClear()
    // 4 GB of RAM wants about 2.5 GB free
    const err = await profiles.take(cfg, 'work', '').catch((e: Error) => e)
    // marked, so the Profiles tab can offer Save anyway
    expect(splitNoRoom((err as Error).message)).toMatch(/^Saving the running session needs about 2\.5 GB free on .+, there's 1\.0 GB\. The saved state can take up to the VM's memory \(4\.0 GB\)/)
    expect(agentHibernate).not.toHaveBeenCalled()
    expect(snapshotCreate).not.toHaveBeenCalled()
    expect(runner.markExpectedExit).not.toHaveBeenCalled()
    expect(profiles.isBusy(cfg.name)).toBe(false)
  })

  it('saves anyway on a full drive when asked to', async () => {
    const { cfg, profiles, snapshotCreate } = setup('guest', 1024 ** 3)
    const p = await profiles.take(cfg, 'work', '', true)
    expect(p.kind).toBe('session')
    expect(snapshotCreate).toHaveBeenCalledWith(cfg.diskPath, p.tag)
  })

  it('counts the save as pending on its drive until the guest is off', async () => {
    const { cfg, profiles, runner } = setup('guest')
    let duringSave = -1
    let afterOff = -1
    runner.waitForPowerOff.mockImplementation(async () => {
      duringSave = pendingOn(driveOf(cfg.diskPath))
      return 'guest'
    })
    runner.startAfterWork.mockImplementation(async () => {
      afterOff = pendingOn(driveOf(cfg.diskPath))
      return 'started'
    })
    await profiles.take(cfg, 'work', '')
    expect(duringSave).toBe((RAM_MB * 1024 ** 2) / 2)
    expect(afterOff).toBe(0)
  })

  it('drops the save from the pending list when it fails, and for Save anyway too', async () => {
    const { cfg, profiles, runner } = setup('timeout', 1024 ** 3)
    let duringSave = -1
    runner.waitForPowerOff.mockImplementation(async () => {
      duringSave = pendingOn(driveOf(cfg.diskPath))
      return 'timeout'
    })
    await expect(profiles.take(cfg, 'work', '', true)).rejects.toThrow(/did not finish saving/)
    expect(duringSave).toBe((RAM_MB * 1024 ** 2) / 2)
    expect(pendingOn(driveOf(cfg.diskPath))).toBe(0)
  })

  it('saves when half the RAM and the headroom fit', async () => {
    const { cfg, profiles } = setup('guest', (RAM_MB * 1024 ** 2) / 2 + COPY_HEADROOM)
    expect((await profiles.take(cfg, 'work', '')).kind).toBe('session')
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
      diskHolds: () => ({}),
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
