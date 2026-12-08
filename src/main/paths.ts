import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { execFile } from 'node:child_process'

export interface DataPaths {
  root: string
  vms: string
  disks: string
  isos: string
  logs: string
  qemuDir: string
  /** profile labels, notes and screenshots, one folder per VM */
  profiles: string
}

export function dataPaths(root = join(homedir(), 'VMs')): DataPaths {
  const p = {
    root,
    vms: join(root, 'vms'),
    disks: join(root, 'disks'),
    isos: join(root, 'ISOs'),
    logs: join(root, 'logs'),
    qemuDir: join(root, 'qemu'),
    profiles: join(root, 'profiles')
  }
  for (const d of [p.root, p.vms, p.disks, p.isos, p.logs, p.profiles]) {
    if (!existsSync(d)) mkdirSync(d, { recursive: true })
  }
  return p
}

const QEMU_EXE = 'qemu-system-x86_64.exe'

/**
 * The path from settings if one is set (null if it's gone), otherwise the data folder's
 * qemu folder, then the normal install location, then the folders on PATH (scoop, MSYS2,
 * a custom install folder added to PATH). env is only passed in by tests.
 */
export function findQemu(paths: DataPaths, override = '', env: NodeJS.ProcessEnv = process.env): string | null {
  if (override) return existsSync(override) ? override : null
  const candidates = [join(paths.qemuDir, QEMU_EXE), `C:\\Program Files\\qemu\\${QEMU_EXE}`]
  for (const c of candidates) if (existsSync(c)) return c
  return findOnPath(env)
}

/** qemu-system-x86_64.exe in the first PATH folder that has it, with scoop's shim resolved */
export function findOnPath(env: NodeJS.ProcessEnv): string | null {
  // process.env ignores case on Windows, a plain object passed in doesn't
  const path = env.PATH ?? env.Path ?? ''
  for (const raw of path.split(';')) {
    const dir = raw.trim().replace(/^"(.*)"$/, '$1')
    // a relative entry (like .) would depend on the app's working folder, skip it
    if (!dir || !isAbsolute(dir)) continue
    const exe = join(dir, QEMU_EXE)
    if (existsSync(exe)) return scoopTarget(exe) ?? exe
  }
  return null
}

/**
 * scoop puts a small launcher in its shims folder, with the real path in a .shim file next to
 * it. The real folder is the one with qemu-img.exe and share\ (UEFI firmware), so use that.
 */
function scoopTarget(exe: string): string | null {
  try {
    const shim = readFileSync(exe.replace(/\.exe$/i, '.shim'), 'utf8')
    const m = /^path\s*=\s*"?([^"\r\n]+?)"?\s*$/m.exec(shim)
    return m && isAbsolute(m[1]) && existsSync(m[1]) ? m[1] : null
  } catch {
    return null
  }
}

export const qemuImgFor = (qemu: string) => join(dirname(qemu), 'qemu-img.exe')
/**
 * QEMU's data folder (UEFI firmware). The Windows installer and scoop keep it in share\ next to
 * the exe, MSYS2 in ..\share\qemu (mingw64\bin -> mingw64\share\qemu).
 */
export function qemuShareFor(qemu: string): string {
  const beside = join(dirname(qemu), 'share')
  const msys = join(dirname(qemu), '..', 'share', 'qemu')
  return !existsSync(beside) && existsSync(msys) ? msys : beside
}

// per path: Settings can point at a different QEMU while the app runs
const versionCache = new Map<string, string>()

export function qemuVersion(qemu: string): Promise<string | null> {
  if (versionCache.has(qemu)) return Promise.resolve(versionCache.get(qemu) ?? null)
  return new Promise((resolve) => {
    execFile(qemu, ['--version'], { timeout: 5000, windowsHide: true }, (_err, stdout) => {
      const m = /version\s+([\d.]+)/i.exec(String(stdout))
      const v = m ? m[1] : null
      if (v) versionCache.set(qemu, v) // a failed run (timeout) is tried again next time
      resolve(v)
    })
  })
}

const accelCache = new Map<string, 'whpx' | 'tcg'>()

/** Asks QEMU which accelerators it supports. Cached per QEMU, it doesn't change while the app runs. */
export function detectAccel(qemu: string): Promise<'whpx' | 'tcg'> {
  const known = accelCache.get(qemu)
  if (known) return Promise.resolve(known)
  return new Promise((resolve) => {
    execFile(qemu, ['-accel', 'help'], { timeout: 5000, windowsHide: true }, (_err, stdout) => {
      const a = /whpx/i.test(String(stdout)) ? 'whpx' : 'tcg'
      accelCache.set(qemu, a)
      resolve(a)
    })
  })
}

/**
 * Why Explorer shouldn't be opened on `file`, or null. Allowed: an existing file anywhere under
 * one of `trees` (the data folder), or directly in one of `folders` (a VM's disk folder, which
 * can be a drive's root, so not below it). Windows paths ignore case.
 */
export function showInFolderError(file: unknown, trees: string[], folders: string[]): string | null {
  if (typeof file !== 'string' || !isAbsolute(file)) return 'Not a file path'
  const full = resolve(file).toLowerCase()
  const under = (dir: string) => {
    const rel = relative(resolve(dir).toLowerCase(), full)
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
  }
  const inTree = trees.some(under)
  const inFolder = folders.some((d) => dirname(full) === resolve(d).toLowerCase())
  if (!inTree && !inFolder) return "That file isn't in a folder the app uses"
  if (!existsSync(file)) return `${file} isn't there any more`
  return null
}
