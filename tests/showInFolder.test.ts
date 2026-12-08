import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { showInFolderError } from '../src/main/paths'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vmm-show-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('showInFolderError', () => {
  it('allows an existing file anywhere under the data folder', () => {
    const root = join(dir, 'VMs')
    mkdirSync(join(root, 'disks'), { recursive: true })
    writeFileSync(join(root, 'disks', 'kali.base-x.qcow2'), '')
    expect(showInFolderError(join(root, 'disks', 'kali.base-x.qcow2'), [root], [])).toBeNull()
  })

  it("allows a file right next to a VM's disk, but not below that folder", () => {
    const other = join(dir, 'D-drive')
    mkdirSync(join(other, 'deeper'), { recursive: true })
    writeFileSync(join(other, 'kali.base-x.qcow2'), '')
    writeFileSync(join(other, 'deeper', 'secret.txt'), '')
    expect(showInFolderError(join(other, 'kali.base-x.qcow2'), [], [other])).toBeNull()
    expect(showInFolderError(join(other, 'deeper', 'secret.txt'), [], [other])).toMatch(/isn't in a folder the app uses/)
  })

  it('ignores case like Windows does', () => {
    const root = join(dir, 'VMs')
    mkdirSync(root)
    writeFileSync(join(root, 'a.qcow2'), '')
    expect(showInFolderError(join(root, 'A.QCOW2'), [root.toUpperCase()], [])).toBeNull()
  })

  it('refuses paths outside, the folder itself, a way out with .., and non-paths', () => {
    const root = join(dir, 'VMs')
    mkdirSync(root)
    writeFileSync(join(dir, 'outside.txt'), '')
    expect(showInFolderError(join(dir, 'outside.txt'), [root], [])).toMatch(/isn't in a folder/)
    expect(showInFolderError(join(root, '..', 'outside.txt'), [root], [])).toMatch(/isn't in a folder/)
    expect(showInFolderError(root, [root], [])).toMatch(/isn't in a folder/)
    expect(showInFolderError('relative.txt', [root], [])).toBe('Not a file path')
    expect(showInFolderError(42, [root], [])).toBe('Not a file path')
  })

  it('says when the file has gone', () => {
    const root = join(dir, 'VMs')
    mkdirSync(root)
    expect(showInFolderError(join(root, 'gone.qcow2'), [root], [])).toMatch(/isn't there any more/)
  })
})
