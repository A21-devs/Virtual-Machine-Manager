import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { defaultConfig } from '@shared/config'
import { cloneInfo, cloneVm } from '../src/main/disks'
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

describe('cloneInfo (#273)', () => {
  const paths = dataPaths(root)
  const img = (sizes: Parameters<typeof fakeRunner>[0]) => fakeRunner(sizes).runner.img()

  it("gives a full clone's size and the drive's free space, with no refusal when it fits", async () => {
    const src = defaultConfig('Roomy', paths.disks)
    writeFileSync(src.diskPath, 'disk')
    const info = await cloneInfo(img({ 'Roomy.qcow2': { actual: 18 * GB } }), paths, src, () => 40 * GB)
    expect(info).toEqual({ linkedRefusal: null, fullBytes: 18 * GB, free: 40 * GB, drive: expect.stringMatching(/^[A-Z]:$|^\\\\/), fullRefusal: null })
  })

  it('gives the refusal the clone would get, and counts a base', async () => {
    const src = defaultConfig('Tight', paths.disks)
    writeFileSync(src.diskPath, 'overlay')
    const sizes = { 'Tight.qcow2': { actual: 1 * GB, backing: 'Kali.base-y.qcow2' }, 'Kali.base-y.qcow2': { actual: 20 * GB } }
    const info = await cloneInfo(img(sizes), paths, src, () => 15 * GB)
    expect(info.fullBytes).toBe(21 * GB)
    expect(info.fullRefusal).toMatch(/A full clone needs about 22 GB free on .*, there's 15 GB\. .*linked clone/)
    // the same text cloneVm throws
    const err = await cloneVm(fakeRunner(sizes).runner, paths, src, 'Tight copy', false, [src], (c) => c, () => 15 * GB).catch((e: Error) => e.message)
    expect(err).toBe(info.fullRefusal)
  })

  it('has both refusals for a VM with profiles on a full drive', async () => {
    const src = defaultConfig('Both', paths.disks)
    writeFileSync(src.diskPath, 'disk')
    const info = await cloneInfo(img({ 'Both.qcow2': { actual: 30 * GB, snapshots: ['p1'] } }), paths, src, () => 10 * GB)
    expect(info.linkedRefusal).toMatch(/profiles would be stuck/)
    expect(info.fullRefusal).toMatch(/needs about 31 GB free/)
    expect(info.fullRefusal).not.toMatch(/linked/)
  })

  it("doesn't refuse when Windows won't say how much is free", async () => {
    const src = defaultConfig('Unknown', paths.disks)
    writeFileSync(src.diskPath, 'disk')
    const info = await cloneInfo(img({ 'Unknown.qcow2': { actual: 30 * GB } }), paths, src, () => null)
    expect(info.free).toBeNull()
    expect(info.fullRefusal).toBeNull()
  })

  it('says nothing for a VM without a disk yet', async () => {
    const src = defaultConfig('Fresh', paths.disks)
    const info = await cloneInfo(img({}), paths, src, () => 10 * GB)
    expect(info).toEqual({ linkedRefusal: null, fullBytes: 0, free: null, drive: '', fullRefusal: null })
  })
})
