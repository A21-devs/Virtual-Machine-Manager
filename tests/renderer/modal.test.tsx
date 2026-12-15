import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import Modal from '@renderer/components/Modal'

/** a dialog that refuses to close while busy, like the clone dialog during a copy */
function BusyDialog({ onClosed }: { onClosed: () => void }) {
  const [open, setOpen] = useState(true)
  const [busy, setBusy] = useState(false)
  if (!open) return null
  const close = () => {
    if (busy) return
    setOpen(false)
    onClosed()
  }
  return (
    <Modal title="Clone" onClose={close} footer={<button onClick={() => setBusy(true)}>Start</button>}>
      <input aria-label="Name" />
    </Modal>
  )
}

describe('Modal', () => {
  it('uses the latest onClose for Esc, so a busy dialog stays open', async () => {
    const onClosed = vi.fn()
    const user = userEvent.setup()
    render(<BusyDialog onClosed={onClosed} />)
    await user.click(screen.getByRole('button', { name: 'Start' }))
    await user.keyboard('{Escape}')
    expect(screen.getByRole('dialog', { name: 'Clone' })).toBeTruthy()
    expect(onClosed).not.toHaveBeenCalled()
  })

  it('closes on Esc when it may', async () => {
    const onClosed = vi.fn()
    const user = userEvent.setup()
    render(<BusyDialog onClosed={onClosed} />)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onClosed).toHaveBeenCalledTimes(1)
  })

  // a bubble-phase listener behind the dialog. App's shortcuts don't rely on this, they check for
  // an open dialog themselves
  it('stops Esc at the dialog', () => {
    const behind = vi.fn()
    window.addEventListener('keydown', behind)
    try {
      render(
        <Modal title="Settings" onClose={() => undefined}>
          <p>text</p>
        </Modal>
      )
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
      expect(behind).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('keydown', behind)
    }
  })

  it('focuses the first field, never a button, and gives focus back when it closes', () => {
    // added by hand, so cleanup doesn't know about it
    const opener = document.createElement('button')
    document.body.append(opener)
    try {
      opener.focus()
      const { unmount } = render(
        <Modal title="New VM" onClose={() => undefined} footer={<button>Create</button>}>
          <input aria-label="VM name" />
        </Modal>
      )
      expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'VM name' }))
      unmount()
      expect(document.activeElement).toBe(opener)
    } finally {
      opener.remove()
    }
  })

  it('focuses the dialog itself when it has no field', () => {
    render(
      <Modal title="Delete" onClose={() => undefined} footer={<button>Delete</button>}>
        <p>Delete Kali?</p>
      </Modal>
    )
    expect(document.activeElement).toBe(screen.getByRole('dialog', { name: 'Delete' }))
  })

  it('closes on a press on the backdrop but not inside the box', () => {
    const onClose = vi.fn()
    render(
      <Modal title="Settings" onClose={onClose}>
        <p>inside</p>
      </Modal>
    )
    fireEvent.mouseDown(screen.getByText('inside'))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.mouseDown(screen.getByRole('dialog').parentElement!)
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
