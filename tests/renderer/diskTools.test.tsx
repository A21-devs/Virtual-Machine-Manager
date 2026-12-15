import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { defaultConfig } from '@shared/config'
import type { DiskInfo } from '@shared/ipc'
import DiskTools from '@renderer/components/DiskTools'
import { installVmm } from './vmm'

const GB = 1024 ** 3
const vm = { ...defaultConfig('Kali', 'C:\\VMs\\disks'), diskSizeGB: 64 }
const info: DiskInfo = { exists: true, virtualBytes: 64 * GB, actualBytes: 20 * GB, backingFile: null, snapshotCount: 0 }

function renderTools(props: Partial<Parameters<typeof DiskTools>[0]> = {}) {
  const toast = vi.fn()
  const onReload = vi.fn()
  const onChanged = vi.fn()
  render(
    <DiskTools vm={vm} status="off" info={info} readError={null} onReload={onReload} dirty={false} toast={toast} onChanged={onChanged} diskHold={null} {...props} />
  )
  return { toast, onReload, onChanged }
}

describe('DiskTools', () => {
  it('shows the hold instead of the size bar while the disk is away', () => {
    installVmm()
    renderTools({ diskHold: "Kali's disk is still at C:\\VMs\\disks\\Kali.base-1.qcow2." })
    expect(screen.getByText(/Grow and Compact aren't possible until its disk is back in place/)).toHaveProperty('className', 'warn-text disk-hold')
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Grow disk' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Compact' })).toBeNull()
  })

  it('shows the size bar and buttons once the hold is gone', () => {
    installVmm()
    const toast = vi.fn()
    const props = { vm, status: 'off' as const, readError: null, onReload: vi.fn(), dirty: false, toast, onChanged: vi.fn() }
    // while held, VmDetail finds no file at the disk path
    const { rerender } = render(<DiskTools {...props} info={{ ...info, exists: false, virtualBytes: 0, actualBytes: 0 }} diskHold="Kali's disk is still away." />)
    expect(screen.queryByRole('img')).toBeNull()
    // the hold clears and VmDetail reads the disk again, now at a bigger size than the config says
    rerender(<DiskTools {...props} info={{ ...info, virtualBytes: 80 * GB }} diskHold={null} />)
    expect(screen.getByRole('img', { name: /up to 80 GB/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Compact' })).toHaveProperty('disabled', false)
    // the Grow field follows the size the file has now, so Grow stays off until a bigger one is typed
    expect(screen.getByRole('spinbutton', { name: 'New disk size' })).toHaveProperty('value', '80')
    expect(screen.getByRole('button', { name: 'Grow disk' })).toHaveProperty('disabled', true)
  })

  it('compacts through window.vmm and reloads the disk info', async () => {
    const compactDisk = vi.fn(async () => ({ before: 30 * GB, after: 21 * GB }))
    installVmm({ compactDisk })
    const { toast, onReload, onChanged } = renderTools()
    await userEvent.click(screen.getByRole('button', { name: 'Compact' }))
    expect(compactDisk).toHaveBeenCalledWith('Kali')
    expect(toast).toHaveBeenCalledWith('ok', 'Compacted Kali', '30.0 GB before, 21.0 GB now.')
    expect(onReload).toHaveBeenCalledTimes(1)
    expect(onChanged).toHaveBeenCalledTimes(1)
  })
})
