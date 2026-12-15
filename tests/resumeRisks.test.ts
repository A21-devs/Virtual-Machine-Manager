import { describe, expect, it } from 'vitest'
import { defaultConfig } from '@shared/config'
import { andList, resumeRisks } from '../src/renderer/src/util'

const vm = defaultConfig('Windows 11', 'C:\\VMs\\disks')

describe('resumeRisks', () => {
  it('is empty when nothing a resume notices changed', () => {
    expect(resumeRisks(vm, vm)).toEqual([])
    expect(resumeRisks(vm, { ...vm, name: 'Win', iso: 'C:\\x.iso', autostart: true, forwards: [{ proto: 'tcp', hostPort: 2222, guestPort: 22 }] })).toEqual([])
  })

  it('names each risky change, in form order', () => {
    expect(resumeRisks(vm, { ...vm, ramMB: vm.ramMB * 2, cpus: vm.cpus + 1 })).toEqual(['processor cores', 'memory'])
    expect(resumeRisks(vm, { ...vm, diskBus: 'ide', firmware: 'uefi', video: 'std' })).toEqual(['disk controller', 'firmware', 'display adapter'])
  })

  it('counts unplugging the network and changing the card as the same thing', () => {
    expect(resumeRisks(vm, { ...vm, network: 'none' })).toEqual(['network card'])
    expect(resumeRisks(vm, { ...vm, nic: 'e1000' })).toEqual(['network card'])
    expect(resumeRisks(vm, { ...vm, network: 'none', nic: 'e1000' })).toEqual(['network card'])
  })
})

describe('andList', () => {
  it('joins like a sentence', () => {
    expect(andList([])).toBe('')
    expect(andList(['memory'])).toBe('memory')
    expect(andList(['memory', 'firmware'])).toBe('memory and firmware')
    expect(andList(['a', 'b', 'c'])).toBe('a, b and c')
  })
})
