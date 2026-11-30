import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { findOnPath, findQemu, dataPaths, qemuShareFor } from '../src/main/paths'
import { checkDataRoot, loadSettings, normalizeSettings, saveSettings } from '../src/main/settings'

const dir = mkdtempSync(join(tmpdir(), 'vmm-settings-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const defaultRoot = join(homedir(), 'VMs')

describe('settings', () => {
  it('falls back to the defaults for missing, wrong or relative values', () => {
    expect(normalizeSettings(null)).toEqual({ dataRoot: defaultRoot, qemuPath: '', closeBehavior: 'ask' })
    expect(normalizeSettings({ dataRoot: '  ', qemuPath: 5 })).toEqual({ dataRoot: defaultRoot, qemuPath: '', closeBehavior: 'ask' })
    // a relative path would depend on whatever folder the app happened to start in
    expect(normalizeSettings({ dataRoot: 'VMs', qemuPath: 'qemu\qemu-system-x86_64.exe' })).toEqual({ dataRoot: defaultRoot, qemuPath: '', closeBehavior: 'ask' })
  })

  it('only knows three close behaviors, anything else asks', () => {
    expect(normalizeSettings({ closeBehavior: 'tray' }).closeBehavior).toBe('tray')
    expect(normalizeSettings({ closeBehavior: 'quit' }).closeBehavior).toBe('quit')
    expect(normalizeSettings({ closeBehavior: 'explode' }).closeBehavior).toBe('ask')
    expect(normalizeSettings({ closeBehavior: true }).closeBehavior).toBe('ask')
  })

  it('keeps good values, trimmed', () => {
    const root = join(dir, 'D VMs')
    expect(normalizeSettings({ dataRoot: ` ${root} `, qemuPath: join(dir, 'qemu-system-x86_64.exe'), extra: 1 })).toEqual({
      dataRoot: root,
      qemuPath: join(dir, 'qemu-system-x86_64.exe'),
      closeBehavior: 'ask'
    })
  })

  it('saves and loads, and survives a broken file', () => {
    const s = { dataRoot: join(dir, 'elsewhere'), qemuPath: '', closeBehavior: 'tray' as const }
    saveSettings(dir, s)
    expect(loadSettings(dir, {})).toEqual(s)
    writeFileSync(join(dir, 'settings.json'), '{ not json')
    expect(loadSettings(dir, {})).toEqual({ dataRoot: defaultRoot, qemuPath: '', closeBehavior: 'ask' })
  })

  it('lets VMM_DATA_ROOT win over the file without changing the file', () => {
    saveSettings(dir, { dataRoot: join(dir, 'real'), qemuPath: '', closeBehavior: 'ask' })
    expect(loadSettings(dir, { VMM_DATA_ROOT: join(dir, 'temp') }).dataRoot).toBe(join(dir, 'temp'))
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).dataRoot).toBe(join(dir, 'real'))
  })
})

describe('findQemu', () => {
  const paths = dataPaths(join(dir, 'data'))

  it('uses the path from settings when it exists, and nothing else when it does not', () => {
    const exe = join(dir, 'qemu-system-x86_64.exe')
    writeFileSync(exe, '')
    expect(findQemu(paths, exe)).toBe(exe)
    // a set path that's gone means QEMU is missing, not "quietly use another one"
    expect(findQemu(paths, join(dir, 'gone', 'qemu-system-x86_64.exe'))).toBeNull()
  })

  // a folder with an empty qemu-system-x86_64.exe in it, existsSync is all findOnPath checks
  const qemuIn = (...parts: string[]) => {
    const d = join(dir, ...parts)
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'qemu-system-x86_64.exe'), '')
    return d
  }

  it('finds QEMU in the first PATH folder that has it', () => {
    const empty = join(dir, 'path-empty')
    mkdirSync(empty, { recursive: true })
    const first = qemuIn('path-a')
    qemuIn('path-b')
    const PATH = ['', empty, `"${first}"`, join(dir, 'path-b')].join(';')
    expect(findOnPath({ PATH })).toBe(join(first, 'qemu-system-x86_64.exe'))
    // Windows spells it Path, process.env doesn't care but a plain object does
    expect(findOnPath({ Path: first })).toBe(join(first, 'qemu-system-x86_64.exe'))
  })

  it('skips relative PATH entries and finds nothing on an empty PATH', () => {
    expect(findOnPath({ PATH: '.;qemu' })).toBeNull()
    expect(findOnPath({})).toBeNull()
  })

  it('follows a scoop shim to the real install', () => {
    const real = qemuIn('scoop', 'apps', 'qemu', 'current')
    const shims = qemuIn('scoop', 'shims')
    writeFileSync(join(shims, 'qemu-system-x86_64.shim'), `path = "${join(real, 'qemu-system-x86_64.exe')}"\r\n`)
    expect(findOnPath({ PATH: shims })).toBe(join(real, 'qemu-system-x86_64.exe'))
    // a shim pointing at something that's gone falls back to the shim itself
    writeFileSync(join(shims, 'qemu-system-x86_64.shim'), `path = "${join(dir, 'gone.exe')}"`)
    expect(findOnPath({ PATH: shims })).toBe(join(shims, 'qemu-system-x86_64.exe'))
  })

  it('prefers the data folder over PATH', () => {
    const data = dataPaths(join(dir, 'data-with-qemu'))
    qemuIn('data-with-qemu', 'qemu')
    const onPath = qemuIn('path-c')
    expect(findQemu(data, '', { PATH: onPath })).toBe(join(data.qemuDir, 'qemu-system-x86_64.exe'))
  })
})

describe('qemuShareFor', () => {
  it('uses share next to the exe, like the Windows installer', () => {
    const bin = join(dir, 'win-install')
    mkdirSync(join(bin, 'share'), { recursive: true })
    mkdirSync(join(dir, 'share', 'qemu'), { recursive: true }) // an unrelated folder one level up
    expect(qemuShareFor(join(bin, 'qemu-system-x86_64.exe'))).toBe(join(bin, 'share'))
  })

  it("finds MSYS2's share\\qemu one level up", () => {
    const prefix = join(dir, 'msys64', 'mingw64')
    mkdirSync(join(prefix, 'bin'), { recursive: true })
    mkdirSync(join(prefix, 'share', 'qemu'), { recursive: true })
    expect(qemuShareFor(join(prefix, 'bin', 'qemu-system-x86_64.exe'))).toBe(join(prefix, 'share', 'qemu'))
  })

  it('falls back to share next to the exe when neither exists', () => {
    const bin = join(dir, 'bare', 'bin')
    expect(qemuShareFor(join(bin, 'qemu-system-x86_64.exe'))).toBe(join(bin, 'share'))
  })
})

describe('checkDataRoot', () => {
  it('is happy with a folder it can create and write, and leaves no test file behind', () => {
    const root = join(dir, 'new', 'VMs')
    expect(checkDataRoot(root)).toBeNull()
    expect(readdirSync(root)).toEqual([])
  })

  it('says why when the folder cannot be made', () => {
    const file = join(dir, 'a-file')
    writeFileSync(file, '')
    expect(checkDataRoot(join(file, 'VMs'))).toMatch(/a-file/)
  })
})

describe('normalizeSettings paths', () => {
  it('treats a trailing backslash as the same folder', () => {
    expect(normalizeSettings({ dataRoot: join(dir, 'VMs') + '\\' }).dataRoot).toBe(join(dir, 'VMs'))
  })
})
