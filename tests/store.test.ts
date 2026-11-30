import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defaultConfig } from '@shared/config'
import { deleteLog, freeDiskPath, logFile, moveLog } from '../src/main/store'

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
