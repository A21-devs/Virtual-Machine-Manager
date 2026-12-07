import { describe, expect, it } from 'vitest'
import type { PortForward } from '@shared/config'
import { forwardError, sharedText } from '../src/renderer/src/components/PortForwards'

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
