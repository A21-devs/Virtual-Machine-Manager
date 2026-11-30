// Profiles against real QEMU, all inside a temp folder. Run with: npm run test:qemu
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { defaultConfig, type VmConfig } from '@shared/config'
import type { VmRuntimeState } from '@shared/ipc'
import { dataPaths, findQemu } from '../../src/main/paths'
import { Profiles } from '../../src/main/profiles'
import { QUICKSAVE, VmRunner } from '../../src/main/vmRunner'

const root = mkdtempSync(join(tmpdir(), 'vmm-prof-'))
const paths = dataPaths(root)
const qemu = findQemu(paths) ?? findQemu(dataPaths())

const waitFor = (runner: VmRunner, name: string, status: VmRuntimeState['status'], ms = 20000) =>
  new Promise<void>((resolve, reject) => {
    if (runner.state(name).status === status) return resolve()
    const t = setTimeout(() => reject(new Error(`timed out waiting for ${status}`)), ms)
    const on = (s: VmRuntimeState) => {
      if (s.name === name && s.status === status) {
        clearTimeout(t)
        runner.off('state', on)
        resolve()
      }
    }
    runner.on('state', on)
  })

const vm = (name: string): VmConfig => ({
  ...defaultConfig(name, paths.disks),
  cpus: 1,
  ramMB: 256,
  diskSizeGB: 1,
  display: 'none',
  usbTablet: false,
  network: 'none'
})

describe.skipIf(!qemu)('profiles with real QEMU', () => {
  const runner = new VmRunner(paths, () => qemu)
  const profiles = new Profiles(paths, runner)

  afterAll(async () => {
    runner.killAll()
    await new Promise((r) => setTimeout(r, 2500))
    rmSync(root, { recursive: true, force: true })
  })

  it('asks for guest setup when the agent is missing and leaves the VM running', async () => {
    const cfg = vm('agentless vm')
    await expect(profiles.take(cfg, 'x', '')).rejects.toThrow(/no disk yet/)
    await runner.start(cfg)
    await waitFor(runner, cfg.name, 'running')
    await runner.pause(cfg.name)
    await waitFor(runner, cfg.name, 'paused')
    await expect(profiles.take(cfg, 'live', '')).rejects.toThrow(/Resume the VM first/)
    await runner.resume(cfg.name)
    await waitFor(runner, cfg.name, 'running')
    // no OS inside, so no guest agent answers
    await expect(profiles.take(cfg, 'live', '')).rejects.toThrow(/needs-guest-setup/)
    expect(runner.isRunning(cfg.name)).toBe(true)
    expect(await profiles.list(cfg)).toEqual([])
    runner.kill(cfg.name)
    await waitFor(runner, cfg.name, 'off')
  })

  it('lists, launches, edits and removes profiles', async () => {
    const cfg = vm('profile vm')
    await runner.start(cfg) // creates the disk
    await waitFor(runner, cfg.name, 'running')
    runner.kill(cfg.name)
    await waitFor(runner, cfg.name, 'off')
    // stand-ins for saved sessions, plus a save state that must stay out of the list
    await runner.img().snapshotCreate(cfg.diskPath, 'first')
    await runner.img().snapshotCreate(cfg.diskPath, 'second')
    await runner.img().snapshotCreate(cfg.diskPath, QUICKSAVE)
    expect((await profiles.list(cfg)).map((p) => p.tag).sort()).toEqual(['first', 'second'])
    expect((await profiles.list(cfg)).every((p) => p.kind === 'disk' && !p.hasShot)).toBe(true)

    // saving while off is a disk-only snapshot and leaves the VM off
    const cold = await profiles.take(cfg, 'while off', '')
    expect(cold.kind).toBe('disk')
    expect(runner.state(cfg.name).status).toBe('off')
    expect((await profiles.list(cfg)).find((p) => p.tag === cold.tag)).toMatchObject({ label: 'while off', kind: 'disk' })
    await profiles.remove(cfg, cold.tag)

    // launch while off: rolls back and boots. A second call meanwhile is refused.
    const launching = profiles.launch(cfg, 'first', false)
    await expect(profiles.remove(cfg, 'second')).rejects.toThrow(/still busy/)
    expect(profiles.isBusy(cfg.name)).toBe(true)
    await launching
    expect(profiles.isBusy(cfg.name)).toBe(false)
    await waitFor(runner, cfg.name, 'running')
    await expect(profiles.restore(cfg, 'second')).rejects.toThrow(/Power off/)
    // launch while on needs force, then turns it off first
    await expect(profiles.launch(cfg, 'second', false)).rejects.toThrow(/vm-running/)
    await profiles.launch(cfg, 'second', true)
    await waitFor(runner, cfg.name, 'running')

    // removing works while running too
    await profiles.remove(cfg, 'first')
    runner.kill(cfg.name)
    await waitFor(runner, cfg.name, 'off')
    await expect(profiles.restore(cfg, 'first')).rejects.toThrow(/no longer exists/)

    await profiles.edit(cfg, 'second', ' renamed ', 'a note')
    await expect(profiles.edit(cfg, 'first', 'gone', '')).rejects.toThrow(/no longer exists/)
    await expect(profiles.edit(cfg, 'second', 'x'.repeat(81), '')).rejects.toThrow(/too long/)
    await expect(profiles.remove(cfg, '..\\..\\vms')).rejects.toThrow(/Bad profile id/)
    expect(() => profiles.shot(cfg.name, '../x')).toThrow(/Bad profile id/)
    expect(await profiles.list(cfg)).toMatchObject([{ tag: 'second', label: 'renamed', note: 'a note' }])

    profiles.rename(cfg.name, 'profile vm 2')
    expect((await profiles.list({ ...cfg, name: 'profile vm 2' }))[0].label).toBe('renamed')
  })
})
