import { describe, expect, it } from 'vitest'
import { COPY_HEADROOM, spaceError, driveOf } from '../src/main/disks'

const compactSpaceError = (size: number, free: number, drive: string) => spaceError('Compacting', size, free, drive)

const GB = 1024 ** 3

describe('compact free space check', () => {
  it('lets a compact through when the copy and the headroom fit', () => {
    expect(compactSpaceError(20 * GB, 20 * GB + COPY_HEADROOM, 'D:')).toBeNull()
    expect(compactSpaceError(20 * GB, 500 * GB, 'D:')).toBeNull()
  })

  it('refuses a copy that would leave the drive with nothing free', () => {
    expect(compactSpaceError(20 * GB, 20 * GB, 'C:')).toMatch(/about 21 GB free on C:, there's 20 GB/)
  })

  it('says how much is needed and how much there is', () => {
    expect(compactSpaceError(40 * GB, 12.4 * GB, 'D:')).toBe(
      "Compacting needs about 41 GB free on D:, there's 12 GB. Free up some space and try again."
    )
  })

  it('keeps a decimal for small sizes so 0.4 GB does not read as 0 GB', () => {
    expect(compactSpaceError(2.7 * GB, 0.4 * GB, 'C:')).toMatch(/about 3\.2 GB free on C:, there's 0\.4 GB/)
  })

  it('does not print 10.0 GB for a size just under 10', () => {
    expect(compactSpaceError(9.97 * GB - COPY_HEADROOM, 0, 'D:')).toMatch(/about 10 GB free/)
  })

  it('names the drive of a path', () => {
    if (process.platform !== 'win32') return
    expect(driveOf('D:\\VMs\\disks\\kali.qcow2')).toBe('D:')
    expect(driveOf('c:/Users/me/vm.qcow2')).toBe('c:')
    expect(driveOf('\\\\nas\\vms\\kali.qcow2')).toBe('\\\\nas\\vms')
  })
})
