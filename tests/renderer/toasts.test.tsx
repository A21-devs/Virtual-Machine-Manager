import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import Toasts, { toastText, useToasts, type PushToast } from '@renderer/components/Toasts'

describe('useToasts', () => {
  it('closes ok and info toasts after 3.5 s', () => {
    vi.useFakeTimers()
    const { result } = renderHook(() => useToasts())
    act(() => {
      result.current.push('ok', 'Saved')
      result.current.push('info', 'Heads up')
    })
    expect(result.current.items.map((t) => t.title)).toEqual(['Saved', 'Heads up'])
    act(() => vi.advanceTimersByTime(3499))
    expect(result.current.items).toHaveLength(2)
    act(() => vi.advanceTimersByTime(1))
    expect(result.current.items).toEqual([])
  })

  it('keeps errors until they are closed', () => {
    vi.useFakeTimers()
    const { result } = renderHook(() => useToasts())
    act(() => result.current.push('error', 'Could not start Kali'))
    act(() => vi.advanceTimersByTime(60_000))
    expect(result.current.items).toHaveLength(1)
    act(() => result.current.dismiss(result.current.items[0].id))
    expect(result.current.items).toEqual([])
  })

  it('keeps a sticky toast that is not an error (#174)', () => {
    vi.useFakeTimers()
    const { result } = renderHook(() => useToasts())
    act(() => {
      result.current.push('info', 'Moved the disk back', 'Kali can start again.', { sticky: true })
      result.current.push('ok', 'Saved')
    })
    act(() => vi.advanceTimersByTime(60_000))
    expect(result.current.items.map((t) => t.title)).toEqual(['Moved the disk back'])
  })

  it("closing a toast early doesn't close a later one when its timer runs out", () => {
    vi.useFakeTimers()
    const { result } = renderHook(() => useToasts())
    act(() => result.current.push('ok', 'First'))
    act(() => result.current.dismiss(result.current.items[0].id))
    act(() => vi.advanceTimersByTime(1000))
    act(() => result.current.push('ok', 'Second'))
    // First's timer runs out here, Second has 1 s left
    act(() => vi.advanceTimersByTime(2500))
    expect(result.current.items.map((t) => t.title)).toEqual(['Second'])
  })
})

