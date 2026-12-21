import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import App from '@renderer/App'
import { when } from '@renderer/util'
import { defaultConfig } from '@shared/config'
import { resumeHardware, type ResumeHardware } from '@shared/ipc'
import { installVmm } from './vmm'
import { renderApp } from './app'

// in the mock, Windows 11 starts out put away hibernated and Kali doesn't

// 3 Dec 2026, 14:05 local time, shown the way the profile dates are
const AT = new Date(2026, 11, 3, 14, 5).getTime()

async function openVm(name: string, hibernated: boolean, at: number | null = AT, hardware: ResumeHardware | null = null) {
  const vmm = installVmm({ hibernated: async (n) => (hibernated && n === name ? { at, hardware } : null) })
  const save = vi.spyOn(vmm, 'save')
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  const user = userEvent.setup()
  render(<App />)
  const library = within(await screen.findByRole('listbox', { name: 'Virtual machines' }))
  await user.click(await library.findByRole('option', { name: new RegExp(`^${name}`) }))
  return { user, save, confirm }
}

describe('a VM put away hibernated', () => {
  it('says so on the Summary tab', async () => {
    await openVm('Windows 11', true)
    expect(await screen.findByText(/^The guest hibernated on .*\. Power on resumes what was open$/)).toBeTruthy()
  })

  it('says when the guest hibernated (#271)', async () => {
    await openVm('Windows 11', true)
    expect(await screen.findByText(`The guest hibernated on ${when(AT)}. Power on resumes what was open`)).toBeTruthy()
  })

  it('leaves the time out when the marker has none', async () => {
    await openVm('Windows 11', true, null)
    expect(await screen.findByText('The guest hibernated. Power on resumes what was open')).toBeTruthy()
  })

  it('shows nothing extra for a VM that is just off', async () => {
    await openVm('Kali', false)
    await screen.findByText('Guest OS')
    expect(screen.queryByText(/The guest hibernated/)).toBeNull()
  })

  it('warns on the Hardware tab before memory is changed, and asks before saving', async () => {
    const { user, save, confirm } = await openVm('Windows 11', true)
    await screen.findByText(/^The guest hibernated on .*\. Power on resumes what was open$/)
    await user.click(screen.getByRole('tab', { name: 'Hardware' }))
    const [, ram] = screen.getAllByRole('slider')
    // the live region is there, empty, before anything is changed, so the warning gets announced
    // the sliders' <output>s are status regions too
    const region = screen.getAllByRole('status').find((r) => r.tagName === 'DIV' && r.closest('.hardware'))!
    expect(region.textContent).toBe('')
    fireEvent.change(ram, { target: { value: '8192' } })
    const warning = screen.getByText(/Changing the memory from what it hibernated with can make it fail to resume/)
    expect(warning).toBe(region)
    expect(warning.textContent).toMatch(/^Windows 11 is hibernated with its session saved on its disk\./)
    expect(warning.getAttribute('role')).toBe('status')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/Changing the memory from what it hibernated with can make it fail to resume[\s\S]*Save the changes anyway\?$/))
    // answered no
    expect(save).not.toHaveBeenCalled()
  })

  it('saves without asking when only safe things change', async () => {
    const { user, save, confirm } = await openVm('Windows 11', true)
    await screen.findByText(/^The guest hibernated on .*\. Power on resumes what was open$/)
    await user.click(screen.getByRole('tab', { name: 'Hardware' }))
    const name = screen.getByDisplayValue('Windows 11')
    await user.clear(name)
    await user.type(name, 'Win 11')
    expect(screen.queryByText(/can make it fail to resume/)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(confirm).not.toHaveBeenCalled()
    expect(save).toHaveBeenCalled()
  })

  it("doesn't warn about hardware changes when the VM isn't hibernated", async () => {
    const { user, save, confirm } = await openVm('Kali', false)
    await user.click(await screen.findByRole('tab', { name: 'Hardware' }))
    const [, ram] = screen.getAllByRole('slider')
    fireEvent.change(ram, { target: { value: '4096' } })
    expect(screen.queryByText(/can make it fail to resume/)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(confirm).not.toHaveBeenCalled()
    expect(save).toHaveBeenCalled()
  })
})

