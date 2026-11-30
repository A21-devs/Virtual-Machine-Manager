import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { defaultConfig } from '@shared/config'
import { freeDiskPath, logFile } from '../src/main/store'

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