describe('Toasts for screen readers (#261)', () => {
  let push: PushToast = () => undefined
  function Stack() {
    const t = useToasts()
    push = t.push
    return <Toasts items={t.items} dismiss={t.dismiss} />
  }

  it('has both live regions before any toast is up', () => {
    render(<Stack />)
    // a region that only mounts with its first toast in it is often not announced
    expect(screen.getByRole('status', { name: 'Notifications' }).childElementCount).toBe(0)
    expect(screen.getByRole('alert', { name: 'Errors' }).childElementCount).toBe(0)
  })

  it('puts errors in the alert region and the rest in the status region', () => {
    render(<Stack />)
    act(() => {
      push('error', 'Could not start Kali', 'qemu exited with code 1')
      push('ok', 'Saved Kali')
      push('info', 'Copying kali.iso', undefined, { sticky: true })
    })
    const alert = screen.getByRole('alert', { name: 'Errors' })
    const status = screen.getByRole('status', { name: 'Notifications' })
    expect(within(alert).getByText('Could not start Kali')).toBeTruthy()
    expect(within(alert).queryByText('Saved Kali')).toBeNull()
    expect(within(status).getByText('Saved Kali')).toBeTruthy()
    expect(within(status).getByText('Copying kali.iso')).toBeTruthy()
    expect(alert.getAttribute('aria-atomic')).toBe('false')
    expect(status.getAttribute('aria-atomic')).toBe('false')
  })

  it('can be closed from the keyboard', async () => {
    const user = userEvent.setup()
    render(<Stack />)
    act(() => push('error', 'Could not start Kali'))
    // an error's Copy button comes first
    await user.tab()
    await user.tab()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close: Could not start Kali' }))
    await user.keyboard('{Enter}')
    expect(screen.queryByText('Could not start Kali')).toBeNull()
  })

  it("the close button doesn't run the toast's action", async () => {
    const run = vi.fn()
    const user = userEvent.setup()
    render(<Stack />)
    act(() => push('error', 'Could not save Kali', 'No room', { action: { label: 'Save anyway', run, closes: true } }))
    await user.click(screen.getByRole('button', { name: 'Close: Could not save Kali' }))
    expect(run).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Save anyway' })).toBeNull()
  })

  it('moves focus to the next toast when one is closed from the keyboard', async () => {
    const user = userEvent.setup()
    render(<Stack />)
    act(() => {
      push('error', 'First')
      push('error', 'Second')
    })
    await user.tab()
    await user.tab()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close: First' }))
    await user.keyboard('{Enter}')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close: Second' }))
    await user.keyboard('{Enter}')
    // nothing left to go to
    expect(screen.queryByText('Second')).toBeNull()
    expect(document.activeElement).toBe(document.body)
  })

  it('stays up when text in its body is selected with the mouse (#266)', async () => {
    const user = userEvent.setup()
    render(<Stack />)
    act(() => push('error', 'Could not start Kali', 'qemu-system-x86_64: -accel whpx: No accelerator found'))
    const pre = screen.getByText(/No accelerator found/)
    // press in the body, drag a few characters, let go on the same element: the browser clicks
    await user.pointer([
      { keys: '[MouseLeft>]', target: pre, offset: 0 },
      { target: pre, offset: 18 },
      { keys: '[/MouseLeft]', target: pre }
    ])
    expect(window.getSelection()?.toString()).toBe('qemu-system-x86_64')
    expect(screen.getByText('Could not start Kali')).toBeTruthy()
    // a plain click on the body doesn't close it either (#275), one on the title does
    await user.click(pre)
    expect(screen.getByText('Could not start Kali')).toBeTruthy()
    await user.click(screen.getByText('Could not start Kali'))
    expect(screen.queryByText('Could not start Kali')).toBeNull()
  })

  it('stays up when a word in its body is double-clicked (#275)', async () => {
    const user = userEvent.setup()
    render(<Stack />)
    act(() => push('error', 'Could not start Kali', 'Could not open C:\\VMs\\Kali\\disk.qcow2'))
    const pre = screen.getByText(/disk\.qcow2/)
    await user.dblClick(pre)
    expect(screen.getByText('Could not start Kali')).toBeTruthy()
    await user.tripleClick(pre)
    expect(screen.getByText('Could not start Kali')).toBeTruthy()
  })

  it('stays up after a drag from the body that lets go on the title (#266)', async () => {
    const user = userEvent.setup()
    render(<Stack />)
    act(() => push('error', 'Could not start Kali', 'qemu-system-x86_64: -accel whpx: No accelerator found'))
    const pre = screen.getByText(/No accelerator found/)
    const title = screen.getByText('Could not start Kali')
    // the click lands on the card, the common parent; the press changed the selection, so it stays
    await user.pointer([
      { keys: '[MouseLeft>]', target: pre, offset: 0 },
      { target: pre, offset: 18 },
      { keys: '[/MouseLeft]', target: title }
    ])
    expect(screen.getByText('Could not start Kali')).toBeTruthy()
  })

  it('closes on a click on the title while its text is still selected', async () => {
    const user = userEvent.setup()
    render(<Stack />)
    act(() => push('error', 'Could not start Kali', 'qemu-system-x86_64: -accel whpx: No accelerator found'))
    const pre = screen.getByText(/No accelerator found/)
    await user.pointer([
      { keys: '[MouseLeft>]', target: pre, offset: 0 },
      { target: pre, offset: 18 },
      { keys: '[/MouseLeft]', target: pre }
    ])
    expect(screen.getByText('Could not start Kali')).toBeTruthy()
    // the title is user-select: none, and in Chromium pressing on it leaves the selection in
    // place (jsdom and user-event would clear it, so fire the events by hand)
    const title = screen.getByText('Could not start Kali')
    fireEvent.mouseDown(title)
    fireEvent.click(title)
    expect(window.getSelection()?.toString()).toBe('')
    expect(screen.queryByText('Could not start Kali')).toBeNull()
  })

  it('still closes on a click when the selection is somewhere else', () => {
    render(
      <>
        <p>Kali is running</p>
        <Stack />
      </>
    )
    act(() => push('error', 'Could not save Kali', 'No room'))
    const outside = screen.getByText('Kali is running')
    const range = document.createRange()
    range.selectNodeContents(outside)
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(range)
    // fire the click without a mousedown, so the outside selection is still there when it runs
    act(() => screen.getByText('Could not save Kali').click())
    expect(screen.queryByText('Could not save Kali')).toBeNull()
  })

  it('moves focus on after Save anyway closes its toast', async () => {
    const run = vi.fn()
    const user = userEvent.setup()
    render(<Stack />)
    act(() => {
      push('info', 'Saved Kali', undefined, { sticky: true })
      push('error', 'Could not save Kali', 'No room', { action: { label: 'Save anyway', run, closes: true } })
    })
    screen.getByRole('button', { name: 'Save anyway' }).focus()
    await user.keyboard('{Enter}')
    expect(run).toHaveBeenCalledTimes(1)
    // the error was the last toast, so focus goes back to the one before it
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close: Saved Kali' }))
  })

  it('copies an error with its Copy button, without closing it (#276)', async () => {
    const user = userEvent.setup()
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    render(<Stack />)
    act(() => push('error', 'Could not start Kali', 'qemu-system-x86_64: -accel whpx: No accelerator found'))
    await user.click(screen.getByRole('button', { name: 'Copy error text' }))
    expect(writeText).toHaveBeenCalledWith('Could not start Kali\n\nqemu-system-x86_64: -accel whpx: No accelerator found')
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy()
    expect(screen.getByText('Could not start Kali')).toBeTruthy()
  })

  it('says so when the clipboard refuses', async () => {
    const user = userEvent.setup()
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'))
    render(<Stack />)
    act(() => push('error', 'Could not start Kali'))
    await user.click(screen.getByRole('button', { name: 'Copy error text' }))
    expect(await screen.findByRole('button', { name: "Couldn't copy" })).toBeTruthy()
  })

  it('only errors get a Copy button', () => {
    render(<Stack />)
    act(() => push('info', 'Copying kali.iso', 'About a minute left', { sticky: true }))
    expect(screen.queryByRole('button', { name: 'Copy error text' })).toBeNull()
  })

  it('puts a body that overflows in the tab order, and a short one not', async () => {
    // jsdom doesn't lay anything out, so give every <pre> a height and the long one more content
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(140)
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.textContent && this.textContent.length > 100 ? 600 : 40
    })
    const user = userEvent.setup()
    render(<Stack />)
    act(() => {
      push('error', 'Short', 'No room')
      push('error', 'Long', 'x'.repeat(400))
    })
    expect(screen.getByText('No room').hasAttribute('tabindex')).toBe(false)
    expect(screen.getByText('No room').hasAttribute('role')).toBe(false)
    const long = screen.getByRole('group', { name: 'Details' })
    expect(long.tabIndex).toBe(0)
    // Copy, Close of the first toast, then Copy, Close and the body of the second
    for (let i = 0; i < 5; i++) await user.tab()
    expect(document.activeElement).toBe(long)
  })
})

