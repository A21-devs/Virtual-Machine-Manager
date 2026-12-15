import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { copyFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultConfig } from '@shared/config'
import { COPY_SUFFIX, ISO_SETTLE_MS, importIso, listIsos, removeUnfinishedCopies, stillWriting, watchFolder } from '../src/main/isos'
import { COPY_HEADROOM } from '../src/main/space'

// the real copy, unless a test holds one back to look at the state while it runs
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return { ...real, copyFile: vi.fn(real.copyFile) }
})

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vmm-isos-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const vmWithIso = (name: string, iso: string) => ({ ...defaultConfig(name, 'C:\\VMs\\disks'), iso })

/** a file the way a finished copy leaves it: modified a day ago, the source's time */
function settled(path: string, data = ''): string {
  writeFileSync(path, data)
  const day = new Date(Date.now() - 86_400_000)
  utimesSync(path, day, day)
  return path
}

describe('listIsos', () => {
  it('lists .iso files in the folder, any case, and nothing else', () => {
    settled(join(dir, 'a.iso'))
    settled(join(dir, 'B.ISO'))
    settled(join(dir, 'notes.txt'))
    expect(listIsos(dir, []).isos.sort()).toEqual([join(dir, 'B.ISO'), join(dir, 'a.iso')])
  })

  it('adds ISOs a VM uses from somewhere else, but only if they exist', () => {
    const elsewhere = 'D:\\Downloads\\debian.iso'
    const gone = 'D:\\Downloads\\old.iso'
    const { isos } = listIsos(dir, [vmWithIso('a', elsewhere), vmWithIso('b', gone), vmWithIso('c', '')], (p) => p === elsewhere)
    expect(isos).toEqual([elsewhere])
  })

  it('does not list an ISO twice when a VM points into the folder with other casing', () => {
    settled(join(dir, 'kali.iso'))
    const { isos } = listIsos(dir, [vmWithIso('a', join(dir, 'KALI.iso'))], () => true)
    expect(isos).toEqual([join(dir, 'kali.iso')])
  })

  it('copes with a missing folder', () => {
    expect(listIsos(join(dir, 'nope'), [])).toEqual({ isos: [], writing: [] })
  })

  // #53: copied in with Explorer, the file has its final name and size from the start
  it('leaves out an ISO written to a moment ago, and lists it once it has settled', () => {
    const iso = join(dir, 'debian.iso')
    writeFileSync(iso, 'half')
    const now = Date.now()
    expect(listIsos(dir, [], undefined, now)).toEqual({ isos: [], writing: [iso] })
    expect(listIsos(dir, [], undefined, now + ISO_SETTLE_MS + 1000)).toEqual({ isos: [iso], writing: [] })
  })

  it('lists a finished copy right away, it has the source\'s older modified time', () => {
    const iso = settled(join(dir, 'debian.iso'), 'done')
    expect(listIsos(dir, [])).toEqual({ isos: [iso], writing: [] })
  })

  it("doesn't bring back an ISO being copied because a VM uses it", () => {
    const iso = join(dir, 'debian.iso')
    writeFileSync(iso, 'half')
    expect(listIsos(dir, [vmWithIso('a', iso)], () => true)).toEqual({ isos: [], writing: [iso] })
  })
})

describe('stillWriting', () => {
  it('is false for a missing file', () => {
    expect(stillWriting(join(dir, 'gone.iso'))).toBe(false)
  })

  it('is false for a modified time in the future, that is a clock problem, not a copy', () => {
    const iso = join(dir, 'odd.iso')
    writeFileSync(iso, '')
    const later = new Date(Date.now() + 3_600_000)
    utimesSync(iso, later, later)
    expect(stillWriting(iso)).toBe(false)
  })
})

