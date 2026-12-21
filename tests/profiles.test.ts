import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { dataPaths } from '../src/main/paths'
import { defaultConfig } from '@shared/config'
import type { VmStatus } from '@shared/ipc'
import { Profiles } from '../src/main/profiles'
import type { VmRunner } from '../src/main/vmRunner'

// rename and shot only touch the profiles folder, so no runner is needed
let root = ''
const setup = () => {
  root = mkdtempSync(join(tmpdir(), 'vmm-prof-unit-'))
  const paths = dataPaths(root)
  return { paths, profiles: new Profiles(paths, {} as VmRunner) }
}
const put = (dir: string, meta: object, shots: string[]) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'profiles.json'), JSON.stringify(meta))
  for (const s of shots) writeFileSync(join(dir, `${s}.png`), s)
}

afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('profile folders', () => {
  it('moves the folder when the VM is renamed', () => {
    const { paths, profiles } = setup()
    put(join(paths.profiles, 'a'), { p1: { label: 'one', note: '', created: 1 } }, ['p1'])
    profiles.rename('a', 'b')
    expect(existsSync(join(paths.profiles, 'a'))).toBe(false)
    expect(profiles.shot('b', 'p1')).toMatch(/^data:image\/png;base64,/)
  })

  it('merges into a folder left behind by a deleted VM', () => {
    const { paths, profiles } = setup()
    put(join(paths.profiles, 'old'), { p1: { label: 'mine', note: '', created: 1 } }, ['p1'])
    put(join(paths.profiles, 'new'), { p0: { label: 'stale', note: '', created: 0 }, p1: { label: 'clash', note: '', created: 0 } }, ['p0'])
    profiles.rename('old', 'new')
    const meta = JSON.parse(readFileSync(join(paths.profiles, 'new', 'profiles.json'), 'utf8'))
    expect(meta.p1.label).toBe('mine')
    expect(meta.p0.label).toBe('stale')
    expect(profiles.shot('new', 'p1')).not.toBeNull()
    expect(existsSync(join(paths.profiles, 'old'))).toBe(false)
  })

  it('keeps the folder on a case-only rename', () => {
    const { paths, profiles } = setup()
    put(join(paths.profiles, 'kali'), { p1: { label: 'mine', note: '', created: 1 } }, ['p1'])
    profiles.rename('kali', 'Kali')
    expect(readdirSync(paths.profiles)).toEqual(['Kali'])
    expect(profiles.shot('Kali', 'p1')).not.toBeNull()
  })

  it('refuses tags that would leave the profiles folder', () => {
    const { profiles } = setup()
    expect(() => profiles.shot('a', '../x')).toThrow(/Bad profile id/)
    expect(() => profiles.shot('a', '..\\x')).toThrow(/Bad profile id/)
    expect(() => profiles.shot('a', '')).toThrow(/Bad profile id/)
    expect(profiles.shot('a', 'p1')).toBeNull()
  })
})

describe('the hibernated marker', () => {
  it('is set, read and cleared per VM', () => {
    const { profiles } = setup()
    expect(profiles.isHibernated('a')).toBe(false)
    profiles.markHibernated(defaultConfig('a', 'C:\\VMs\\disks'))
    expect(profiles.isHibernated('a')).toBe(true)
    expect(profiles.isHibernated('b')).toBe(false)
    profiles.clearHibernated('a')
    expect(profiles.isHibernated('a')).toBe(false)
    // clearing one that isn't there is fine
    profiles.clearHibernated('a')
  })

  it('moves with a rename', () => {
    const { profiles } = setup()
    profiles.markHibernated(defaultConfig('a', 'C:\\VMs\\disks'))
    profiles.rename('a', 'b')
    expect(profiles.isHibernated('a')).toBe(false)
    expect(profiles.isHibernated('b')).toBe(true)
  })

  it("moves with a rename onto a deleted VM's leftover folder", () => {
    const { paths, profiles } = setup()
    put(join(paths.profiles, 'b'), { p0: { label: 'old', note: '', created: 1 } }, [])
    profiles.markHibernated(defaultConfig('a', 'C:\\VMs\\disks'))
    profiles.rename('a', 'b')
    expect(profiles.isHibernated('b')).toBe(true)
    expect(existsSync(join(paths.profiles, 'a'))).toBe(false)
  })
})

