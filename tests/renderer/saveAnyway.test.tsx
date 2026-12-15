import { render, screen } from '@testing-library/react'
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
      <Profiles vm={vm} status="running" work={null} workTag={null} toast={push} onNeedsSetup={() => undefined} diskHold={null} />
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
    expect(screen.getByText(new RegExp(ROOM.slice(0, 30)))).toBeTruthy()
    expect(screen.queryByText('That did not work')).toBeNull()
    expect(screen.getByRole('button', { name: 'Save anyway' })).toBeTruthy()
  })

  it('closes the toast on Save anyway, so the same save can only be started once', async () => {
    const takeProfile = refusedOnce()
    installVmm({ takeProfile })
    const user = userEvent.setup()
    render(<Tab />)
    await saveRefused(user, 'tools set up', 'burp')
    await user.click(screen.getByRole('button', { name: 'Save anyway' }))
    expect(screen.queryByRole('button', { name: 'Save anyway' })).toBeNull()
    await screen.findByText(/Saved "tools set up"/)
    expect(takeProfile).toHaveBeenCalledTimes(2)
    expect(takeProfile).toHaveBeenLastCalledWith('Kali', 'tools set up', 'burp', true)
  })
})
