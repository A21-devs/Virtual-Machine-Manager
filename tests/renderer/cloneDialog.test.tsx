import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import CloneDialog from '@renderer/components/CloneDialog'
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

  it('offers both when cloneInfo fails, the clone still checks', async () => {
    installVmm({ cloneInfo: () => Promise.reject(new Error('qemu-img: could not open')) })
    render(<CloneDialog source="Kali" taken={['Kali']} onClone={vi.fn()} onClose={vi.fn()} />)
    await new Promise((r) => setTimeout(r, 0))
    expect(radio(/^Linked clone/).checked).toBe(true)
    expect(radio(/^Linked clone/).disabled).toBe(false)
  })
})