describe('hibernatedInfo (#271)', () => {
  it('gives when the guest hibernated, or null without a marker', () => {
    const { profiles } = setup()
    expect(profiles.hibernatedInfo('a')).toBeNull()
    const before = Date.now()
    profiles.markHibernated(defaultConfig('a', 'C:\\VMs\\disks'))
    const at = profiles.hibernatedInfo('a')?.at
    expect(at).toBeGreaterThanOrEqual(before)
    expect(at).toBeLessThanOrEqual(Date.now())
    profiles.clearHibernated('a')
    expect(profiles.hibernatedInfo('a')).toBeNull()
  })

  it("still says hibernated when the marker can't be read, just not since when", () => {
    const { paths, profiles } = setup()
    mkdirSync(join(paths.profiles, 'a'), { recursive: true })
    writeFileSync(join(paths.profiles, 'a', 'hibernated.json'), '{"at":')
    expect(profiles.hibernatedInfo('a')).toEqual({ at: null, hardware: null })
    writeFileSync(join(paths.profiles, 'a', 'hibernated.json'), '{"at":"yesterday"}')
    expect(profiles.hibernatedInfo('a')).toEqual({ at: null, hardware: null })
  })

  it("doesn't drop the marker when reading it fails for another reason than a missing file", () => {
    const { paths, profiles } = setup()
    // a folder where the file should be: it exists, but reading it fails with EISDIR
    mkdirSync(join(paths.profiles, 'a', 'hibernated.json'), { recursive: true })
    expect(profiles.isHibernated('a')).toBe(true)
    expect(profiles.hibernatedInfo('a')).toEqual({ at: null, hardware: null })
  })

  it('keeps the hardware the guest hibernated with (#260)', () => {
    const { profiles } = setup()
    profiles.markHibernated({ ...defaultConfig('a', 'C:\\VMs\\disks'), cpus: 6, ramMB: 6144 })
    expect(profiles.hibernatedInfo('a')?.hardware).toMatchObject({ cpus: 6, ramMB: 6144 })
    // it moves with a rename, like the rest of the marker
    profiles.rename('a', 'b')
    expect(profiles.hibernatedInfo('b')?.hardware).toMatchObject({ cpus: 6, ramMB: 6144 })
  })

  it('has no hardware for a marker from before it was kept, or one with half of it', () => {
    const { paths, profiles } = setup()
    mkdirSync(join(paths.profiles, 'a'), { recursive: true })
    writeFileSync(join(paths.profiles, 'a', 'hibernated.json'), JSON.stringify({ at: 5 }))
    expect(profiles.hibernatedInfo('a')).toEqual({ at: 5, hardware: null })
    writeFileSync(join(paths.profiles, 'a', 'hibernated.json'), JSON.stringify({ at: 5, hardware: { cpus: 2, ramMB: 2048 } }))
    expect(profiles.hibernatedInfo('a')).toEqual({ at: 5, hardware: null })
  })

  it("gives a clone its source's time", () => {
    const { profiles } = setup()
    profiles.markHibernated(defaultConfig('a', 'C:\\VMs\\disks'))
    profiles.copyHibernated('a', 'a copy')
    expect(profiles.hibernatedInfo('a copy')).toEqual(profiles.hibernatedInfo('a'))
  })
})

describe('the hibernated marker on a clone', () => {
  it('is copied with the time the source hibernated', () => {
    const { paths, profiles } = setup()
    profiles.markHibernated(defaultConfig('a', 'C:\\VMs\\disks'))
    const before = readFileSync(join(paths.profiles, 'a', 'hibernated.json'), 'utf8')
    profiles.copyHibernated('a', 'a copy')
    expect(profiles.isHibernated('a copy')).toBe(true)
    expect(readFileSync(join(paths.profiles, 'a copy', 'hibernated.json'), 'utf8')).toBe(before)
    // the source keeps its own, both disks resume the same session
    expect(profiles.isHibernated('a')).toBe(true)
  })

  it('is not made up for a source that is not hibernated', () => {
    const { paths, profiles } = setup()
    profiles.copyHibernated('a', 'a copy')
    expect(profiles.isHibernated('a copy')).toBe(false)
    expect(existsSync(join(paths.profiles, 'a copy'))).toBe(false)
  })

  it("clears one a deleted VM of the clone's name left behind", () => {
    const { profiles } = setup()
    profiles.markHibernated(defaultConfig('b', 'C:\\VMs\\disks'))
    profiles.copyHibernated('a', 'b')
    expect(profiles.isHibernated('b')).toBe(false)
  })
})

