import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defaultConfig, type PortForward } from '@shared/config'
import { errorWithFile, splitFileError, type PortState } from '@shared/ipc'
import { CLONE_SUFFIX, COMPACT_SUFFIX, LINK_SUFFIX, cloneVm, linkedCloneRefusal, recoverLinkedClones, removeUnfinishedCompacts, removeUnfinishedDisks, shiftForwards } from '../src/main/disks'
import { dataPaths } from '../src/main/paths'
import { QUICKSAVE, type VmRunner } from '../src/main/vmRunner'
import { suggestCloneName } from '../src/renderer/src/components/CloneDialog'

const withFwd = (name: string, forwards: PortForward[]) => ({ ...defaultConfig(name, 'C:\\VMs\\disks'), forwards })

describe('shiftForwards', () => {
  /** a PC where only the listed ports are taken or reserved */
  const pc =
    (taken: Record<number, PortState> = {}) =>
    async (port: number) =>
      taken[port] ?? 'free'

  it('moves each forward to the next host port no other VM uses', async () => {
    const src = withFwd('Kali', [
      { proto: 'tcp', hostPort: 2222, guestPort: 22 },
      { proto: 'udp', hostPort: 2222, guestPort: 53 }
    ])
    const other = withFwd('Parrot', [{ proto: 'tcp', hostPort: 2223, guestPort: 22 }])
    expect(await shiftForwards(src.forwards, [src, other], pc())).toEqual([
      { proto: 'tcp', hostPort: 2224, guestPort: 22 }, // 2222 is Kali's, 2223 is Parrot's
      { proto: 'udp', hostPort: 2223, guestPort: 53 } // udp 2223 is free, the tcp one doesn't count
    ])
  })

  it("doesn't give two forwards of the clone the same port", async () => {
    const src = withFwd('a', [
      { proto: 'tcp', hostPort: 8080, guestPort: 80 },
      { proto: 'tcp', hostPort: 8081, guestPort: 443 }
    ])
    const out = await shiftForwards(src.forwards, [src], pc())
    expect(out.map((f) => f.hostPort)).toEqual([8082, 8083])
  })

  it('leaves forwards alone when nothing else uses the port', async () => {
    const f: PortForward[] = [{ proto: 'tcp', hostPort: 3389, guestPort: 3389 }]
    expect(await shiftForwards(f, [], pc())).toEqual(f)
  })

  it('skips ports another program has open or Windows reserves', async () => {
    const src = withFwd('Kali', [{ proto: 'tcp', hostPort: 2222, guestPort: 22 }])
    const out = await shiftForwards(src.forwards, [src], pc({ 2223: 'in-use', 2224: 'reserved' }))
    expect(out[0].hostPort).toBe(2225)
  })

  it('moves a forward off its own port when only the PC has it', async () => {
    const f: PortForward[] = [{ proto: 'tcp', hostPort: 3389, guestPort: 3389 }]
    expect((await shiftForwards(f, [], pc({ 3389: 'in-use' })))[0].hostPort).toBe(3390)
  })

  it('goes on from 1024 after 65535 instead of copying a taken port', async () => {
    const src = withFwd('a', [{ proto: 'udp', hostPort: 65535, guestPort: 53 }])
    const out = await shiftForwards(src.forwards, [src], pc({ 1024: 'reserved' }))
    expect(out[0].hostPort).toBe(1025)
  })

  it('only asks the PC about ports no VM has', async () => {
    const src = withFwd('Kali', [{ proto: 'tcp', hostPort: 2222, guestPort: 22 }])
    const asked: number[] = []
    await shiftForwards(src.forwards, [src], async (port) => {
      asked.push(port)
      return 'free'
    })
    expect(asked).toEqual([2223])
  })
})

describe('suggestCloneName', () => {
  it('picks the first free copy name, ignoring case', () => {
    expect(suggestCloneName('Kali', ['Kali'])).toBe('Kali copy')
    expect(suggestCloneName('Kali', ['Kali', 'kali COPY', 'Kali copy 2'])).toBe('Kali copy 3')
  })
})

