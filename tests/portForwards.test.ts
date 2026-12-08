import { describe, expect, it } from 'vitest'
import type { PortForward } from '@shared/config'
import type { VmStatus } from '@shared/ipc'
import { PRESET_TRIES, forwardError, holderText, presetPort, sharedText } from '../src/renderer/src/components/PortForwards'

const tcp = (hostPort: number, guestPort = 22): PortForward => ({ proto: 'tcp', hostPort, guestPort })

describe('forwardError', () => {
  it('accepts a normal list', () => {
    const list = [tcp(2222), { proto: 'udp' as const, hostPort: 2222, guestPort: 53 }]
    expect(forwardError(list, 0)).toBeNull()
    expect(forwardError(list, 1)).toBeNull() // same number, other protocol
  })

  it('flags empty and out of range ports', () => {
    expect(forwardError([tcp(Number.NaN)], 0)).toMatch(/1 to 65535/)
    expect(forwardError([tcp(70000)], 0)).toMatch(/1 to 65535/)
    expect(forwardError([tcp(2222, 0)], 0)).toMatch(/1 to 65535/)
  })

  it('flags the second use of a host port, not the first', () => {
    const list = [tcp(2222), tcp(2222, 23)]
    expect(forwardError(list, 0)).toBeNull()
    expect(forwardError(list, 1)).toBe('TCP 2222 is used twice')
  })
})

describe('sharedText', () => {
  const vm = (name: string, ...forwards: PortForward[]) => ({ name, forwards })

  it('is null when no other VM forwards the same host port', () => {
    expect(sharedText(tcp(2222), [])).toBeNull()
    expect(sharedText(tcp(2222), [vm('Kali', tcp(2223))])).toBeNull()
    // same number on the other protocol doesn't clash
    expect(sharedText(tcp(2222), [vm('Kali', { proto: 'udp', hostPort: 2222, guestPort: 22 })])).toBeNull()
  })

  it('names one or two VMs', () => {
    expect(sharedText(tcp(2222), [vm('Kali', tcp(2222))])).toBe('Kali also uses TCP 2222')
    expect(sharedText(tcp(2222), [vm('Kali', tcp(2222)), vm('Ubuntu', tcp(2222, 2222))])).toBe('Kali and Ubuntu also use TCP 2222')
  })

  it('counts the rest when there are more', () => {
    const others = ['A', 'B', 'C', 'D'].map((n) => vm(n, tcp(8080, 80)))
    expect(sharedText(tcp(8080, 80), others)).toBe('A and 3 other VMs also use TCP 8080')
  })
})

describe('holderText', () => {
  const vm = (name: string, status: VmStatus, ...forwards: PortForward[]) => ({ name, status, forwards })

  it('names a running VM that forwards the same host port', () => {
    expect(holderText(tcp(2222), [vm('Ubuntu', 'off', tcp(2222)), vm('Kali', 'running', tcp(2222, 23))])).toBe('Kali is running and has this port')
  })

  it('is null when the VMs with that port are off', () => {
    expect(holderText(tcp(2222), [vm('Kali', 'off', tcp(2222))])).toBeNull()
    expect(holderText(tcp(2222), [{ name: 'Kali', forwards: [tcp(2222)] }])).toBeNull()
  })

  it('only matches the same protocol and host port', () => {
    expect(holderText(tcp(2222), [vm('Kali', 'running', tcp(2223))])).toBeNull()
    expect(holderText(tcp(2222), [vm('Kali', 'running', { proto: 'udp', hostPort: 2222, guestPort: 22 })])).toBeNull()
    // the guest port doesn't matter, the host port is what's bound on this PC
    expect(holderText(tcp(2222, 80), [vm('Kali', 'paused', tcp(2222, 22))])).toBe('Kali is running and has this port')
  })
})

describe('presetPort', () => {
  const vm = (name: string, ...forwards: PortForward[]) => ({ name, forwards })
  const taken = (...ports: number[]) => async (p: number) => (ports.includes(p) ? ('in-use' as const) : ('free' as const))

  it('keeps the preset port when nothing has it', async () => {
    expect(await presetPort(tcp(3389, 3389), [], [], taken())).toBe(3389)
  })

  it('moves past a port taken on the PC, like 3389 with Remote Desktop on', async () => {
    expect(await presetPort(tcp(3389, 3389), [], [], taken(3389))).toBe(3390)
  })

  it('moves past reserved ports too', async () => {
    const reserved = async (p: number) => (p >= 50000 && p <= 50003 ? ('reserved' as const) : ('free' as const))
    expect(await presetPort(tcp(50000), [], [], reserved)).toBe(50004)
  })

  it("skips this VM's and other VMs' ports without asking the PC about them", async () => {
    const asked: number[] = []
    const state = async (p: number) => {
      asked.push(p)
      return 'free' as const
    }
    expect(await presetPort(tcp(2222), [tcp(2222)], [vm('Kali', tcp(2223))], state)).toBe(2224)
    expect(asked).toEqual([2224])
  })

  it('only counts ports on the same protocol', async () => {
    const udp = { proto: 'udp' as const, hostPort: 2222, guestPort: 22 }
    expect(await presetPort(tcp(2222), [udp], [vm('Kali', udp)], taken())).toBe(2222)
  })

  it('without the PC check, only skips ports VMs use', async () => {
    expect(await presetPort(tcp(3389, 3389), [], [vm('Win', tcp(3389, 3389))], null)).toBe(3390)
  })

  it(`gives up asking after ${PRESET_TRIES} taken ports and takes the first one no VM uses`, async () => {
    let calls = 0
    const allTaken = async () => {
      calls++
      return 'in-use' as const
    }
    expect(await presetPort(tcp(8080, 80), [tcp(8080, 80)], [], allTaken)).toBe(8081)
    expect(calls).toBe(PRESET_TRIES)
  })

  it('takes the port when the check itself fails', async () => {
    expect(await presetPort(tcp(2222), [], [], () => Promise.reject(new Error('ipc')))).toBe(2222)
  })
})