describe('profiles of a VM that is off', () => {
  // a runner that only knows the VM's status and records qemu-img snapshot calls
  const fake = (status: VmStatus, holds: Record<string, string> = {}) => {
    const created: string[] = []
    const runner = {
      state: (name: string) => ({ name, status, pid: null, startedAt: null }),
      diskHolds: () => holds,
      img: () => ({ snapshotCreate: async (_disk: string, tag: string) => void created.push(tag) })
    } as unknown as VmRunner
    root = mkdtempSync(join(tmpdir(), 'vmm-prof-unit-'))
    const paths = dataPaths(root)
    return { paths, created, profiles: new Profiles(paths, runner) }
  }

  it('snapshots the disk and keeps the label', async () => {
    const { paths, created, profiles } = fake('off')
    const cfg = defaultConfig('cold', paths.disks)
    mkdirSync(paths.disks, { recursive: true })
    writeFileSync(cfg.diskPath, '')
    const p = await profiles.take(cfg, '  clean install ', ' fresh ')
    expect(p).toMatchObject({ label: 'clean install', note: 'fresh', kind: 'disk', hasShot: false })
    expect(created).toEqual([p.tag])
    const meta = JSON.parse(readFileSync(join(paths.profiles, 'cold', 'profiles.json'), 'utf8'))
    expect(meta[p.tag]).toMatchObject({ label: 'clean install', note: 'fresh' })
    expect(meta[p.tag].session).toBeUndefined()
  })

  // #97: the guest hibernated with the toolbar Save state, so its disk holds the whole session
  it('saves a session profile when the VM was put away hibernated', async () => {
    const { paths, created, profiles } = fake('off')
    const cfg = defaultConfig('sleepy', paths.disks)
    mkdirSync(paths.disks, { recursive: true })
    writeFileSync(cfg.diskPath, '')
    profiles.markHibernated(defaultConfig('sleepy', 'C:\\VMs\\disks'))
    const p = await profiles.take(cfg, 'where I was', '')
    expect(p).toMatchObject({ kind: 'session', hasShot: false })
    expect(created).toEqual([p.tag])
    const meta = JSON.parse(readFileSync(join(paths.profiles, 'sleepy', 'profiles.json'), 'utf8'))
    expect(meta[p.tag].session).toBe(true)
    // taking a profile doesn't boot it, the live disk is still hibernated
    expect(profiles.isHibernated('sleepy')).toBe(true)
  })

  it('needs a disk to snapshot', async () => {
    const { paths, created, profiles } = fake('off')
    await expect(profiles.take(defaultConfig('new', paths.disks), 'x', '')).rejects.toThrow(/no disk yet/)
    expect(created).toEqual([])
  })

  it('waits for a VM that is still starting', async () => {
    const { paths, profiles } = fake('starting')
    await expect(profiles.take(defaultConfig('boot', paths.disks), 'x', '')).rejects.toThrow(/still starting/)
  })

  it("gives the hold's reason when the disk isn't back, not 'power it on'", async () => {
    const hold = "held's disk is still at C:\\VMs\\disks\\held.base-x.qcow2. Restart the app and it moves it back."
    const { paths, created, profiles } = fake('off', { held: hold })
    await expect(profiles.take(defaultConfig('held', paths.disks), 'x', '')).rejects.toThrow(hold)
    expect(created).toEqual([])
  })

  it("doesn't turn a Save anyway into a disk-only profile when the VM turned off meanwhile", async () => {
    const { paths, created, profiles } = fake('off')
    const cfg = defaultConfig('cold', paths.disks)
    mkdirSync(paths.disks, { recursive: true })
    writeFileSync(cfg.diskPath, '')
    await expect(profiles.take(cfg, 'x', '', true)).rejects.toThrow(/cold is off now, so there's no running session to save/)
    expect(created).toEqual([])
  })
})

describe('editing a profile', () => {
  // a VM that is off with one profile p1 on its disk. info and snapshotCreate wait until released,
  // so a test can hold an edit or a take in the middle
  const fake = (holds: Record<string, string> = {}) => {
    let snaps = ['p1']
    const deleted: string[] = []
    let releaseInfo = () => undefined as void
    let infoGate = Promise.resolve()
    let releaseCreate = () => undefined as void
    const createGate = new Promise<void>((r) => (releaseCreate = r))
    const runner = {
      state: (name: string) => ({ name, status: 'off', pid: null, startedAt: null }),
      isRunning: () => false,
      diskHolds: () => holds,
      img: () => ({
        info: async () => {
          await infoGate
          return { snapshots: snaps.map((name) => ({ name, vmStateSize: 0, dateSec: 1 })) }
        },
        snapshotCreate: async (_disk: string, tag: string) => {
          await createGate
          snaps = [...snaps, tag]
        },
        snapshotDelete: async (_disk: string, tag: string) => {
          deleted.push(tag)
          snaps = snaps.filter((s) => s !== tag)
        }
      })
    } as unknown as VmRunner
    root = mkdtempSync(join(tmpdir(), 'vmm-prof-unit-'))
    const paths = dataPaths(root)
    const cfg = defaultConfig('vm', paths.disks)
    mkdirSync(paths.disks, { recursive: true })
    writeFileSync(cfg.diskPath, '')
    put(join(paths.profiles, 'vm'), { p1: { label: 'one', note: '', created: 1 } }, [])
    const meta = () => JSON.parse(readFileSync(join(paths.profiles, 'vm', 'profiles.json'), 'utf8'))
    const holdInfo = () => (infoGate = new Promise<void>((r) => (releaseInfo = r)))
    return { cfg, deleted, meta, holdInfo, releaseInfo: () => releaseInfo(), releaseCreate, profiles: new Profiles(paths, runner) }
  }

  it("launch and delete give the hold's reason instead of a qemu-img error", async () => {
    const hold = "vm's disk is still at C:\\VMs\\disks\\vm.base-x.qcow2. Restart the app and it moves it back."
    const { deleted, meta, profiles } = fake({ vm: hold })
    const cfg = defaultConfig('vm', dataPaths(root).disks)
    await expect(profiles.launch(cfg, 'p1', false)).rejects.toThrow(hold)
    await expect(profiles.remove(cfg, 'p1')).rejects.toThrow(hold)
    expect(deleted).toEqual([])
    expect(meta().p1).toBeDefined()
    // and the refusal doesn't leave the VM marked busy
    expect(profiles.isBusy('vm')).toBe(false)
  })

  it('changes the label and note', async () => {
    const { cfg, meta, profiles } = fake()
    await profiles.edit(cfg, 'p1', ' renamed ', ' why ')
    expect(meta().p1).toMatchObject({ label: 'renamed', note: 'why', created: 1 })
  })

  it('a delete waits for an edit that already checked the profile exists', async () => {
    const { cfg, deleted, meta, holdInfo, releaseInfo, profiles } = fake()
    holdInfo()
    const edit = profiles.edit(cfg, 'p1', 'renamed', '')
    const remove = profiles.remove(cfg, 'p1')
    // the delete must not run while the edit is still between its check and its write
    await new Promise((r) => setTimeout(r, 20))
    expect(deleted).toEqual([])
    releaseInfo()
    await Promise.all([edit, remove])
    expect(deleted).toEqual(['p1'])
    expect(meta().p1).toBeUndefined()
  })

  it('is refused while a profile is being saved', async () => {
    const { cfg, meta, releaseCreate, profiles } = fake()
    const take = profiles.take(cfg, 'new one', '')
    await expect(profiles.edit(cfg, 'p1', 'renamed', '')).rejects.toThrow(/busy/)
    releaseCreate()
    const p = await take
    expect(meta()[p.tag].label).toBe('new one')
    expect(meta().p1.label).toBe('one')
  })

  it('says when an edit is in flight, so a VM rename can wait', async () => {
    const { cfg, holdInfo, releaseInfo, profiles } = fake()
    holdInfo()
    const edit = profiles.edit(cfg, 'p1', 'renamed', '')
    expect(profiles.isEditing('vm')).toBe(true)
    releaseInfo()
    await edit
    expect(profiles.isEditing('vm')).toBe(false)
  })

  it('runs two edits of the same VM one after the other', async () => {
    const { cfg, meta, profiles } = fake()
    await Promise.all([profiles.edit(cfg, 'p1', 'first', 'a'), profiles.edit(cfg, 'p1', 'second', 'b')])
    expect(meta().p1).toMatchObject({ label: 'second', note: 'b' })
  })
})
