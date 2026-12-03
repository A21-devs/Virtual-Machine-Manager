import { describe, expect, it } from 'vitest'
import { withSnapshot } from '../src/renderer/src/util'

describe('applying the vmWork() answer', () => {
  it('takes the snapshot when no event came in first', () => {
    expect(withSnapshot({}, { Kali: 'launching' }, new Set())).toEqual({ Kali: 'launching' })
  })

  it('keeps a work end an event reported before the answer arrived', () => {
    // the launch ended (event, removed from the map) but the older answer still has it
    expect(withSnapshot({}, { Kali: 'launching' }, new Set(['Kali']))).toEqual({})
  })

  it('keeps newer work from an event and fills in the other VMs', () => {
    const cur = { Kali: 'removing' }
    expect(withSnapshot(cur, { Kali: 'launching', Parrot: 'compacting' }, new Set(['Kali']))).toEqual({ Kali: 'removing', Parrot: 'compacting' })
  })
})
