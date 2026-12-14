import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { COPY_HEADROOM, needRoom, needSaveRoom, pendingOn, driveOf, trackCopy } from '../src/main/space'

const GB = 1024 ** 3
const MB = 1024 ** 2

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vmm-copyspace-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** a copy that runs until release() is called */
function held(target: string, size: number) {
  let release: () => void = () => {}
  const done = trackCopy(target, size, () => new Promise<void>((r) => (release = r)))
  return { done, release: () => release() }
}

describe('free space with other copies running', () => {
  it('a compact does not count space a full clone on the same drive still needs', async () => {
    const clone = held(join(dir, 'b.qcow2.vmm-clone'), 20 * GB)
    try {
      // 30 GB free: either fits alone, not both
      expect(() => needRoom('Compacting', 20 * GB, join(dir, 'a.qcow2.compact'), () => 30 * GB)).toThrow(
        /Compacting needs about 21 GB free on .*, there's 10 GB\. Another copy is still running there\. Wait for it, or free up some space\./
      )
    } finally {
      clone.release()
      await clone.done
    }
    expect(() => needRoom('Compacting', 20 * GB, join(dir, 'a.qcow2.compact'), () => 30 * GB)).not.toThrow()
  })

  it('only counts what a copy has not written yet', async () => {
    const part = join(dir, 'b.qcow2.vmm-clone')
    const clone = held(part, 10 * MB)
    try {
      writeFileSync(part, Buffer.alloc(6 * MB))
      expect(pendingOn(driveOf(dir))).toBe(4 * MB)
      expect(() => needRoom('Compacting', MB, join(dir, 'a.compact'), () => 5 * MB + COPY_HEADROOM)).not.toThrow()
      expect(() => needRoom('Compacting', MB, join(dir, 'a.compact'), () => 5 * MB + COPY_HEADROOM - 1)).toThrow(/Another copy/)
    } finally {
      clone.release()
      await clone.done
    }
  })

  it('does not count the caller against itself', async () => {
    const tmp = join(dir, 'a.compact')
    const c = held(tmp, 20 * GB)
    try {
      expect(pendingOn(driveOf(dir), tmp.toUpperCase())).toBe(0)
    } finally {
      c.release()
      await c.done
    }
  })

  it('leaves the list once the copy fails, and passes the error on', async () => {
    const failed = trackCopy(join(dir, 'x'), 20 * GB, () => Promise.reject(new Error('qemu-img write error')))
    await expect(failed).rejects.toThrow('qemu-img write error')
    expect(pendingOn(driveOf(dir))).toBe(0)
    // a throw before the promise exists counts the same
    await expect(trackCopy(join(dir, 'y'), GB, () => { throw new Error('bad') })).rejects.toThrow('bad')
    expect(pendingOn(driveOf(dir))).toBe(0)
  })

  it('a save of the running session leaves room for a running clone', async () => {
    const clone = held(join(dir, 'b.qcow2.vmm-clone'), 20 * GB)
    const cfg = { diskPath: join(dir, 'a.qcow2'), ramMB: 4096 }
    try {
      // 2 GB for the save plus headroom fits in 22 GB, not once the clone's 20 GB are taken out
      expect(() => needSaveRoom(cfg, () => 22 * GB)).toThrow(/Saving the running session needs/)
    } finally {
      clone.release()
      await clone.done
    }
    expect(() => needSaveRoom(cfg, () => 22 * GB)).not.toThrow()
  })
})
