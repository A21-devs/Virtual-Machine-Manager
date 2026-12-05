import { createSocket, type Socket } from 'node:dgram'
import { createServer, type AddressInfo } from 'node:net'
import { describe, expect, it } from 'vitest'
import { isPortFree } from '../src/main/vmRunner'

/** Binds a udp socket, rejecting with the bind's own error instead of leaving it unhandled. */
function bindUdp(port: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const sock = createSocket('udp4')
    const onError = (err: Error): void => {
      sock.close()
      reject(err)
    }
    sock.once('error', onError)
    sock.bind(port, '127.0.0.1', () => {
      // only the bind's own error is ours to handle, later ones should fail the test
      sock.off('error', onError)
      resolve(sock)
    })
  })
}

/** A port the OS says is free on tcp right now: listen on 0, read it back, close. */
function freeTcpPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as AddressInfo).port
      srv.close(() => resolve(port))
    })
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
    // Start from a port that is free on tcp and hold it on udp. Going the other
    // way (bind udp to 0, hope it is free on tcp) fails in runs: Windows hands
    // out udp ports in order, and Hyper-V reserves blocks of 100 tcp ports, so
    // every attempt can land inside one reserved block.
    for (let attempt = 0; attempt < 20; attempt++) {
      const port = await freeTcpPort()
      const sock = await bindUdp(port).catch(() => null) // taken on udp, try another
      if (!sock) continue
      try {
        expect(await isPortFree(port, 'udp')).toBe(false)
        // a tcp listener can still take it in between, so only a free reading counts
        if (await isPortFree(port, 'tcp')) return
      } finally {
        await closeUdp(sock)
      }
    }
    throw new Error('no port could be held on udp while free on tcp')
  })
})
