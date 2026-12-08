import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { defaultConfig } from '@shared/config'
import { dataPaths } from '../src/main/paths'
import { VmRunner } from '../src/main/vmRunner'

describe('VmRunner.holdStarts', () => {
  const root = mkdtempSync(join(tmpdir(), 'vmm-hold-'))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const paths = dataPaths(root)
  // no QEMU: a start that gets past the hold fails on that instead, without booting anything
  const runner = new VmRunner(paths, () => null)
  const cfg = defaultConfig('held', paths.disks)

  it('refuses to start a held VM and says why', async () => {
    runner.holdStarts('held', true)
    await expect(runner.start(cfg)).rejects.toThrow('was not started again because the app is quitting')
  })

  it('starts it normally again once let go', async () => {
    runner.holdStarts('held', false)
    await expect(runner.start(cfg)).rejects.not.toThrow('app is quitting')
  })

  it('only holds the VM it was asked to', async () => {
    runner.holdStarts('other', true)
    await expect(runner.start(cfg)).rejects.not.toThrow('app is quitting')
    runner.holdStarts('other', false)
  })

  it('refuses with its own reason, and letting go of a quit hold keeps it', async () => {
    runner.holdStarts('held', true, 'no disk yet')
    await expect(runner.start(cfg)).rejects.toThrow('no disk yet')
    // what the quit flow does after Don't quit
    runner.holdStarts('held', false)
    await expect(runner.start(cfg)).rejects.toThrow('no disk yet')
    runner.holdStarts('held', false, 'no disk yet')
    await expect(runner.start(cfg)).rejects.not.toThrow('no disk yet')
  })

  it('keeps a hold when the quit flow holds and lets go of the same VM on top of it', async () => {
    runner.holdStarts('held', true, 'no disk yet')
    runner.holdStarts('held', true)
    await expect(runner.start(cfg)).rejects.toThrow('no disk yet')
    runner.holdStarts('held', false)
    await expect(runner.start(cfg)).rejects.toThrow('no disk yet')
    runner.holdStarts('held', false, 'no disk yet')
  })

  it('moves the holds along with a rename', async () => {
    runner.holdStarts('held', true, 'no disk yet')
    runner.renameHolds('held', 'renamed')
    await expect(runner.start({ ...cfg, name: 'renamed' })).rejects.toThrow('no disk yet')
    await expect(runner.start(cfg)).rejects.not.toThrow('no disk yet')
    runner.holdStarts('renamed', false, 'no disk yet')
    await expect(runner.start({ ...cfg, name: 'renamed' })).rejects.not.toThrow('no disk yet')
  })

  it('renames the quitting reason with the VM, so the quit flow can still let go', async () => {
    runner.holdStarts('held', true)
    runner.renameHolds('held', 'renamed')
    await expect(runner.start({ ...cfg, name: 'renamed' })).rejects.toThrow('renamed was not started again')
    runner.holdStarts('renamed', false)
    await expect(runner.start({ ...cfg, name: 'renamed' })).rejects.not.toThrow('app is quitting')
  })

  describe('startAfterWork', () => {
    /** the next crash event, which is how a put-off start that fails reports itself */
    const nextCrash = () => new Promise<{ name: string; message: string }>((r) => runner.once('crash', r))

    it("puts the start off while the quit flow holds the VM, and starts it on Don't quit", async () => {
      runner.holdStarts('held', true)
      expect(await runner.startAfterWork(cfg)).toBe('put off')
      const crash = nextCrash()
      runner.holdStarts('held', false)
      // no QEMU here, so the start that now runs fails, and says so instead of vanishing
      expect(await crash).toEqual({ name: 'held', message: expect.stringMatching(/QEMU/) })
    })

    it('starts at once when nothing holds the VM', async () => {
      await expect(runner.startAfterWork(cfg)).rejects.toThrow(/QEMU/)
    })

    it("still fails for any other hold, and Don't quit starts nothing then", async () => {
      runner.holdStarts('held', true, 'no disk yet')
      runner.holdStarts('held', true)
      await expect(runner.startAfterWork(cfg)).rejects.toThrow('no disk yet')
      const crashed = vi.fn()
      runner.on('crash', crashed)
      runner.holdStarts('held', false)
      runner.holdStarts('held', false, 'no disk yet')
      await new Promise((r) => setTimeout(r, 20))
      expect(crashed).not.toHaveBeenCalled()
      runner.off('crash', crashed)
    })

    it('keeps a put-off start through a rename', async () => {
      runner.holdStarts('held', true)
      await runner.startAfterWork(cfg)
      runner.renameHolds('held', 'renamed')
      const crash = nextCrash()
      runner.holdStarts('renamed', false)
      expect((await crash).name).toBe('renamed')
    })
  })
})

describe('VmRunner.diskHolds', () => {
  const root = mkdtempSync(join(tmpdir(), 'vmm-diskholds-'))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const runner = new VmRunner(dataPaths(root), () => null)

  it('lists VMs held for their disk with the reason, and leaves out the quit hold', () => {
    runner.holdStarts('a', true)
    runner.holdStarts('b', true, 'disk not back')
    runner.holdStarts('b', true)
    expect(runner.diskHolds()).toEqual({ b: 'disk not back' })
    runner.holdStarts('a', false)
    runner.holdStarts('b', false)
    expect(runner.diskHolds()).toEqual({ b: 'disk not back' })
    runner.holdStarts('b', false, 'disk not back')
    expect(runner.diskHolds()).toEqual({})
  })

  it('follows a rename', () => {
    runner.holdStarts('old', true, 'disk not back')
    runner.renameHolds('old', 'new')
    expect(runner.diskHolds()).toEqual({ new: 'disk not back' })
    runner.holdStarts('new', false, 'disk not back')
  })

  it('says when the holds change', () => {
    const changed = vi.fn()
    runner.on('holds', changed)
    runner.holdStarts('c', true, 'disk not back')
    runner.renameHolds('c', 'd')
    runner.holdStarts('d', false, 'disk not back')
    expect(changed).toHaveBeenCalledTimes(3)
    runner.off('holds', changed)
  })
})
