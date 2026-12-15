import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import App from '@renderer/App'
import { installVmm } from './vmm'

// the mock's library: Kali, Parrot Home, Windows 11, in that order. Kali is selected first

async function renderApp() {
  const vmm = installVmm()
  const start = vi.spyOn(vmm, 'start')
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  const user = userEvent.setup()
  render(<App />)
  await within(await screen.findByRole('listbox', { name: 'Virtual machines' })).findByRole('option', { name: /Kali/ })
  return { vmm, start, confirm, user }
}

// scoped to the library, the wizard has options of its own
const library = () => within(screen.getByRole('listbox', { name: 'Virtual machines' }))
const row = (name: string) => library().getByRole('option', { name: new RegExp(`^${name}`) })
const selectedName = () => library().getByRole('option', { selected: true }).querySelector('.row-name')?.textContent

describe('keyboard shortcuts', () => {
  it('moves through the library with the arrows when focus is in it', async () => {
    const { user } = await renderApp()
    row('Kali').focus()
    await user.keyboard('{ArrowDown}')
    expect(selectedName()).toBe('Parrot Home')
    // focus follows, so the next arrow goes on from there
    expect(document.activeElement).toBe(row('Parrot Home'))
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(selectedName()).toBe('Windows 11')
    await user.keyboard('{ArrowUp}')
    expect(selectedName()).toBe('Parrot Home')
  })

  it('leaves the arrows alone outside the library (#89)', async () => {
    const { user } = await renderApp()
    // a tab in the detail pane, where the arrows belong to the page
    const tab = screen.getAllByRole('tab')[0]
    tab.focus()
    expect(document.activeElement).toBe(tab)
    await user.keyboard('{ArrowDown}')
    expect(selectedName()).toBe('Kali')
  })

  it('moves through the filtered list from the filter box', async () => {
    const { user } = await renderApp()
    await user.click(screen.getByRole('textbox', { name: 'Filter virtual machines' }))
    await user.keyboard('a')
    expect(library().getAllByRole('option').map((o) => o.querySelector('.row-name')?.textContent)).toEqual(['Kali', 'Parrot Home'])
    await user.keyboard('{ArrowDown}')
    expect(selectedName()).toBe('Parrot Home')
    // the end of the filtered list, Windows 11 is hidden
    await user.keyboard('{ArrowDown}')
    expect(selectedName()).toBe('Parrot Home')
    await user.keyboard('{ArrowUp}')
    expect(selectedName()).toBe('Kali')
  })

  it('focuses the filter with Ctrl+F', async () => {
    const { user } = await renderApp()
    await user.keyboard('{Control>}f{/Control}')
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Filter virtual machines' }))
  })

  it('powers on the selected VM with Ctrl+Enter', async () => {
    const { user, start } = await renderApp()
    await user.keyboard('{Control>}{Enter}{/Control}')
    await waitFor(() => expect(start).toHaveBeenCalledWith('Kali', expect.anything()))
  })

  it('ignores the shortcuts while a dialog is open', async () => {
    const { user, start, confirm } = await renderApp()
    await user.keyboard('{Control>}n{/Control}')
    const wizard = await screen.findByRole('dialog')
    await user.keyboard('{Control>}{Enter}{/Control}')
    await user.keyboard('{Control>}f{/Control}')
    row('Kali').focus()
    await user.keyboard('{ArrowDown}{Delete}')
    expect(start).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
    expect(selectedName()).toBe('Kali')
    expect(wizard.isConnected).toBe(true)
  })

  it('asks before removing the selected VM on Delete', async () => {
    const { user, confirm, vmm } = await renderApp()
    const remove = vi.spyOn(vmm, 'remove')
    row('Kali').focus()
    await user.keyboard('{Delete}')
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Remove "Kali" from the library?'))
    // answered no
    expect(remove).not.toHaveBeenCalled()
  })

  it('ignores Delete while typing', async () => {
    const { user, confirm } = await renderApp()
    await user.click(screen.getByRole('textbox', { name: 'Filter virtual machines' }))
    await user.keyboard('ka{Delete}')
    expect(confirm).not.toHaveBeenCalled()
  })

  it('ignores Delete while the VM runs', async () => {
    const { user, confirm, vmm } = await renderApp()
    await act(async () => {
      await vmm.start('Kali')
    })
    await within(row('Kali')).findByText('Running', undefined, { timeout: 2000 })
    row('Kali').focus()
    await user.keyboard('{Delete}')
    expect(confirm).not.toHaveBeenCalled()
  })
})
