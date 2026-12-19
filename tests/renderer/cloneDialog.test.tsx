import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import CloneDialog from '@renderer/components/CloneDialog'

describe('CloneDialog', () => {
  it('says the clone gets the saved session of a hibernated VM', () => {
    render(<CloneDialog source="Kali" taken={['Kali']} hibernated onClone={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText(/Kali is hibernated\. The clone gets the same saved session/)).toBeTruthy()
  })

  it('says nothing about a session when the VM is just off', () => {
    render(<CloneDialog source="Kali" taken={['Kali']} onClone={vi.fn()} onClose={vi.fn()} />)
    expect(screen.queryByText(/hibernated/)).toBeNull()
  })
})
