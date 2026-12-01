import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defaultConfig } from '@shared/config'
import { dataPaths } from '../src/main/paths'
import { deleteConfig, deleteLog, freeDiskPath, listConfigs, logFile, moveLog, saveConfig } from '../src/main/store'

describe('freeDiskPath', () => {
  const dir = join('C:', 'VMs', 'disks')
  const none = () => false

  it('names the disk after the VM when nothing is there', () => {
    expect(freeDiskPath(dir, 'Kali Linux', [], none)).toBe(join(dir, 'Kali Linux.qcow2'))
  })

  it('skips a disk file left behind by a removed VM', () => {
    const left = new Set([join(dir, 'Kali Linux.qcow2'), join(dir, 'Kali Linux (2).qcow2')])
    expect(freeDiskPath(dir, 'Kali Linux', [], (p) => left.has(p))).toBe(join(dir, 'Kali Linux (3).qcow2'))
  })

  it("skips the disk of another VM that hasn't been started yet, ignoring case", () => {
    // a VM made as "Kali Linux" and renamed before its first boot still points at that file
    const used = [join(dir, 'KALI LINUX.qcow2')]
    expect(freeDiskPath(dir, 'Kali Linux', used, none)).toBe(join(dir, 'Kali Linux (2).qcow2'))
  })
})

describe('logFile', () => {
  const logs = join('C:', 'VMs', 'logs')
  const vms = [defaultConfig('Kali Linux', join('C:', 'VMs', 'disks'))]

  it('is the log of a real VM', () => {
    expect(logFile(logs, vms, 'Kali Linux')).toBe(join(logs, 'Kali Linux.log'))
  })

  it('refuses names that are not a VM, including ones that leave the logs folder', () => {
    expect(() => logFile(logs, vms, 'Parrot')).toThrow(/No VM called/)
    expect(() => logFile(logs, vms, '..\\..\\Windows\\win')).toThrow(/No VM called/)
    expect(() => logFile(logs, vms, '../settings')).toThrow(/No VM called/)
  })
})

describe('moveLog and deleteLog', () => {
  let logs: string
  const log = (name: string) => join(logs, `${name}.log`)
  beforeEach(() => {
    logs = mkdtempSync(join(tmpdir(), 'vmm-logs-'))
  })
  afterEach(() => rmSync(logs, { recursive: true, force: true }))

  it('moves the log to the new name', () => {
    writeFileSync(log('Kali'), 'kali output')
    moveLog(logs, 'Kali', 'Kali Linux')
    expect(existsSync(log('Kali'))).toBe(false)
    expect(readFileSync(log('Kali Linux'), 'utf8')).toBe('kali output')
  })

  it('replaces a log a removed VM left under the new name', () => {
    writeFileSync(log('Kali'), 'kali output')
    writeFileSync(log('Parrot'), 'old parrot output')
    moveLog(logs, 'Kali', 'Parrot')
    expect(readFileSync(log('Parrot'), 'utf8')).toBe('kali output')
  })

  it('keeps the log on a case-only rename', () => {
    writeFileSync(log('kali'), 'kali output')
    moveLog(logs, 'kali', 'Kali')
    expect(readdirSync(logs)).toEqual(['Kali.log'])
  })

  it('does nothing for a VM that never ran', () => {
    moveLog(logs, 'Kali', 'Kali Linux')
    expect(readdirSync(logs)).toEqual([])
  })

  it('ignores names that are not VM names', () => {
    writeFileSync(log('Kali'), 'kali output')
    moveLog(logs, 'Kali', '..\\outside')
    deleteLog(logs, '..\\Kali')
    expect(readdirSync(logs)).toEqual(['Kali.log'])
  })

  it('deletes the log of a removed VM', () => {
    writeFileSync(log('Kali'), 'kali output')
    deleteLog(logs, 'Kali')
    deleteLog(logs, 'Never ran')
    expect(readdirSync(logs)).toEqual([])
  })
})

describe('saveConfig renames and deleteConfig', () => {
  let root: string
  const setup = () => {
    root = mkdtempSync(join(tmpdir(), 'vmm-store-'))
    const paths = dataPaths(root)
    mkdirSync(paths.vms, { recursive: true })
    return paths
  }
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('renames a VM', () => {
    const paths = setup()
    saveConfig(paths, defaultConfig('Kali', paths.disks))
    saveConfig(paths, defaultConfig('Kali Linux', paths.disks), 'Kali')
    expect(readdirSync(paths.vms)).toEqual(['Kali Linux.json'])
  })

  it('refuses a rename onto another VM', () => {
    const paths = setup()
    saveConfig(paths, defaultConfig('Kali', paths.disks))
    saveConfig(paths, defaultConfig('Parrot', paths.disks))
    expect(() => saveConfig(paths, defaultConfig('Parrot', paths.disks), 'Kali')).toThrow(/already exists/)
    expect(readdirSync(paths.vms).sort()).toEqual(['Kali.json', 'Parrot.json'])
  })

  it('refuses a new VM whose name is taken, ignoring case', () => {
    const paths = setup()
    saveConfig(paths, { ...defaultConfig('Kali', paths.disks), ramMB: 4096 })
    expect(() => saveConfig(paths, { ...defaultConfig('kali', paths.disks), ramMB: 1024 })).toThrow(/A VM called "kali" already exists/)
    expect(() => saveConfig(paths, defaultConfig('Kali', paths.disks))).toThrow(/already exists/)
    expect(listConfigs(paths).map((c) => [c.name, c.ramMB])).toEqual([['Kali', 4096]])
    // saving the VM itself (previousName = its own name) still works
    saveConfig(paths, { ...defaultConfig('Kali', paths.disks), ramMB: 2048 }, 'Kali')
    expect(listConfigs(paths)[0].ramMB).toBe(2048)
  })

  it('renames to the same name in different case without losing the config', () => {
    const paths = setup()
    saveConfig(paths, { ...defaultConfig('kali', paths.disks), ramMB: 2048 })
    saveConfig(paths, { ...defaultConfig('Kali', paths.disks), ramMB: 4096 }, 'kali')
    expect(readdirSync(paths.vms)).toEqual(['Kali.json'])
    expect(listConfigs(paths).map((c) => [c.name, c.ramMB])).toEqual([['Kali', 4096]])
  })

  it('refuses names that would leave the VMs folder', () => {
    const paths = setup()
    writeFileSync(join(root, 'outside.json'), '{}')
    expect(() => saveConfig(paths, defaultConfig('Kali', paths.disks), '..\\outside')).toThrow(/No VM called/)
    expect(() => deleteConfig(paths, '..\\outside')).toThrow(/No VM called/)
    expect(existsSync(join(root, 'outside.json'))).toBe(true)
  })
})
