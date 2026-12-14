import { describe, expect, it } from 'vitest'
import type { HibernateEnd } from '@shared/ipc'
import type { ExitKind } from '../src/main/vmRunner'
import { TOOLBAR_SAVE_TIMEOUT_MS, watchHibernate } from '../src/main/saveWatch'

const runner = (how: ExitKind | 'timeout') => {
  const asked: number[] = []
  return {
    asked,
    waitForPowerOff: async (_name: string, timeoutMs: number) => {
      asked.push(timeoutMs)
      return how
    }
  }
}

describe('watchHibernate', () => {
  it.each(['guest', 'host', 'timeout'] as const)('reports a %s end for the VM it watched', async (how) => {
    const r = runner(how)
    const ends: HibernateEnd[] = []
    await watchHibernate(r, 'Kali', (e) => ends.push(e))
    expect(ends).toEqual([{ name: 'Kali', how }])
    expect(r.asked).toEqual([TOOLBAR_SAVE_TIMEOUT_MS])
  })

  it('reports once, only after the VM went away', async () => {
    let off: (how: ExitKind) => void = () => {}
    const ends: HibernateEnd[] = []
    const watching = watchHibernate({ waitForPowerOff: () => new Promise((r) => (off = r)) }, 'Kali', (e) => ends.push(e), 1000)
    await Promise.resolve()
    expect(ends).toEqual([])
    off('host')
    await watching
    expect(ends).toEqual([{ name: 'Kali', how: 'host' }])
  })
})
