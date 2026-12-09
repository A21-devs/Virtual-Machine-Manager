import { execFile } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { createServer } from 'node:net'
import type { PortState } from '@shared/ipc'

/** true when nothing has 127.0.0.1:port bound for that protocol, which is where port forwards bind */
export function isPortFree(port: number, proto: 'tcp' | 'udp' = 'tcp'): Promise<boolean> {
  return new Promise((resolve) => {
    if (proto === 'udp') {
      const sock = createSocket('udp4')
      sock.unref()
      sock.once('error', () => {
        sock.close()
        resolve(false)
      })
      sock.bind(port, '127.0.0.1', () => sock.close(() => resolve(true)))
      return
    }
    const srv = createServer()
    srv.unref()
    srv.once('error', () => resolve(false))
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)))
  })
}

/**
 * The port ranges in `netsh int ipv4 show excludedportrange` output. Only the number pairs are
 * read, the headings around them are translated on non-English Windows.
 */
export function parseExcludedRanges(text: string): [number, number][] {
  const ranges: [number, number][] = []
  for (const m of text.matchAll(/^\s*(\d+)\s+(\d+)\b/gm)) {
    const start = Number(m[1])
    const end = Number(m[2])
    if (start <= end && end <= 65535) ranges.push([start, end])
  }
  return ranges
}

/** how long one netsh answer is used. The ranges only change when WinNAT restarts or Windows does */
const RANGES_TTL_MS = 10_000
/** how long netsh gets before the answer is "no ranges" */
export const NETSH_TIMEOUT_MS = 5000
const rangesCache = new Map<'tcp' | 'udp', { at: number; ranges: Promise<[number, number][]> }>()

/**
 * Ports Windows keeps for itself, mostly in blocks of 100 for Hyper-V (which WHPX needs) and
 * WinNAT. Nothing listens on them, but nothing else can either. The blocks can move at every
 * restart. Empty when netsh can't be run.
 *
 * The port forward editor asks on every key press, for every forward, so one answer (or one
 * netsh still running) is shared for a few seconds instead of starting a netsh each time.
 */
export function windowsExcludedRanges(proto: 'tcp' | 'udp', now = Date.now()): Promise<[number, number][]> {
  const hit = rangesCache.get(proto)
  // a clock that went back counts as stale
  if (hit && now >= hit.at && now - hit.at < RANGES_TTL_MS) return hit.ranges
  const ranges = new Promise<[number, number][]>((resolve) => {
    execFile('netsh', ['int', 'ipv4', 'show', 'excludedportrange', `protocol=${proto}`], { windowsHide: true, timeout: NETSH_TIMEOUT_MS }, (err, stdout) =>
      resolve(err ? [] : parseExcludedRanges(stdout))
    )
  })
  rangesCache.set(proto, { at: now, ranges })
  return ranges
}

/** free, taken by a program, or reserved by Windows. Only asks netsh when the port isn't free */
export async function portState(port: number, proto: 'tcp' | 'udp', ranges: (proto: 'tcp' | 'udp') => Promise<[number, number][]> = windowsExcludedRanges): Promise<PortState> {
  if (await isPortFree(port, proto)) return 'free'
  const reserved = (await ranges(proto)).some(([a, b]) => port >= a && port <= b)
  return reserved ? 'reserved' : 'in-use'
}

/** the error at Power on when the port is taken by another VM of this app that is running */
export function portHeldBy(vm: string, port: number, proto: 'tcp' | 'udp', guestPort: number): string {
  return `${vm} is running and already forwards ${proto.toUpperCase()} port ${port}, so it can't be forwarded to guest port ${guestPort} as well. Power off ${vm} first, or pick another host port under Hardware > Port forwarding.`
}

/** why a port forward can't use its host port, for the error at Power on */
export function portProblem(state: Exclude<PortState, 'free'>, port: number, proto: 'tcp' | 'udp', guestPort: number): string {
  const p = `${proto.toUpperCase()} port ${port}`
  if (state === 'reserved') {
    return `${p} is reserved by Windows (Hyper-V keeps blocks of ports for itself), so it can't be forwarded to guest port ${guestPort}. Nothing is using it, but nothing can. Pick another host port under Hardware > Port forwarding. The reserved blocks can move when Windows restarts.`
  }
  return `${p} on this PC is already in use, so it can't be forwarded to guest port ${guestPort}. Pick another host port under Hardware > Port forwarding.`
}
