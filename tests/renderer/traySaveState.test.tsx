import { act, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { noRoomError, type SaveStateResult } from '@shared/ipc'
import { renderApp } from './app'

/** renders App with a fake tray: returns what Save state in the tray menu would send */
async function withTray(saveState: (name: string, anyway?: boolean) => Promise<SaveStateResult>) {
  let fromTray: (name: string) => void = () => undefined
  const showWindow = vi.fn(async () => undefined)
  const app = await renderApp({
    saveState,
    showWindow,
    onTraySaveState: (cb) => {
      fromTray = cb
      return () => undefined
    }
  })
  return { ...app, showWindow, tray: (name: string) => act(async () => fromTray(name)) }
}

describe('Save state from the tray menu (#93)', () => {
  it("runs the toolbar's save and keeps the window hidden when nothing needs an answer", async () => {
    const saveState = vi.fn(async (): Promise<SaveStateResult> => ({ method: 'hibernate' }))
    const { tray, showWindow } = await withTray(saveState)
    await tray('Kali')
    expect(saveState).toHaveBeenCalledWith('Kali', false)
    expect(await screen.findByText('Saving Kali')).toBeTruthy()
    expect(showWindow).not.toHaveBeenCalled()
  })

  it('shows the window for the guest setup dialog', async () => {
    const { tray, showWindow } = await withTray(async () => ({ method: 'needs-setup', reason: 'Guest agent not answering' }))
    await tray('Kali')
    await waitFor(() => expect(showWindow).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('dialog')).toBeTruthy()
  })

  it('shows the window for Save anyway, and for any other error', async () => {
    const room = "Saving the running session needs about 4.5 GB free on C:, there's 1.2 GB."
    const { tray, showWindow } = await withTray(async (name) => {
      if (name === 'Kali') throw noRoomError(room)
      throw new Error('QMP connection closed')
    })
    await tray('Kali')
    expect(await screen.findByRole('button', { name: 'Save anyway' })).toBeTruthy()
    await tray('Parrot Home')
    expect(await screen.findByText('QMP connection closed')).toBeTruthy()
    expect(showWindow).toHaveBeenCalledTimes(2)
  })

  it('ignores a VM the window does not know', async () => {
    const saveState = vi.fn(async (): Promise<SaveStateResult> => ({ method: 'hibernate' }))
    const { tray } = await withTray(saveState)
    await tray('Gone')
    expect(saveState).not.toHaveBeenCalled()
  })
})
