import { describe, expect, it } from 'vitest'
import { defaultConfig } from '@shared/config'
import type { DiskInfo } from '@shared/ipc'
import { diskGB, hardDiskText } from '../src/renderer/src/util'

const GB = 1024 ** 3
const vm = { ...defaultConfig('Kali', 'C:\\VMs\\disks'), diskSizeGB: 20 }
const file = (gb: number): DiskInfo => ({ exists: true, virtualBytes: gb * GB, actualBytes: 3 * GB, backingFile: null, snapshotCount: 0 })
const none: DiskInfo = { exists: false, virtualBytes: 0, actualBytes: 0, backingFile: null, snapshotCount: 0 }

describe('diskGB', () => {
  it('rounds the size the guest sees up to whole GB', () => {
    expect(diskGB(file(64))).toBe(64)
    expect(diskGB({ ...file(0), virtualBytes: 64 * GB + 1 })).toBe(65)
  })
})

describe('hardDiskText', () => {
  it("shows the disk file's size, not the config's", () => {
    expect(hardDiskText(vm, file(64), false)).toBe('64 GB · VIRTIO')
  })
  it('says a disk that is made at Power on is not there yet', () => {
    expect(hardDiskText(vm, none, false)).toBe('20 GB, made at the first Power on · VIRTIO')
  })
  it("falls back to the config while the disk is read, can't be read, or is held", () => {
    expect(hardDiskText(vm, null, false)).toBe('20 GB · VIRTIO')
    // a held VM has no file at its path either, but its disk does exist
    expect(hardDiskText(vm, none, true)).toBe('20 GB · VIRTIO')
  })
})
