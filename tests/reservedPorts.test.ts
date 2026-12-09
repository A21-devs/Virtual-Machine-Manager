import { createServer, type AddressInfo, type Server } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { NETSH_TIMEOUT_MS, parseExcludedRanges, portHeldBy, portProblem, portState, windowsExcludedRanges } from '../src/main/ports'

const NETSH = `
Protocol tcp Port Exclusion Ranges

Start Port    End Port
----------    --------
      5357        5357
     49733       49832
     50000       50059     *

* - Administered port exclusions.
`

describe('parseExcludedRanges', () => {
  it('reads every range, administered ones included', () => {
    expect(parseExcludedRanges(NETSH)).toEqual([
      [5357, 5357],
      [49733, 49832],
      [50000, 50059]
    ])
  })

  it('only looks at the numbers, so translated headings and CRLF are fine', () => {
    const de = 'Protokoll tcp Portausschlussbereiche\r\n\r\nStartport    Endport\r\n----------    --------\r\n     50581       50680\r\n'
    expect(parseExcludedRanges(de)).toEqual([[50581, 50680]])
  })

  it('returns nothing for empty or odd output', () => {
    expect(parseExcludedRanges('')).toEqual([])
    expect(parseExcludedRanges('  70000  70010\n  9 3\n')).toEqual([])
  })
})

describe('windowsExcludedRanges', () => {
  // windowsExcludedRanges gives netsh NETSH_TIMEOUT_MS and then answers with no ranges.
  // The test needs more than that itself, or a slow netsh on a cold runner times out the test
  // at the same moment the function would have fallen back (#201).
  it('asks netsh and gets back valid ranges (or none)', { timeout: NETSH_TIMEOUT_MS * 3 }, async () => {
    const ranges = await windowsExcludedRanges('tcp')
    for (const [a, b] of ranges) {
      expect(a).toBeLessThanOrEqual(b)
      expect(b).toBeLessThanOrEqual(65535)
    }
  })

  it('shares one answer for a few seconds, per protocol', () => {
    const t = Date.now() + 60_000 // past anything cached by the test above
    const first = windowsExcludedRanges('tcp', t)
    expect(windowsExcludedRanges('tcp', t + 9_000)).toBe(first)
    expect(windowsExcludedRanges('udp', t + 9_000)).not.toBe(first)
    expect(windowsExcludedRanges('tcp', t + 10_000)).not.toBe(first)
  })
})

describe('portState', () => {
  let srv: Server
  let port: number
  beforeAll(async () => {
    srv = createServer()
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
    port = (srv.address() as AddressInfo).port
  })
  afterAll(() => new Promise<void>((r) => srv.close(() => r())))

  it("says reserved when a port can't be bound and Windows keeps it", async () => {
    expect(await portState(port, 'tcp', async () => [[port - 1, port + 1]])).toBe('reserved')
  })

  it('says in use when it is outside every reserved range', async () => {
    expect(await portState(port, 'tcp', async () => [[1, 2]])).toBe('in-use')
    // netsh missing or failing reads as no ranges, the old message
    expect(await portState(port, 'tcp', async () => [])).toBe('in-use')
  })

  it("doesn't ask netsh about a free port", async () => {
    const free = await new Promise<number>((r) => {
      const s = createServer().listen(0, '127.0.0.1', () => {
        const p = (s.address() as AddressInfo).port
        s.close(() => r(p))
      })
    })
    let asked = false
    const state = await portState(free, 'tcp', async () => {
      asked = true
      return []
    })
    expect(state).toBe('free')
    expect(asked).toBe(false)
  })
})

describe('portProblem', () => {
  it('tells a reserved port apart from one a program has', () => {
    expect(portProblem('reserved', 50010, 'tcp', 22)).toMatch(/^TCP port 50010 is reserved by Windows .* guest port 22\. Nothing is using it/)
    expect(portProblem('in-use', 2222, 'udp', 22)).toBe(
      "UDP port 2222 on this PC is already in use, so it can't be forwarded to guest port 22. Pick another host port under Hardware > Port forwarding."
    )
  })
})

describe('portHeldBy', () => {
  it('names the running VM and what to do about it', () => {
    expect(portHeldBy('Kali', 2222, 'tcp', 22)).toBe(
      "Kali is running and already forwards TCP port 2222, so it can't be forwarded to guest port 22 as well. Power off Kali first, or pick another host port under Hardware > Port forwarding."
    )
  })
})