describe('comparing with the hardware it hibernated with (#260)', () => {
  // the mock's Windows 11 is saved with 8 cores, 16 GB and UEFI; say it hibernated with 8 GB
  const hibernatedWith = async (): Promise<ResumeHardware> => ({
    ...resumeHardware({ ...defaultConfig('Windows 11', 'C:\\VMs\\disks'), cpus: 8, firmware: 'uefi' }),
    ramMB: 8192
  })

  it('says on the Summary that the memory changed since it hibernated', async () => {
    await openVm('Windows 11', true, AT, await hibernatedWith())
    expect(await screen.findByText(/^The guest hibernated on .*, and its memory changed since\. Power on may not resume what was open/)).toBeTruthy()
  })

  it('keeps warning on the Hardware tab after the risky change was saved', async () => {
    const { user } = await openVm('Windows 11', true, AT, await hibernatedWith())
    await user.click(await screen.findByRole('tab', { name: 'Hardware' }))
    expect(screen.getByText(/Changing the memory from what it hibernated with can make it fail to resume/)).toBeTruthy()
  })

  it('stops warning when the change is undone, and saves that without asking', async () => {
    const { user, save, confirm } = await openVm('Windows 11', true, AT, await hibernatedWith())
    await user.click(await screen.findByRole('tab', { name: 'Hardware' }))
    const [, ram] = screen.getAllByRole('slider')
    fireEvent.change(ram, { target: { value: '8192' } })
    expect(screen.queryByText(/can make it fail to resume/)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(confirm).not.toHaveBeenCalled()
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ ramMB: 8192 }), 'Windows 11')
  })

  it("doesn't ask again about the saved change when something safe is edited", async () => {
    const { user, save, confirm } = await openVm('Windows 11', true, AT, await hibernatedWith())
    await user.click(await screen.findByRole('tab', { name: 'Hardware' }))
    const name = screen.getByDisplayValue('Windows 11')
    await user.clear(name)
    await user.type(name, 'Win 11')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(confirm).not.toHaveBeenCalled()
    expect(save).toHaveBeenCalled()
  })

  it('asks again when the edit changes the memory once more', async () => {
    const { user, confirm } = await openVm('Windows 11', true, AT, await hibernatedWith())
    await user.click(await screen.findByRole('tab', { name: 'Hardware' }))
    const [, ram] = screen.getAllByRole('slider')
    fireEvent.change(ram, { target: { value: '12288' } })
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(confirm).toHaveBeenCalledTimes(1)
  })
})

describe('cloning a VM put away hibernated', () => {
  it('has the note in the dialog as soon as it opens', async () => {
    const { user } = await openVm('Windows 11', true)
    await screen.findByText(/^The guest hibernated on .*\. Power on resumes what was open$/)
    await user.click(screen.getByRole('button', { name: /^Clone/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Clone Windows 11' })
    // read before the dialog opens, so it doesn't pop in under the pointer
    expect(within(dialog).getByText(/Windows 11 is hibernated\. The clone gets the same saved session/)).toBeTruthy()
  })

  it('gives the clone the saved session too', async () => {
    // the mock's own hibernated(), which marks a clone like the backend does
    const { user } = await renderApp()
    const library = within(screen.getByRole('listbox', { name: 'Virtual machines' }))
    await user.click(library.getByRole('option', { name: /^Windows 11/ }))
    await screen.findByText(/^The guest hibernated on .*\. Power on resumes what was open$/)
    await user.click(screen.getByRole('button', { name: /^Clone/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Clone Windows 11' })
    await user.click(within(dialog).getByRole('button', { name: 'Clone' }))
    await screen.findByText('Cloned to Windows 11 copy', undefined, { timeout: 3000 })
    expect(await library.findByRole('option', { name: /^Windows 11 copy/ })).toBeTruthy()
    expect(await screen.findByText(/^The guest hibernated on .*\. Power on resumes what was open$/)).toBeTruthy()
  })

  it('has no note for a VM that is just off', async () => {
    const { user } = await openVm('Kali', false)
    await screen.findByText('Guest OS')
    await user.click(screen.getByRole('button', { name: /^Clone/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Clone Kali' })
    expect(within(dialog).queryByText(/hibernated/)).toBeNull()
  })
})
