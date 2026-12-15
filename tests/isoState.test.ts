import { describe, expect, it } from 'vitest'
import { isoState } from '../src/renderer/src/util'

const host = { isos: ['C:\\VMs\\ISOs\\kali.iso', 'D:\\Downloads\\debian.iso'], isosWriting: ['C:\\VMs\\ISOs\\parrot.iso'] }

describe('isoState', () => {
  it('is listed for an ISO in the list, in any case', () => {
    expect(isoState('C:\\VMs\\ISOs\\kali.iso', host)).toBe('listed')
    expect(isoState('c:\\vms\\isos\\KALI.iso', host)).toBe('listed')
    expect(isoState('D:\\Downloads\\debian.iso', host)).toBe('listed')
  })

  it('is copying for an ISO held back while it is still being written (#53)', () => {
    expect(isoState('C:\\VMs\\ISOs\\parrot.iso', host)).toBe('copying')
    expect(isoState('C:\\VMs\\ISOs\\PARROT.ISO', host)).toBe('copying')
  })

  it('is missing for anything else', () => {
    expect(isoState('C:\\VMs\\ISOs\\gone.iso', host)).toBe('missing')
  })
})
