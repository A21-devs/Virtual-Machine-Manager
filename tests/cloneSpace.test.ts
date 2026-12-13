import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { defaultConfig } from '@shared/config'
import { cloneVm } from '../src/main/disks'
import { spaceError } from '../src/main/space'
import { dataPaths } from '../src/main/paths'
import type { VmRunner } from '../src/main/vmRunner'

const GB = 1024 ** 3
const root = mkdtempSync(join(tmpdir(), 'vmm-clonespace-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** qemu-img that reports `sizes` by file name and records what it was asked to convert */
function fakeRunner(sizes: Record<string, { actual: number; backing?: string; snapshots?: string[] }>) {
  const converted: string[] = []
  const img = {
    info: async (file: string) => {
      const name = Object.keys(sizes).find((k) => file.endsWith(k))
      if (!name) throw new Error(`no such disk ${file}`)
      return { snapshots: (sizes[name].snapshots ?? []).map((n) => ({ name: n })), virtualBytes: 0, actualBytes: sizes[name].actual, backingFile: sizes[name].backing ?? null }
    },
    convert: async (_src: string, dst: string) => {
      converted.push(dst)
      writeFileSync(dst, 'copy')
    }
  }
  return { runner: { isRunning: () => false, diskHolds: () => ({}), img: () => img } as unknown as VmRunner, converted }
}

describe('full clone free space check', () => {
  const paths = dataPaths(root)

  it('refuses before copying when the disks folder drive is too full, and suggests a linked clone', async () => {
    const src = defaultConfig('Kali', paths.disks)
    writeFileSync(src.diskPath, 'disk')
    const { runner, converted } = fakeRunner({ 'Kali.qcow2': { actual: 30 * GB } })
    const err = await cloneVm(runner, paths, src, 'Kali copy', false, [src], (c) => c, () => 10 * GB).catch((e: Error) => e)
    expect(String(err)).toMatch(/A full clone needs about 31 GB free on .*, there's 10 GB\. .*linked clone/)
    expect(converted).toEqual([])
    expect(readdirSync(paths.disks).filter((f) => f.startsWith('Kali copy'))).toEqual([])
  })

  it("doesn't suggest a linked clone for a VM with profiles, that one would be refused", async () => {
    const src = defaultConfig('Profiled', paths.disks)
    writeFileSync(src.diskPath, 'disk')
    const { runner } = fakeRunner({ 'Profiled.qcow2': { actual: 30 * GB, snapshots: ['p1'] } })
    const err = await cloneVm(runner, paths, src, 'Profiled copy', false, [src], (c) => c, () => 10 * GB).catch((e: Error) => e)
    expect(String(err)).toMatch(/needs about 31 GB free/)
    expect(String(err)).not.toMatch(/linked/)
  })

  it("counts a linked clone's base, since the full copy is flattened", async () => {
    const src = defaultConfig('Overlay', paths.disks)
    writeFileSync(src.diskPath, 'overlay')
    const { runner } = fakeRunner({ 'Overlay.qcow2': { actual: 1 * GB, backing: 'Kali.base-x.qcow2' }, 'Kali.base-x.qcow2': { actual: 20 * GB } })
    const err = await cloneVm(runner, paths, src, 'Overlay copy', false, [src], (c) => c, () => 15 * GB).catch((e: Error) => e)
    expect(String(err)).toMatch(/about 22 GB free/)
  })

  it('copies when there is room, or when the free space is unknown', async () => {
    const src = defaultConfig('Small', paths.disks)
    writeFileSync(src.diskPath, 'disk')
    const { runner, converted } = fakeRunner({ 'Small.qcow2': { actual: 2 * GB } })
    await cloneVm(runner, paths, src, 'Small copy', false, [src], (c) => c, () => 100 * GB)
    await cloneVm(runner, paths, src, 'Small copy 2', false, [src], (c) => c, () => null)
    expect(converted).toHaveLength(2)
    expect(existsSync(join(paths.disks, 'Small copy.qcow2'))).toBe(true)
  })

  it("checks the clone's host ports on this PC before the copy starts", async () => {
    const src = { ...defaultConfig('Fwd', paths.disks), forwards: [{ proto: 'tcp' as const, hostPort: 2222, guestPort: 22 }] }
    writeFileSync(src.diskPath, 'disk')
    const { runner, converted } = fakeRunner({ 'Fwd.qcow2': { actual: 1 * GB } })
    const asked: number[] = []
    const copy = await cloneVm(runner, paths, src, 'Fwd copy', false, [src], (c) => c, () => 100 * GB, async (port) => {
      // nothing copied yet when the ports are asked about
      expect(converted).toEqual([])
      asked.push(port)
      return port === 2223 ? 'reserved' : 'free'
    })
    expect(asked).toEqual([2223, 2224])
    expect(copy.forwards).toEqual([{ proto: 'tcp', hostPort: 2224, guestPort: 22 }])
  })

  it('names the action in the message', () => {
    expect(spaceError('A full clone', 4 * GB, 1 * GB, 'C:', 'Tip.')).toBe("A full clone needs about 4.5 GB free on C:, there's 1.0 GB. Tip.")
  })
})
