import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { defaultConfig } from '@shared/config'
import { cloneVm, compactDisk, resizeDisk } from '../src/main/disks'
import { dataPaths } from '../src/main/paths'
import type { VmRunner } from '../src/main/vmRunner'

const root = mkdtempSync(join(tmpdir(), 'vmm-diskhold-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const HOLD = "Kali's disk is still at C:\\VMs\\disks\\Kali.base-x.qcow2. Restart the app and it moves it back."

/** a held VM: qemu-img must never be reached for it */
function heldRunner(): { runner: VmRunner; calls: string[] } {
  const calls: string[] = []
  const img = new Proxy({}, { get: (_t, k) => async () => void calls.push(String(k)) })
  const runner = { isRunning: () => false, diskHolds: () => ({ Kali: HOLD }), img: () => img } as unknown as VmRunner
  return { runner, calls }
}

describe("disk tools on a VM whose disk isn't back", () => {
  const paths = dataPaths(root)
  const cfg = defaultConfig('Kali', paths.disks)

  it('resize refuses with the hold instead of treating the disk as not made yet', async () => {
    // no file at diskPath, like a held VM: before, this returned and the new size got saved
    expect(existsSync(cfg.diskPath)).toBe(false)
    const { runner, calls } = heldRunner()
    await expect(resizeDisk(runner, cfg, 128)).rejects.toThrow(HOLD)
    expect(calls).toEqual([])
  })

  it('compact refuses with the hold, not "no disk file yet"', async () => {
    const { runner, calls } = heldRunner()
    await expect(compactDisk(runner, cfg)).rejects.toThrow(HOLD)
    expect(calls).toEqual([])
  })

  it('clone still refuses with the hold', async () => {
    const { runner } = heldRunner()
    await expect(cloneVm(runner, paths, cfg, 'Kali copy', true, [cfg])).rejects.toThrow(HOLD)
  })

  it('still checks the size first, a bad size is the more useful error', async () => {
    const { runner } = heldRunner()
    await expect(resizeDisk(runner, cfg, 0)).rejects.toThrow(/whole number/)
  })

  it('leaves other VMs alone', async () => {
    const other = defaultConfig('Debian', paths.disks)
    writeFileSync(other.diskPath, 'disk')
    const { runner, calls } = heldRunner()
    // the fake qemu-img returns nothing, so this fails further on. What matters is it got there
    await compactDisk(runner, other).catch(() => undefined)
    expect(calls).toContain('info')
  })
})
