import { createSocket, type Socket } from 'node:dgram'
import { createServer, type AddressInfo } from 'node:net'
import { describe, expect, it } from 'vitest'
import { isPortFree } from '../src/main/vmRunner'

/** Binds a udp socket, rejecting with the bind's own error instead of leaving it unhandled. */
function bindUdp(port: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const sock = createSocket('udp4')
    sock.once('error', (err) => {
      sock.close()
      reject(err)
    })
    sock.bind(port, '127.0.0.1', () => resolve(sock))
  })
}

const closeUdp = (sock: Socket): Promise<void> => new Promise((r) => sock.close(() => r()))

describe('isPortFree', () => {
  it('sees a tcp port that is being listened on', async () => {
    const srv = createServer()
    await new Promise<void>((resolve, reject) => {
      srv.once('error', reject)
      srv.listen(0, '127.0.0.1', () => resolve())
    })
    const port = (srv.address() as AddressInfo).port
    try {
      expect(await isPortFree(port, 'tcp')).toBe(false)
    } finally {
      await new Promise((r) => srv.close(r))
    }
    expect(await isPortFree(port, 'tcp')).toBe(true)
  })

  it('sees a udp port that is bound', async () => {
    const sock = await bindUdp(0)
    const port = sock.address().port
    try {
      expect(await isPortFree(port, 'udp')).toBe(false)
    } finally {
      await closeUdp(sock)
    }
    expect(await isPortFree(port, 'udp')).toBe(true)
  })

  it('checks tcp and udp separately', async () => {
    // The OS only promises the udp port it hands out is free on udp. Another
    // program can hold the same number on tcp, so look for one where it doesn't.
    for (let attempt = 0; attempt < 20; attempt++) {
      const sock = await bindUdp(0)
      const port = sock.address().port
      try {
        if (await isPortFree(port, 'tcp')) return
      } finally {
        await closeUdp(sock)
      }
    }
    throw new Error('every bound udp port also read as taken on tcp')
  })
})
