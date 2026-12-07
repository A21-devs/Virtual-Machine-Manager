// Boots a real headless VM with no OS (it just sits in the BIOS) and drives it over QMP.
// Needs QEMU installed. Run with: npm run test:qemu
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { defaultConfig } from '@shared/config'
import type { VmRuntimeState } from '@shared/ipc'
import { dataPaths, findQemu } from '../../src/main/paths'
import { UsageSampler } from '../../src/main/usage'
import { isPortFree } from '../../src/main/ports'
import { VmRunner } from '../../src/main/vmRunner'

const freeTcpPort = () =>
  new Promise<number>((resolve) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as AddressInfo).port
      s.close(() => resolve(port))
    })
  })

const root = mkdtempSync(join(tmpdir(), 'vmm-it-'))
const paths = dataPaths(root)
// use the QEMU from the normal data folder if the temp one has none
const qemu = findQemu(paths) ?? findQemu(dataPaths())

const waitFor = (runner: VmRunner, name: string, status: VmRuntimeState['status'], ms = 15000) =>
  new Promise<void>((resolve, reject) => {
    if (runner.state(name).status === status) return resolve()
    const t = setTimeout(() => reject(new Error(`timed out waiting for ${status}`)), ms)
    const on = (s: VmRuntimeState) => {
      if (s.name === name && s.status === status) {
        clearTimeout(t)
        runner.off('state', on)
        resolve()
      }
    }
    runner.on('state', on)
  })

describe.skipIf(!qemu)('VmRunner with real QEMU', () => {
  const runner = new VmRunner(paths, () => qemu)
  const cfg = {
    ...defaultConfig('it vm with spaces', paths.disks),
    cpus: 1,
    ramMB: 256,
    diskSizeGB: 1,
    display: 'none' as const,
    usbTablet: false
  }

  afterAll(async () => {
    runner.killAll()
    await new Promise((r) => setTimeout(r, 2500))
    rmSync(root, { recursive: true, force: true })
  })

  it('starts, pauses, resumes and force-stops a VM', async () => {
    expect(runner.runningNames()).toEqual([])
    await runner.start(cfg)
    await waitFor(runner, cfg.name, 'running')
    expect(runner.state(cfg.name).pid).toBeGreaterThan(0)
    expect(runner.runningNames()).toEqual([cfg.name])

    await runner.pause(cfg.name)
    await waitFor(runner, cfg.name, 'paused')
    // the close prompt counts paused VMs as running too
    expect(runner.runningNames()).toEqual([cfg.name])

    await runner.resume(cfg.name)
    await waitFor(runner, cfg.name, 'running')

    const how = runner.waitForPowerOff(cfg.name, 10_000)
    runner.kill(cfg.name)
    await waitFor(runner, cfg.name, 'off')
    expect(runner.runningNames()).toEqual([])
    // QMP quit is a host request, not the guest turning itself off
    expect(await how).toBe('host')
    expect(await runner.waitForPowerOff(cfg.name, 1000)).toBe('host')
  })

  it('takes a PNG of the screen for the live preview, and null once it is off', async () => {
    expect(await runner.screenPng(cfg.name)).toBeNull()
    await runner.start(cfg)
    await waitFor(runner, cfg.name, 'running')
    const png = await runner.screenPng(cfg.name)
    expect(png?.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a') // PNG signature
    runner.kill(cfg.name)
    await waitFor(runner, cfg.name, 'off')
    expect(await runner.screenPng(cfg.name)).toBeNull()
  })

  it('opens forwarded ports on 127.0.0.1 and refuses to start when one is taken', async () => {
    const hostPort = await freeTcpPort()
    const withFwd = { ...cfg, forwards: [{ proto: 'tcp' as const, hostPort, guestPort: 22 }] }
    await runner.start(withFwd)
    await waitFor(runner, cfg.name, 'running')
    try {
      expect(await isPortFree(hostPort)).toBe(false) // QEMU is listening on it now
    } finally {
      runner.kill(cfg.name)
      await waitFor(runner, cfg.name, 'off')
    }

    const blocker = createServer()
    await new Promise<void>((r) => blocker.listen(hostPort, '127.0.0.1', () => r()))
    try {
      await expect(runner.start(withFwd)).rejects.toThrow(`TCP port ${hostPort}`)
      expect(runner.state(cfg.name).status).toBe('off')
    } finally {
      await new Promise((r) => blocker.close(r))
    }
  }, 30_000)

  it('names the running VM that already forwards a host port', async () => {
    const hostPort = await freeTcpPort()
    const fwd = [{ proto: 'tcp' as const, hostPort, guestPort: 22 }]
    const first = { ...cfg, forwards: fwd }
    const second = { ...cfg, name: 'it second vm', diskPath: join(paths.disks, 'it second vm.qcow2'), forwards: [{ ...fwd[0], guestPort: 80 }] }
    await runner.start(first)
    await waitFor(runner, first.name, 'running')
    try {
      expect(runner.forwardedBy({ proto: 'tcp', hostPort })).toBe(first.name)
      expect(runner.forwardedBy({ proto: 'udp', hostPort })).toBeNull()
      await expect(runner.start(second)).rejects.toThrow(`${first.name} is running and already forwards TCP port ${hostPort}`)
      expect(runner.state(second.name).status).toBe('off')
    } finally {
      runner.kill(first.name)
      await waitFor(runner, first.name, 'off')
    }
    expect(runner.forwardedBy({ proto: 'tcp', hostPort })).toBeNull()
  }, 30_000)

  it('measures the memory and CPU of a running VM', async () => {
    await runner.start(cfg)
    await waitFor(runner, cfg.name, 'running')
    const got: Record<string, { cpuPercent: number; memMB: number }>[] = []
    const sampler = new UsageSampler(() => runner.pids(), (u) => got.push(u))
    try {
      await sampler.tick()
      await new Promise((r) => setTimeout(r, 1000))
      await sampler.tick()
    } finally {
      sampler.stop()
      runner.kill(cfg.name)
      await waitFor(runner, cfg.name, 'off')
    }
    expect(got).toHaveLength(2)
    const u = got[1][cfg.name]
    expect(u.memMB).toBeGreaterThan(20) // QEMU itself, the 256 MB guest is mostly untouched in the BIOS
    expect(u.cpuPercent).toBeGreaterThanOrEqual(0)
    expect(u.cpuPercent).toBeLessThanOrEqual(100)
  }, 60_000)
})
