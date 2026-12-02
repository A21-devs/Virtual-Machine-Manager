import { createSocket } from 'node:dgram'
import { createServer, type AddressInfo } from 'node:net'
import { describe, expect, it } from 'vitest'
import { isPortFree } from '../src/main/vmRunner'

describe('isPortFree', () => {
  it('sees a tcp port that is being listened on', async () => {
    const srv = createServer()
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
    const port = (srv.address() as AddressInfo).port
    try {
      expect(await isPortFree(port, 'tcp')).toBe(false)
    } finally {
      await new Promise((r) => srv.close(r))
    }
    expect(await isPortFree(port, 'tcp')).toBe(true)
  })

  it('sees a udp port that is bound', async () => {
    const sock = createSocket('udp4')
    await new Promise<void>((r) => sock.bind(0, '127.0.0.1', () => r()))
    const port = sock.address().port
    try {
      expect(await isPortFree(port, 'udp')).toBe(false)
    } finally {
      await new Promise<void>((r) => sock.close(() => r()))
    }
    expect(await isPortFree(port, 'udp')).toBe(true)
  })

  it('checks tcp and udp separately', async () => {
    // The OS only promises the udp port it hands out is free on udp. Another
    // program can hold the same number on tcp, so look for one where it doesn't.
    for (let attempt = 0; attempt < 20; attempt++) {
      const sock = createSocket('udp4')
      await new Promise<void>((r) => sock.bind(0, '127.0.0.1', () => r()))
      const port = sock.address().port
      try {
        if (await isPortFree(port, 'tcp')) return
      } finally {
        await new Promise<void>((r) => sock.close(() => r()))
      }
    }
    throw new Error('every bound udp port also read as taken on tcp')
  })
})