describe('watchFolder', () => {
  const waitFor = async (check: () => boolean, ms = 3000) => {
    const end = Date.now() + ms
    while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 25))
  }

  it('folds a burst of changes into one call', async () => {
    let calls = 0
    const stop = watchFolder(dir, () => calls++, 150)
    try {
      for (let i = 0; i < 5; i++) writeFileSync(join(dir, `f${i}.iso`), 'x')
      await waitFor(() => calls > 0)
      await new Promise((r) => setTimeout(r, 300))
      expect(calls).toBe(1)
    } finally {
      stop()
    }
  })

  it('does not call after it was stopped', async () => {
    let calls = 0
    const stop = watchFolder(dir, () => calls++, 50)
    writeFileSync(join(dir, 'a.iso'), 'x')
    stop() // the pending call is dropped too
    await new Promise((r) => setTimeout(r, 200))
    expect(calls).toBe(0)
  })

  it('returns a no-op for a folder that does not exist', () => {
    const stop = watchFolder(join(dir, 'missing'), () => undefined)
    expect(() => stop()).not.toThrow()
  })

  it('reports a deleted folder once, then stops watching', async () => {
    const sub = join(dir, 'ISOs')
    mkdirSync(sub)
    let calls = 0
    const stop = watchFolder(sub, () => calls++, 50)
    rmSync(sub, { recursive: true, force: true })
    await waitFor(() => calls > 0)
    await new Promise((r) => setTimeout(r, 300))
    expect(calls).toBe(1)
    expect(() => stop()).not.toThrow()
  })
})

describe('importIso', () => {
  let src: string
  let isos: string
  beforeEach(() => {
    src = join(dir, 'Downloads')
    isos = join(dir, 'ISOs')
    mkdirSync(src)
    mkdirSync(isos)
  })

  it('rejects anything that is not an existing .iso', async () => {
    writeFileSync(join(src, 'setup.exe'), 'x')
    await expect(importIso(join(src, 'setup.exe'), isos, 'copy')).rejects.toThrow(/\.iso/)
    await expect(importIso(join(src, 'gone.iso'), isos, 'reference')).rejects.toThrow(/does not exist/)
    mkdirSync(join(src, 'folder.iso'))
    await expect(importIso(join(src, 'folder.iso'), isos, 'reference')).rejects.toThrow(/does not exist/)
  })

  it('references the file where it is', async () => {
    const file = join(src, 'debian.iso')
    writeFileSync(file, 'abc')
    expect(await importIso(file, isos, 'reference')).toBe(file)
    expect(readdirSync(isos)).toEqual([])
  })

  it('copies into the ISOs folder without leaving a temp file', async () => {
    const file = join(src, 'debian.iso')
    writeFileSync(file, 'abc')
    const out = await importIso(file, isos, 'copy')
    expect(out).toBe(join(isos, 'debian.iso'))
    expect(readFileSync(out, 'utf8')).toBe('abc')
    expect(readdirSync(isos)).toEqual(['debian.iso'])
  })

  it('reuses the same ISO dropped twice, numbers a different one with the same name', async () => {
    writeFileSync(join(isos, 'debian.iso'), 'abc')
    writeFileSync(join(src, 'debian.iso'), 'abc')
    expect(await importIso(join(src, 'debian.iso'), isos, 'copy')).toBe(join(isos, 'debian.iso'))
    writeFileSync(join(src, 'debian.iso'), 'a newer build')
    expect(await importIso(join(src, 'debian.iso'), isos, 'copy')).toBe(join(isos, 'debian (2).iso'))
    expect(readFileSync(join(isos, 'debian (2).iso'), 'utf8')).toBe('a newer build')
  })

  it('returns a file that is already in the ISOs folder as is', async () => {
    const file = join(isos, 'kali.iso')
    writeFileSync(file, 'abc')
    expect(await importIso(file, isos, 'copy')).toBe(file)
    expect(readdirSync(isos)).toEqual(['kali.iso'])
  })
})

describe('importIso while a copy is running', () => {
  let src: string
  let isos: string
  beforeEach(() => {
    src = join(dir, 'Downloads')
    isos = join(dir, 'ISOs')
    mkdirSync(src)
    mkdirSync(isos)
  })

  it('shares one copy when the same file is dropped twice at once', async () => {
    const file = join(src, 'win.iso')
    writeFileSync(file, Buffer.alloc(8 * 1024 * 1024, 1))
    const [a, b] = await Promise.all([importIso(file, isos, 'copy'), importIso(file, isos, 'copy')])
    expect(a).toBe(join(isos, 'win.iso'))
    expect(b).toBe(a)
    expect(readdirSync(isos)).toEqual(['win.iso'])
  })

  it('gives a different file with the same name its own copy', async () => {
    const other = join(dir, 'Other')
    mkdirSync(other)
    writeFileSync(join(src, 'win.iso'), Buffer.alloc(4 * 1024 * 1024, 1))
    writeFileSync(join(other, 'win.iso'), 'small')
    const [a, b] = await Promise.all([importIso(join(src, 'win.iso'), isos, 'copy'), importIso(join(other, 'win.iso'), isos, 'copy')])
    expect(a).toBe(join(isos, 'win.iso'))
    expect(b).toBe(join(isos, 'win (2).iso'))
    expect(readFileSync(b, 'utf8')).toBe('small')
  })
})

