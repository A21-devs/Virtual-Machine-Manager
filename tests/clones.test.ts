import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defaultConfig, type PortForward } from '@shared/config'
import { CLONE_SUFFIX, COMPACT_SUFFIX, removeUnfinishedCompacts, removeUnfinishedDisks, shiftForwards } from '../src/main/disks'
import { suggestCloneName } from '../src/renderer/src/components/CloneDialog'

const withFwd = (name: string, forwards: PortForward[]) => ({ ...defaultConfig(name, 'C:\\VMs\\disks'), forwards })

describe('shiftForwards', () => {
  it('moves each forward to the next host port no other VM uses', () => {
    const src = withFwd('Kali', [
      { proto: 'tcp', hostPort: 2222, guestPort: 22 },
      { proto: 'udp', hostPort: 2222, guestPort: 53 }
    ])
    const other = withFwd('Parrot', [{ proto: 'tcp', hostPort: 2223, guestPort: 22 }])
    expect(shiftForwards(src.forwards, [src, other])).toEqual([
      { proto: 'tcp', hostPort: 2224, guestPort: 22 }, // 2222 is Kali's, 2223 is Parrot's
      { proto: 'udp', hostPort: 2223, guestPort: 53 } // udp 2223 is free, the tcp one doesn't count
    ])
  })

  it("doesn't give two forwards of the clone the same port", () => {
    const src = withFwd('a', [
      { proto: 'tcp', hostPort: 8080, guestPort: 80 },
      { proto: 'tcp', hostPort: 8081, guestPort: 443 }
    ])
    const out = shiftForwards(src.forwards, [src])
    expect(out.map((f) => f.hostPort)).toEqual([8082, 8083])
  })

  it('leaves forwards alone when nothing else uses the port', () => {
    const f: PortForward[] = [{ proto: 'tcp', hostPort: 3389, guestPort: 3389 }]
    expect(shiftForwards(f, [])).toEqual(f)
  })
})

describe('suggestCloneName', () => {
  it('picks the first free copy name, ignoring case', () => {
    expect(suggestCloneName('Kali', ['Kali'])).toBe('Kali copy')
    expect(suggestCloneName('Kali', ['Kali', 'kali COPY', 'Kali copy 2'])).toBe('Kali copy 3')
  })
})

describe('removeUnfinishedDisks', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'vmm-disks-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('deletes the clone and compact files it was writing and leaves everything else', () => {
    writeFileSync(join(dir, 'Kali.qcow2'), 'disk')
    writeFileSync(join(dir, 'Kali.base-m1.qcow2'), 'base of a linked clone')
    writeFileSync(join(dir, `Kali copy.qcow2${CLONE_SUFFIX}`), 'half a clone')
    writeFileSync(join(dir, `KALI.QCOW2${COMPACT_SUFFIX.toUpperCase()}`), 'half a compact')
    // a browser downloading a disk image writes this, and it may be in progress right now
    writeFileSync(join(dir, 'debian.qcow2.part'), 'downloading')
    // a disk the user kept after deleting its VM: no config points at it, it still stays
    writeFileSync(join(dir, 'old-parrot.qcow2'), 'kept on purpose')
    expect(removeUnfinishedDisks(dir).sort()).toEqual([`KALI.QCOW2${COMPACT_SUFFIX.toUpperCase()}`, `Kali copy.qcow2${CLONE_SUFFIX}`])
    expect(readdirSync(dir).sort()).toEqual(['Kali.base-m1.qcow2', 'Kali.qcow2', 'debian.qcow2.part', 'old-parrot.qcow2'])
  })

  it('copes with a missing folder', () => {
    expect(removeUnfinishedDisks(join(dir, 'nope'))).toEqual([])
  })
})

describe('removeUnfinishedCompacts', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'vmm-elsewhere-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it("removes a VM's own compact file next to a disk outside the disks folder", () => {
    const disk = join(dir, 'Parrot.qcow2')
    writeFileSync(disk, 'disk')
    writeFileSync(`${disk}${COMPACT_SUFFIX}`, 'half a compact')
    // another program's files in the same folder, and a compact file of a disk no VM uses
    writeFileSync(join(dir, 'notes.txt'), 'not ours')
    writeFileSync(join(dir, `other.qcow2${COMPACT_SUFFIX}`), 'no VM points here')
    const cfg = { ...defaultConfig('Parrot', dir), diskPath: disk }
    expect(removeUnfinishedCompacts([cfg])).toEqual([`${disk}${COMPACT_SUFFIX}`])
    expect(readdirSync(dir).sort()).toEqual(['Parrot.qcow2', 'notes.txt', `other.qcow2${COMPACT_SUFFIX}`])
  })

  it('catches a disk not named .qcow2, which the folder scan skips', () => {
    const disk = join(dir, 'legacy.img')
    writeFileSync(`${disk}${COMPACT_SUFFIX}`, 'half a compact')
    expect(removeUnfinishedDisks(dir)).toEqual([])
    expect(removeUnfinishedCompacts([{ ...defaultConfig('legacy', dir), diskPath: disk }])).toEqual([`${disk}${COMPACT_SUFFIX}`])
  })

  it('does nothing when there is no leftover', () => {
    const cfg = { ...defaultConfig('Kali', dir), diskPath: join(dir, 'Kali.qcow2') }
    expect(removeUnfinishedCompacts([cfg])).toEqual([])
  })
})
