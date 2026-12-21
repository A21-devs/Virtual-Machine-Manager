import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import CloneDialog from '@renderer/components/CloneDialog'
import type { CloneInfo } from '@shared/ipc'
import { installVmm } from './vmm'

const radio = (name: RegExp) => screen.getByRole('radio', { name }) as HTMLInputElement

describe('CloneDialog', () => {
  beforeEach(() => {
    installVmm()
  })

  it('says the clone gets the saved session of a hibernated VM', () => {
    render(<CloneDialog source="Kali" taken={['Kali']} hibernated onClone={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText(/Kali is hibernated\. The clone gets the same saved session/)).toBeTruthy()
  })

  it('says nothing about a session when the VM is just off', () => {
    render(<CloneDialog source="Kali" taken={['Kali']} onClone={vi.fn()} onClose={vi.fn()} />)
    expect(screen.queryByText(/hibernated/)).toBeNull()
  })
})

describe('CloneDialog for a VM with profiles (#272)', () => {
  it('picks Full clone and greys out Linked clone with the reason', async () => {
    // the mock's Kali has two profiles
    installVmm()
    render(<CloneDialog source="Kali" taken={['Kali']} onClone={vi.fn()} onClose={vi.fn()} />)
    await waitFor(() => expect(radio(/^Full clone/).checked).toBe(true))
    const linked = radio(/^Linked clone/)
    expect(linked.disabled).toBe(true)
    expect(linked.checked).toBe(false)
    expect(screen.getByText(/this VM's profiles would be stuck inside it/)).toBeTruthy()
    // the reason is read with the option
    expect(linked.getAttribute('aria-describedby')).toBe('clone-linked-refusal')
  })

  it('opens on Linked clone for a VM without snapshots', async () => {
    const vmm = installVmm()
    const info = vi.spyOn(vmm, 'cloneInfo')
    render(<CloneDialog source="Parrot Home" taken={['Parrot Home']} onClone={vi.fn()} onClose={vi.fn()} />)
    await waitFor(() => expect(info).toHaveBeenCalledWith('Parrot Home'))
    await info.mock.results[0].value
    expect(radio(/^Linked clone/).checked).toBe(true)
    expect(radio(/^Linked clone/).disabled).toBe(false)
  })

  it("doesn't clone before it knows whether Linked is allowed", async () => {
    let answer: (v: CloneInfo) => void = () => undefined
    installVmm({ cloneInfo: () => new Promise((r) => (answer = r)) })
    const onClone = vi.fn(async () => undefined)
    render(<CloneDialog source="Kali" taken={['Kali']} onClone={onClone} onClose={vi.fn()} />)
    const clone = screen.getByRole('button', { name: 'Clone' }) as HTMLButtonElement
    expect(clone.disabled).toBe(true)
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
    expect(onClone).not.toHaveBeenCalled()
    await act(async () => answer({ linkedRefusal: 'refused', fullBytes: 0, free: null, drive: '', fullRefusal: null }))
    expect(clone.disabled).toBe(false)
  })

  it('offers both when cloneInfo fails, the clone still checks', async () => {
    installVmm({ cloneInfo: () => Promise.reject(new Error('qemu-img: could not open')) })
    render(<CloneDialog source="Kali" taken={['Kali']} onClone={vi.fn()} onClose={vi.fn()} />)
    // Clone is enabled again once the failed check has settled
    await waitFor(() => expect((screen.getByRole('button', { name: 'Clone' }) as HTMLButtonElement).disabled).toBe(false))
    expect(radio(/^Linked clone/).checked).toBe(true)
    expect(radio(/^Linked clone/).disabled).toBe(false)
  })
})

describe('CloneDialog full clone space (#273)', () => {
  const GB = 1024 ** 3
  const info = (over: Partial<CloneInfo>): CloneInfo => ({ linkedRefusal: null, fullBytes: 18 * GB, free: 40 * GB, drive: 'C:', fullRefusal: null, ...over })

  it('says how big a full clone is and what the drive has free', async () => {
    installVmm({ cloneInfo: async () => info({}) })
    render(<CloneDialog source="Parrot Home" taken={['Parrot Home']} onClone={vi.fn()} onClose={vi.fn()} />)
    expect(await screen.findByText('About 18 GB, 40 GB free on C:.')).toBeTruthy()
    expect(radio(/^Full clone/).getAttribute('aria-describedby')).toBe('clone-full-space')
  })

  it("shows the refusal when it won't fit", async () => {
    const refusal = "A full clone needs about 19 GB free on C:, there's 4.5 GB. Free up some space, or make a linked clone, which takes almost none."
    installVmm({ cloneInfo: async () => info({ free: 4.5 * GB, fullRefusal: refusal }) })
    render(<CloneDialog source="Parrot Home" taken={['Parrot Home']} onClone={vi.fn()} onClose={vi.fn()} />)
    const el = await screen.findByText(refusal)
    expect(el.className).toMatch(/prop-error/)
  })

  it('leaves out the free space when Windows won\'t say, and everything for a VM without a disk', async () => {
    installVmm({ cloneInfo: async () => info({ free: null, drive: 'C:' }) })
    const { unmount } = render(<CloneDialog source="Parrot Home" taken={['Parrot Home']} onClone={vi.fn()} onClose={vi.fn()} />)
    expect(await screen.findByText('About 18 GB.')).toBeTruthy()
    unmount()
    installVmm({ cloneInfo: async () => info({ fullBytes: 0, free: null, drive: '' }) })
    render(<CloneDialog source="Parrot Home" taken={['Parrot Home']} onClone={vi.fn()} onClose={vi.fn()} />)
    await waitFor(() => expect((screen.getByRole('button', { name: 'Clone' }) as HTMLButtonElement).disabled).toBe(false))
    expect(screen.queryByText(/^About/)).toBeNull()
  })
})

describe('CloneDialog refreshes the full clone numbers (#289)', () => {
  const GB = 1024 ** 3
  const refusal = "A full clone needs about 19 GB free on C:, there's 4.5 GB. Free up some space, or make a linked clone, which takes almost none."
  const tight: CloneInfo = { linkedRefusal: 'refused', fullBytes: 18 * GB, free: 4.5 * GB, drive: 'C:', fullRefusal: refusal }
  const roomy: CloneInfo = { ...tight, free: 40 * GB, fullRefusal: null }

  it('asks again after a clone fails, so the line matches the error', async () => {
    let now = tight
    const vmm = installVmm({ cloneInfo: async () => now })
    const info = vi.spyOn(vmm, 'cloneInfo')
    // the user freed space between opening the dialog and the clone failing for another reason
    const onClone = vi.fn(async () => {
      now = roomy
      throw new Error('qemu-img: Could not open the disk')
    })
    render(<CloneDialog source="Kali" taken={['Kali']} onClone={onClone} onClose={vi.fn()} />)
    expect(await screen.findByText(refusal)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clone' }))
    expect(await screen.findByText('About 18 GB, 40 GB free on C:.')).toBeTruthy()
    expect(screen.queryByText(refusal)).toBeNull()
    expect(screen.getByRole('alert').textContent).toMatch(/Could not open the disk/)
    expect(info).toHaveBeenCalledTimes(2)
  })

  it('asks again when the window gets focus back', async () => {
    let now = tight
    installVmm({ cloneInfo: async () => now })
    render(<CloneDialog source="Kali" taken={['Kali']} onClone={vi.fn()} onClose={vi.fn()} />)
    expect(await screen.findByText(refusal)).toBeTruthy()
    now = roomy
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(await screen.findByText('About 18 GB, 40 GB free on C:.')).toBeTruthy()
  })

  it("doesn't ask while a clone is running, and uses only the newest answer", async () => {
    const answers: ((v: CloneInfo) => void)[] = []
    const vmm = installVmm({ cloneInfo: () => new Promise((r) => answers.push(r)) })
    const info = vi.spyOn(vmm, 'cloneInfo')
    let finish: () => void = () => undefined
    const onClone = vi.fn(() => new Promise<void>((r) => (finish = r)))
    render(<CloneDialog source="Kali" taken={['Kali']} onClone={onClone} onClose={vi.fn()} />)
    // a focus before the first answer: the late first answer must not win over the second
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(info).toHaveBeenCalledTimes(2)
    await act(async () => answers[1](roomy))
    await act(async () => answers[0](tight))
    expect(screen.getByText('About 18 GB, 40 GB free on C:.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clone' }))
    expect(onClone).toHaveBeenCalled()
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(info).toHaveBeenCalledTimes(2)
    await act(async () => finish())
  })

  it('keeps Clone disabled until the newest answer is in, not a dropped first one', async () => {
    const answers: ((v: CloneInfo) => void)[] = []
    installVmm({ cloneInfo: () => new Promise((r) => answers.push(r)) })
    const onClone = vi.fn(async () => undefined)
    render(<CloneDialog source="Kali" taken={['Kali']} onClone={onClone} onClose={vi.fn()} />)
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    const clone = screen.getByRole('button', { name: 'Clone' }) as HTMLButtonElement
    await act(async () => answers[0](tight))
    // the first answer was dropped, so whether Linked is allowed is still unknown
    expect(clone.disabled).toBe(true)
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
    expect(onClone).not.toHaveBeenCalled()
    await act(async () => answers[1](tight))
    expect(clone.disabled).toBe(false)
    expect(radio(/^Full clone/).checked).toBe(true)
  })
})
