import { act, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { noRoomError, type SaveStateResult, type VmmApi } from '@shared/ipc'
import { renderApp } from './app'

// the mock's Kali is selected first and starts out off
const ROOM = "Saving the running session needs about 4.5 GB free on C:, there's 1.2 GB."

const saveButton = () => screen.getByRole('button', { name: /Save state/ }) as HTMLButtonElement

/** a saveState that refuses the first save for space and hibernates on the next */
function refusedOnce() {
  return vi.fn(async (_name: string, anyway?: boolean): Promise<SaveStateResult> => {
    if (!anyway) throw noRoomError(ROOM)
    return { method: 'hibernate' }
  })
}

/** renders App, boots Kali through the mock and waits until Save state can be pressed */
async function kaliRunning(saveState: VmmApi['saveState']) {
  const app = await renderApp({ saveState })
  await act(async () => {
    await app.vmm.start('Kali')
  })
  // the mock reports running 900 ms after start
  await waitFor(() => expect(saveButton().disabled).toBe(false), { timeout: 3000 })
  return app
}

describe('Save anyway from the toolbar Save state (#253)', () => {
  it('shows the free space message with Save anyway when the save is refused for space', async () => {
    const saveState = refusedOnce()
    const { user } = await kaliRunning(saveState)
    await user.click(saveButton())
    await screen.findByText('Could not save Kali')
    expect(screen.getByText((_, el) => el?.tagName === 'PRE' && Boolean(el.textContent?.startsWith(ROOM)))).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save anyway' })).toBeTruthy()
    expect(saveState).toHaveBeenCalledWith('Kali', false)
  })

  it('shows any other error the usual way, without Save anyway', async () => {
    const saveState = vi.fn(async (): Promise<SaveStateResult> => {
      throw new Error('QMP connection closed')
    })
    const { user } = await kaliRunning(saveState)
    await user.click(saveButton())
    await screen.findByText('Could not save Kali')
    expect(screen.getByText('QMP connection closed')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Save anyway' })).toBeNull()
  })

  it('saves once with the check skipped, even on a double click', async () => {
    const saveState = refusedOnce()
    const { user } = await kaliRunning(saveState)
    await user.click(saveButton())
    // a double click: the first click closes the toast, so the second has nothing to hit
    await user.dblClick(await screen.findByRole('button', { name: 'Save anyway' }))
    await screen.findByText('Saving Kali')
    expect(saveState.mock.calls).toEqual([
      ['Kali', false],
      ['Kali', true]
    ])
    expect(screen.queryByRole('button', { name: 'Save anyway' })).toBeNull()
  })

  it('takes Save anyway off once Kali is paused, and says why', async () => {
    const saveState = refusedOnce()
    const { vmm, user } = await kaliRunning(saveState)
    await user.click(saveButton())
    await screen.findByRole('button', { name: 'Save anyway' })
    await act(async () => {
      await vmm.power('Kali', 'pause')
    })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save anyway' })).toBeNull())
    expect(screen.getByText(/Kali was turned off, paused or restarted since\. Save again for a new space check\./)).toBeTruthy()
    // the refused save only
    expect(saveState).toHaveBeenCalledTimes(1)
  })

  it('keeps Save anyway when Kali is only reported running again', async () => {
    const saveState = refusedOnce()
    const { vmm, user } = await kaliRunning(saveState)
    await user.click(saveButton())
    await screen.findByRole('button', { name: 'Save anyway' })
    // resume on a running VM: the mock sends the same running status again, like a status poll
    await act(async () => {
      await vmm.power('Kali', 'resume')
    })
    expect(screen.getByRole('button', { name: 'Save anyway' })).toBeTruthy()
    expect(screen.queryByText(/paused or restarted since/)).toBeNull()
  })
})