describe('importIso free space check', () => {
  let src: string
  let isos: string
  beforeEach(() => {
    src = join(dir, 'Downloads')
    isos = join(dir, 'ISOs')
    mkdirSync(src)
    mkdirSync(isos)
  })
  const MB = 1024 ** 2

  it('refuses a copy that does not fit, before writing anything', async () => {
    const file = join(src, 'debian.iso')
    writeFileSync(file, Buffer.alloc(MB))
    await expect(importIso(file, isos, 'copy', () => 100 * MB)).rejects.toThrow(/^Copying debian\.iso needs about 0\.5 GB free on .+, there's 0\.1 GB\. Free up some space, or use the ISO where it is\.$/)
    expect(readdirSync(isos)).toEqual([])
  })

  it('copies when the ISO and the headroom fit', async () => {
    const file = join(src, 'debian.iso')
    writeFileSync(file, Buffer.alloc(MB))
    expect(await importIso(file, isos, 'copy', () => MB + COPY_HEADROOM)).toBe(join(isos, 'debian.iso'))
  })

  it('just tries when the free space is unknown', async () => {
    const file = join(src, 'debian.iso')
    writeFileSync(file, 'abc')
    expect(await importIso(file, isos, 'copy', () => null)).toBe(join(isos, 'debian.iso'))
  })

  it('does not check when nothing gets copied', async () => {
    const file = join(src, 'debian.iso')
    writeFileSync(file, 'abc')
    expect(await importIso(file, isos, 'reference', () => 0)).toBe(file)
    writeFileSync(join(isos, 'debian.iso'), 'abc')
    expect(await importIso(file, isos, 'copy', () => 0)).toBe(join(isos, 'debian.iso'))
  })

  it('counts a leftover unfinished copy with the same name as free', async () => {
    const file = join(src, 'debian.iso')
    writeFileSync(file, Buffer.alloc(MB))
    writeFileSync(join(isos, `debian.iso${COPY_SUFFIX}`), Buffer.alloc(MB))
    expect(await importIso(file, isos, 'copy', () => COPY_HEADROOM)).toBe(join(isos, 'debian.iso'))
  })

  it('does not count space another running copy still needs', async () => {
    const big = join(src, 'win.iso')
    const small = join(src, 'debian.iso')
    writeFileSync(big, Buffer.alloc(8 * MB, 1))
    writeFileSync(small, Buffer.alloc(MB))
    // hold the first copy before it writes anything. A real one can't be timed: Windows'
    // CopyFile sizes the target up front, and then the drive's free space already counts it
    const real = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).copyFile
    let release: () => void = () => {}
    vi.mocked(copyFile).mockImplementationOnce((from, to) => new Promise<void>((resolve, reject) => (release = () => void real(from, to).then(resolve, reject))))
    const first = importIso(big, isos, 'copy', () => null)
    try {
      // just enough for the small one on its own
      const second = importIso(small, isos, 'copy', () => MB + COPY_HEADROOM)
      await expect(second).rejects.toThrow(/Another copy or save is still running there/)
    } finally {
      release()
      await first
    }
    expect(readdirSync(isos)).toEqual(['win.iso'])
  })
})

describe('removeUnfinishedCopies', () => {
  it('deletes our unfinished copies and leaves everything else', () => {
    writeFileSync(join(dir, 'kali.iso'), 'iso')
    writeFileSync(join(dir, `kali (2).iso${COPY_SUFFIX}`), 'half')
    writeFileSync(join(dir, `BIG.ISO${COPY_SUFFIX.toUpperCase()}`), 'half')
    // Firefox writes its downloads like this, one may be in progress right now
    writeFileSync(join(dir, 'debian.iso.part'), 'downloading')
    writeFileSync(join(dir, 'notes.vmm-copy'), 'not an iso')
    expect(removeUnfinishedCopies(dir).sort()).toEqual([`BIG.ISO${COPY_SUFFIX.toUpperCase()}`, `kali (2).iso${COPY_SUFFIX}`])
    expect(readdirSync(dir).sort()).toEqual(['debian.iso.part', 'kali.iso', 'notes.vmm-copy'])
  })

  it('copes with a missing folder', () => {
    expect(removeUnfinishedCopies(join(dir, 'nope'))).toEqual([])
  })
})
