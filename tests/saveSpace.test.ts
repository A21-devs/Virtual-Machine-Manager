import { describe, expect, it } from 'vitest'
import { COPY_HEADROOM, needSaveRoom, saveSpaceError } from '../src/main/space'

const GB = 1024 ** 3

describe('save free space check', () => {
  it('asks for half the RAM plus the headroom', () => {
    expect(saveSpaceError(8192, 4 * GB + COPY_HEADROOM, 'C:')).toBeNull()
    expect(saveSpaceError(8192, 4 * GB, 'C:')).toBe(
      "Saving the running session needs about 4.5 GB free on C:, there's 4.0 GB. The saved state can take up to the VM's memory (8.0 GB). Free up some space and try again."
    )
  })

  it('checks the drive the disk is on and gives up quietly when it cannot tell', () => {
    const cfg = { diskPath: 'D:\VMs\disks\kali.qcow2', ramMB: 4096 }
    const asked: string[] = []
    expect(() =>
      needSaveRoom(cfg, (p) => {
        asked.push(p)
        return 0
      })
    ).toThrow(/needs about 2\.5 GB free on D:/)
    expect(asked).toEqual([cfg.diskPath])
    expect(() => needSaveRoom(cfg, () => null)).not.toThrow()
  })
})
