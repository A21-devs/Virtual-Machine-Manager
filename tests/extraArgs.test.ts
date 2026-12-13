import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { defaultConfig } from '@shared/config'
import { dataPaths } from '../src/main/paths'
import { VmRunner } from '../src/main/vmRunner'

describe('VmRunner.start with extra arguments', () => {
  const root = mkdtempSync(join(tmpdir(), 'vmm-extra-'))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const paths = dataPaths(root)
  // no QEMU: a start that gets past the check fails on that instead
  const runner = new VmRunner(paths, () => null)
  const cfg = defaultConfig('args', paths.disks)

  it('refuses an unclosed quote before anything else happens', async () => {
    await expect(runner.start({ ...cfg, extraArgs: '-drive file="C:\\a b.qcow2' })).rejects.toThrow(/extra QEMU arguments.*never closed/)
    expect(existsSync(cfg.diskPath)).toBe(false)
  })

  it('lets balanced quotes through', async () => {
    await expect(runner.start({ ...cfg, extraArgs: '-drive file="C:\\a b.qcow2",if=virtio' })).rejects.toThrow(/QEMU/)
    await expect(runner.start({ ...cfg, extraArgs: '-drive file="C:\\a b.qcow2",if=virtio' })).rejects.not.toThrow(/never closed/)
  })
})
