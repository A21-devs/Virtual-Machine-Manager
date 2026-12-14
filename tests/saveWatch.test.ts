import { describe, expect, it } from 'vitest'
import { HIBERNATE_LATE_MS, HIBERNATE_WAIT_MS, type HibernateEnd } from '@shared/ipc'
import type { ExitKind } from '../src/main/vmRunner'
import { watchHibernate } from '../src/main/saveWatch'

/** answers each waitForPowerOff with the next of `hows` */
const runner = (hows: (ExitKind | 'timeout')[], shutDown = false) => {
  const asked: number[] = []
  const since: number[] = []
  return {
    asked,
    since,
    waitForPowerOff: async (_name: string, timeoutMs: number) => {
      asked.push(timeoutMs)
      const how = hows.shift()
      if (!how) throw new Error('asked more often than expected')
      return how
    },
    shutDownSince: (_name: string, t: number) => {
      since.push(t)
      return shutDown
    }
  }
}

async function watch(r: ReturnType<typeof runner>, current?: () => boolean): Promise<HibernateEnd[]> {
  const ends: HibernateEnd[] = []
  await watchHibernate(r, 'Kali', (e) => ends.push(e), { current })
  return ends
}

describe('watchHibernate', () => {
  it.each(['guest', 'host'] as const)('reports a %s end once and stops watching', async (how) => {
    const r = runner([how])
    expect(await watch(r)).toEqual([{ name: 'Kali', how }])
    expect(r.asked).toEqual([HIBERNATE_WAIT_MS])
  })

  it('after a timeout, says so when the guest finishes saving late', async () => {
    const before = Date.now()
    const r = runner(['timeout', 'guest'])
    expect(await watch(r)).toEqual([
      { name: 'Kali', how: 'timeout' },
      { name: 'Kali', how: 'late' }
    ])
    expect(r.asked).toEqual([HIBERNATE_WAIT_MS, HIBERNATE_LATE_MS])
    // Shut down counts from when the save started, not from the timeout
    expect(r.since[0]).toBeGreaterThanOrEqual(before)
    expect(r.since[0]).toBeLessThanOrEqual(Date.now())
  })

  it('says nothing more when it is still running, or forced off, after the timeout', async () => {
    expect(await watch(runner(['timeout', 'timeout']))).toEqual([{ name: 'Kali', how: 'timeout' }])
    expect(await watch(runner(['timeout', 'host']))).toEqual([{ name: 'Kali', how: 'timeout' }])
  })

  it('says nothing more when Shut down was pressed', async () => {
    expect(await watch(runner(['timeout', 'guest'], true))).toEqual([{ name: 'Kali', how: 'timeout' }])
  })

  it('leaves the late finish to a newer save', async () => {
    let current = true
    const r = runner(['timeout', 'guest'])
    const ends: HibernateEnd[] = []
    await watchHibernate(
      { ...r, waitForPowerOff: async (n, t) => {
        const how = await r.waitForPowerOff(n, t)
        // a new Save state started while the late watch was waiting
        if (how === 'guest') current = false
        return how
      } },
      'Kali',
      (e) => ends.push(e),
      { current: () => current }
    )
    expect(ends).toEqual([{ name: 'Kali', how: 'timeout' }])
  })

  it('reports the first end only after the VM went away', async () => {
    let off: (how: ExitKind) => void = () => {}
    const ends: HibernateEnd[] = []
    const watching = watchHibernate(
      { waitForPowerOff: () => new Promise((r) => (off = r)), shutDownSince: () => false },
      'Kali',
      (e) => ends.push(e),
      { timeoutMs: 1000 }
    )
    await Promise.resolve()
    expect(ends).toEqual([])
    off('host')
    await watching
    expect(ends).toEqual([{ name: 'Kali', how: 'host' }])
  })
})