describe('toastText', () => {
  it('joins the title and body with a blank line, or gives the title alone', () => {
    expect(toastText({ title: 'Could not save Kali', body: 'No room' })).toBe('Could not save Kali\n\nNo room')
    expect(toastText({ title: 'Could not save Kali' })).toBe('Could not save Kali')
  })
})

describe('F6 to the toasts (#267)', () => {
  let push: PushToast = () => undefined
  function Page() {
    const t = useToasts()
    push = t.push
    return (
      <>
        <input aria-label="Profile name" />
        <Toasts items={t.items} dismiss={t.dismiss} />
      </>
    )
  }

  it("goes to the newest toast's action, and back to the field with F6 again", async () => {
    const user = userEvent.setup()
    render(<Page />)
    act(() => {
      push('error', 'Could not start Kali')
      push('error', 'Could not save Kali', 'No room', { action: { label: 'Save anyway', run: () => undefined, closes: true } })
    })
    const field = screen.getByRole('textbox', { name: 'Profile name' })
    await user.click(field)
    await user.keyboard('{F6}')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Save anyway' }))
    await user.keyboard('{F6}')
    expect(document.activeElement).toBe(field)
  })

  it('goes to Close when the newest toast has no action, also across the two regions', async () => {
    const user = userEvent.setup()
    render(<Page />)
    act(() => {
      push('error', 'Could not start Kali')
      // newer, but in the status region, which comes first in the DOM
      push('info', 'Copying kali.iso', undefined, { sticky: true })
    })
    await user.click(screen.getByRole('textbox', { name: 'Profile name' }))
    await user.keyboard('{F6}')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close: Copying kali.iso' }))
  })

  it('prefers an older action over a newer toast without one', async () => {
    const user = userEvent.setup()
    render(<Page />)
    act(() => {
      push('error', 'Could not save Kali', 'No room', { action: { label: 'Save anyway', run: () => undefined, closes: true } })
      push('ok', 'Saved profile Clean install')
    })
    await user.click(screen.getByRole('textbox', { name: 'Profile name' }))
    await user.keyboard('{F6}')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Save anyway' }))
  })

  it('goes back to the field when the toast it went to closes', async () => {
    const user = userEvent.setup()
    render(<Page />)
    act(() => push('error', 'Could not save Kali', 'No room', { action: { label: 'Save anyway', run: () => undefined, closes: true } }))
    const field = screen.getByRole('textbox', { name: 'Profile name' })
    await user.click(field)
    await user.keyboard('{F6}{Enter}')
    expect(screen.queryByText('Could not save Kali')).toBeNull()
    expect(document.activeElement).toBe(field)
  })

  it('does nothing without toasts or with a dialog open', async () => {
    const user = userEvent.setup()
    render(<Page />)
    const field = screen.getByRole('textbox', { name: 'Profile name' })
    await user.click(field)
    await user.keyboard('{F6}')
    expect(document.activeElement).toBe(field)
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.append(dialog)
    act(() => push('error', 'Could not start Kali'))
    await user.keyboard('{F6}')
    expect(document.activeElement).toBe(field)
    dialog.remove()
  })

  it('tells assistive tech about the key on an action', () => {
    render(<Page />)
    act(() => push('info', 'Exported Kali', undefined, { action: { label: 'Show in folder', run: () => undefined } }))
    expect(screen.getByRole('button', { name: 'Show in folder' }).getAttribute('aria-keyshortcuts')).toBe('F6')
  })
})