describe('errors that carry a file', () => {
  it('get the file and the message back, line breaks in the message included', () => {
    const e = errorWithFile('C:\\VMs\\disks\\Kali.base-x.qcow2', 'qemu-img failed\n\nRestart the app.')
    expect(splitFileError(e.message)).toEqual({ file: 'C:\\VMs\\disks\\Kali.base-x.qcow2', message: 'qemu-img failed\n\nRestart the app.' })
  })

  it('leave any other error text alone', () => {
    expect(splitFileError('Power off Kali before you clone it.')).toEqual({ file: null, message: 'Power off Kali before you clone it.' })
    // the prefix without a path or without a line break isn't one
    expect(splitFileError('with-file:\nx')).toEqual({ file: null, message: 'with-file:\nx' })
    expect(splitFileError('with-file:C:\\x')).toEqual({ file: null, message: 'with-file:C:\\x' })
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

const markers = (dir: string) => readdirSync(dir).filter((f) => f.endsWith(LINK_SUFFIX))

describe('linked clone cut off mid-way', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'vmm-link-'))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  /** a runner whose qemu-img makes overlays as plain files, or never finishes the second one */
  function fakeRunner(o: { hangOn?: number } = {}): VmRunner {
    let made = 0
    const img = {
      info: async () => ({ snapshots: [], virtualBytes: 0, actualBytes: 0, backingFile: null }),
      createOverlay: (file: string) => {
        made++
        // the app going away mid-clone: the promise never settles and nothing after it runs
        if (made === o.hangOn) {
          writeFileSync(file, 'half an overlay') // what a killed qemu-img leaves behind
          return new Promise<void>(() => undefined)
        }
        writeFileSync(file, 'overlay')
        return Promise.resolve()
      }
    }
    return { isRunning: () => false, diskHolds: () => ({}), img: () => img } as unknown as VmRunner
  }

    const settle = () => new Promise((r) => setTimeout(r, 0))

  it('moves the disk back when the app stopped before the overlays', async () => {
    const paths = dataPaths(root)
    const src = defaultConfig('Kali', paths.disks)
    writeFileSync(src.diskPath, 'the real disk')
    void cloneVm(fakeRunner({ hangOn: 1 }), paths, src, 'Kali copy', true, [src])
    await settle()
    // where the app stopped: the source's disk is gone, the base and the marker are there
    expect(existsSync(src.diskPath)).toBe(false)
    expect(markers(paths.disks)).toHaveLength(1)
    const { done, stuck, notes } = recoverLinkedClones(paths.disks, [src])
    expect(done[0]).toMatch(/^moved .*\.base-.*\.qcow2 back to /)
    expect(stuck).toEqual([])
    // told by name, so the user knows why there is no copy in the library
    expect(notes).toHaveLength(1)
    expect(notes[0].title).toBe("The linked clone Kali copy wasn't made")
    expect(notes[0].body).toContain("Kali's disk is back where it was")
    expect(existsSync(src.diskPath)).toBe(true)
    expect(readdirSync(paths.disks)).toEqual(['Kali.qcow2'])
  })

  it('never takes a half-written source overlay for a finished one', async () => {
    const paths = dataPaths(root)
    const src = defaultConfig('Kali', paths.disks)
    writeFileSync(src.diskPath, 'the real disk')
    void cloneVm(fakeRunner({ hangOn: 1 }), paths, src, 'Kali copy', true, [src])
    await settle()
    // qemu-img was in the middle of the source's overlay: it is under its temporary name
    expect(existsSync(`${src.diskPath}${CLONE_SUFFIX}`)).toBe(true)
    expect(existsSync(src.diskPath)).toBe(false)
    recoverLinkedClones(paths.disks, [src])
    expect(readdirSync(paths.disks)).toEqual(['Kali.qcow2'])
  })

  it('drops a half-written new overlay too', async () => {
    const paths = dataPaths(root)
    const src = defaultConfig('Kali', paths.disks)
    writeFileSync(src.diskPath, 'the real disk')
    void cloneVm(fakeRunner({ hangOn: 2 }), paths, src, 'Kali copy', true, [src])
    await settle()
    expect(existsSync(join(paths.disks, `Kali copy.qcow2${CLONE_SUFFIX}`))).toBe(true)
    recoverLinkedClones(paths.disks, [src])
    const base = readdirSync(paths.disks).find((f) => f.includes('.base-'))!
    expect(readdirSync(paths.disks).sort()).toEqual([base, 'Kali.qcow2'].sort())
  })

  it('keeps a source overlay, locks the base and drops the unsaved new overlay', async () => {
    const paths = dataPaths(root)
    const src = defaultConfig('Kali', paths.disks)
    writeFileSync(src.diskPath, 'the real disk')
    // both overlays made, then the app stopped before the new VM's config was saved
    await expect(
      cloneVm(fakeRunner(), paths, src, 'Kali copy', true, [src], () => {
        throw new Error('stopped here')
      })
    ).rejects.toThrow('stopped here')
    expect(existsSync(join(paths.disks, 'Kali copy.qcow2'))).toBe(true)
    expect(markers(paths.disks)).toHaveLength(1)
    const { done, notes } = recoverLinkedClones(paths.disks, [src])
    expect(notes.map((n) => n.title)).toEqual(["The linked clone Kali copy wasn't made"])
    expect(notes[0].body).toContain('Kali works as before')
    expect(done).toEqual([`removed ${join(paths.disks, 'Kali copy.qcow2')}, a linked clone that was never saved`])
    const base = readdirSync(paths.disks).find((f) => f.includes('.base-'))!
    expect(readdirSync(paths.disks).sort()).toEqual([base, 'Kali.qcow2'].sort())
    // read-only, like a finished clone leaves it
    expect(statSync(join(paths.disks, base)).mode & 0o200).toBe(0)
  })

  it('leaves a clone whose config was saved alone, and removes its marker once saved', async () => {
    const paths = dataPaths(root)
    const src = defaultConfig('Kali', paths.disks)
    writeFileSync(src.diskPath, 'the real disk')
    let markerAtSave = 0
    const copy = await cloneVm(fakeRunner(), paths, src, 'Kali copy', true, [src], (c) => {
      markerAtSave = markers(paths.disks).length
      return c
    })
    // the marker is still there while the config is saved, and gone after
    expect(markerAtSave).toBe(1)
    expect(markers(paths.disks)).toEqual([])
    expect(recoverLinkedClones(paths.disks, [src, copy])).toEqual({ done: [], stuck: [], notes: [] })
    expect(existsSync(copy.diskPath)).toBe(true)
  })

  it('leaves a marker it cannot read and copes with a missing folder', () => {
    const paths = dataPaths(root)
    writeFileSync(join(paths.disks, `x.base-1.qcow2${LINK_SUFFIX}`), 'not json')
    expect(recoverLinkedClones(paths.disks, [])).toEqual({ done: [], stuck: [], notes: [] })
    expect(markers(paths.disks)).toHaveLength(1)
    expect(recoverLinkedClones(join(root, 'nope'), [])).toEqual({ done: [], stuck: [], notes: [] })
  })

  it("says so when it can't move the disk back, and keeps the marker", () => {
    const paths = dataPaths(root)
    const base = join(paths.disks, 'Kali.base-1.qcow2')
    writeFileSync(base, 'the real disk')
    // a source path the base can't be renamed to: its folder is gone
    const diskPath = join(root, 'gone', 'Kali.qcow2')
    const target = join(paths.disks, 'Kali copy.qcow2')
    writeFileSync(join(paths.disks, `Kali.base-1.qcow2${LINK_SUFFIX}`), JSON.stringify({ diskPath, base, target }))
    const { done, stuck, notes } = recoverLinkedClones(paths.disks, [])
    expect(done).toEqual([])
    expect(notes).toEqual([])
    expect(stuck).toHaveLength(1)
    expect(stuck[0].diskPath).toBe(diskPath)
    expect(stuck[0].base).toBe(base)
    expect(stuck[0].message).toContain(`Move ${base} back to ${diskPath}`)
    expect(markers(paths.disks)).toHaveLength(1)
    expect(existsSync(base)).toBe(true)
  })
})

describe('linked clone that fails and cannot undo itself', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'vmm-link-'))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  /** qemu-img fails on the source's overlay after doing `before` to the disks folder */
  function failingRunner(before: (file: string) => void) {
    const holds: [string, boolean, string | undefined][] = []
    const img = {
      info: async () => ({ snapshots: [], virtualBytes: 0, actualBytes: 0, backingFile: null }),
      createOverlay: async (file: string) => {
        before(file)
        throw new Error('qemu-img failed')
      }
    }
    const runner = {
      isRunning: () => false,
      diskHolds: () => Object.fromEntries(holds.filter(([, on]) => on).map(([n, , r]) => [n, r])),
      img: () => img,
      holdStarts: (name: string, hold: boolean, reason?: string) => holds.push([name, hold, reason])
    } as unknown as VmRunner
    return { runner, holds }
  }
  const baseIn = (dir: string) => join(dir, readdirSync(dir).find((f) => f.includes('.base-') && !f.endsWith(LINK_SUFFIX))!)

  it('holds the VM and says a restart moves the disk back when there is no disk at its path', async () => {
    const paths = dataPaths(root)
    const src = defaultConfig('Kali', paths.disks)
    writeFileSync(src.diskPath, 'the real disk')
    let base = ''
    // the base can't be moved back. Stand-in for a file something else has open: its rename fails
    const { runner, holds } = failingRunner(() => {
      base = baseIn(paths.disks)
      rmSync(base)
    })
    const err = await cloneVm(runner, paths, src, 'Kali copy', true, [src]).catch((e: Error) => e)
    expect(err).toBeInstanceOf(Error)
    // the clone dialog gets the base as a file to show, apart from the text
    const { file, message } = splitFileError((err as Error).message)
    expect(file).toBe(base)
    expect(message).toMatch(/^qemu-img failed/)
    expect(message).toContain(`Restart the app before you start Kali: it moves the disk back from ${base}`)
    expect(message).not.toContain('Move it back')
    expect(holds).toEqual([['Kali', true, `Kali's disk is still at ${base}. Restart the app and it moves it back.`]])
    // the marker stays for the next start
    expect(markers(paths.disks)).toHaveLength(1)
    // trying again from the still-open dialog gives the hold, not "no disk yet"
    await expect(cloneVm(runner, paths, src, 'Kali copy', true, [src])).rejects.toThrow(holds[0][2]!)
    expect(markers(paths.disks)).toHaveLength(1)
  })

  it("doesn't hold a VM that still has a whole overlay at its path", async () => {
    const paths = dataPaths(root)
    const src = defaultConfig('Kali', paths.disks)
    writeFileSync(src.diskPath, 'the real disk')
    // something at the VM's path that can't be removed or replaced by a rename
    const { runner, holds } = failingRunner(() => mkdirSync(join(src.diskPath, 'in use'), { recursive: true }))
    const err = await cloneVm(runner, paths, src, 'Kali copy', true, [src]).catch((e: Error) => e)
    expect((err as Error).message).toMatch(/Kali still works, on top of .*\.base-.*\. Restart the app to finish tidying up\./)
    // nothing to show: the VM works, only the tidying up waits
    expect(splitFileError((err as Error).message).file).toBeNull()
    expect(holds).toEqual([])
  })
})

describe('linkedCloneRefusal', () => {
  const snap = (name: string) => ({ name, vmStateSize: 0, dateSec: 0 })

  it('allows a disk without snapshots', () => {
    expect(linkedCloneRefusal([])).toBeNull()
  })

  it('names a save state or profiles, like resize and compact do', () => {
    expect(linkedCloneRefusal([snap(QUICKSAVE)])).toMatch(/this VM's save state would be stuck inside it/)
    expect(linkedCloneRefusal([snap('p-1'), snap(QUICKSAVE)])).toMatch(/this VM's profiles would be stuck inside it\. Delete them first, or make a full clone\./)
  })
})
