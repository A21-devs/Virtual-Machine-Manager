import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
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
})
