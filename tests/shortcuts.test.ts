import { describe, expect, it } from 'vitest'
import { filterVms } from '../src/renderer/src/util'

const vms = [{ name: 'Kali' }, { name: 'Ubuntu Server' }, { name: 'kali-2' }, { name: 'Windows 11' }]

describe('filterVms', () => {
  it('matches anywhere in the name, ignoring case and spaces around the text', () => {
    expect(filterVms(vms, ' KALI ').map((v) => v.name)).toEqual(['Kali', 'kali-2'])
    expect(filterVms(vms, 'server').map((v) => v.name)).toEqual(['Ubuntu Server'])
  })

  it('keeps the library order, and everything for an empty filter', () => {
    expect(filterVms(vms, '')).toBe(vms)
    expect(filterVms(vms, '   ')).toBe(vms)
    expect(filterVms(vms, 'i').map((v) => v.name)).toEqual(['Kali', 'kali-2', 'Windows 11'])
  })
})

