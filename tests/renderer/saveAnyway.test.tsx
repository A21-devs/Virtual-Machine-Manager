import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { defaultConfig } from '@shared/config'
import { noRoomError, type Profile } from '@shared/ipc'
import Profiles from '@renderer/components/Profiles'
import Toasts, { useToasts } from '@renderer/components/Toasts'
import { installVmm } from './vmm'

const vm = defaultConfig('Kali', 'C:\\VMs\\disks')
const ROOM = "Saving the running session needs about 4.5 GB free on C:, there's 1.2 GB."

/** the Profiles tab with real toasts under it, like App renders them */
function Tab() {
  const { items, push, dismiss } = useToasts()
  return (
    <>
      <Profiles vm={vm} status="running" work={null} workTag={null} toast={push} onNeedsSetup={() => undefined} diskHold={null} hibernated={false} />
      <Toasts items={items} dismiss={dismiss} />
    </>
  )
}

/** a takeProfile that refuses the first save for space and lets the next one through */
function refusedOnce() {
  return vi.fn(async (_name: string, label: string, note: string, anyway?: boolean): Promise<Profile> => {
    if (!anyway) throw noRoomError(ROOM)
    return { tag: 'p9', label, note, created: Date.now(), kind: 'session', hasShot: false }
  })
}

async function saveRefused(user: ReturnType<typeof userEvent.setup>, label: string, note: string) {
  await user.type(screen.getByRole('textbox', { name: 'Profile name' }), label)
  await user.type(screen.getByRole('textbox', { name: 'Profile note' }), note)
  await user.click(screen.getByRole('button', { name: /Save profile/ }))
  await screen.findByText('Not enough free space')
}

describe('Save anyway on the Profiles tab', () => {
  it('shows the free space message with Save anyway, not the generic error', async () => {
    installVmm({ takeProfile: refusedOnce() })
    const user = userEvent.setup()
    render(<Tab />)
    await saveRefused(user, 'tools set up', 'burp')
    expect(screen.getByText((_, el) => el?.tagName === 'PRE' && Boolean(el.textContent?.startsWith(ROOM)))).toBeTruthy()
    expect(screen.queryByText('That did not work')).toBeNull()
    expect(screen.getByRole('button', { name: 'Save anyway' })).toBeTruthy()
  })

  it('closes the toast on Save anyway, so the same save can only be started once', async () => {
    const takeProfile = refusedOnce()
    installVmm({ takeProfile })
    const user = userEvent.setup()
    render(<Tab />)
    await saveRefused(user, 'tools set up', 'burp')
    // a double click: the first click closes the toast, so the second has nothing to hit
    await user.dblClick(screen.getByRole('button', { name: 'Save anyway' }))
    expect(screen.queryByRole('button', { name: 'Save anyway' })).toBeNull()
    await screen.findByText(/Saved "tools set up"/)
    // the refused save and one retry
    expect(takeProfile).toHaveBeenCalledTimes(2)
    expect(takeProfile).toHaveBeenLastCalledWith('Kali', 'tools set up', 'burp', true)
  })

  it('retries with the name and note it was asked with, and keeps text typed since', async () => {
    const takeProfile = refusedOnce()
    installVmm({ takeProfile })
    const user = userEvent.setup()
    render(<Tab />)
    await saveRefused(user, 'tools set up', 'burp')
    const name = screen.getByRole('textbox', { name: 'Profile name' })
    const note = screen.getByRole('textbox', { name: 'Profile note' })
    await user.clear(name)
    await user.type(name, 'next one')
    await user.clear(note)
    await user.type(note, 'later')
    await user.click(screen.getByRole('button', { name: 'Save anyway' }))
    await screen.findByText(/Saved "tools set up"/)
    expect(takeProfile).toHaveBeenLastCalledWith('Kali', 'tools set up', 'burp', true)
    expect(name).toHaveProperty('value', 'next one')
    expect(note).toHaveProperty('value', 'later')
  })

  it('clears the fields after Save anyway when they still hold what was saved', async () => {
    installVmm({ takeProfile: refusedOnce() })
    const user = userEvent.setup()
    render(<Tab />)
    await saveRefused(user, 'tools set up', 'burp')
    // a failed save leaves the fields as they were
    expect(screen.getByRole('textbox', { name: 'Profile name' })).toHaveProperty('value', 'tools set up')
    await user.click(screen.getByRole('button', { name: 'Save anyway' }))
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Profile name' })).toHaveProperty('value', ''))
    expect(screen.getByRole('textbox', { name: 'Profile note' })).toHaveProperty('value', '')
  })
})
