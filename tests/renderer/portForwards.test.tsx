import { useState } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { PortForward } from '@shared/config'
import type { PortState } from '@shared/ipc'
import PortForwards, { type OtherVm } from '@renderer/components/PortForwards'
import { installVmm } from './vmm'

/** the list lives in Hardware's form state, here in a wrapper so onChange really updates it */
function Form({ start, checkPorts = true, others = [] }: { start: PortForward[]; checkPorts?: boolean; others?: OtherVm[] }) {
  const [forwards, setForwards] = useState(start)
  return (
    <>
      <PortForwards forwards={forwards} onChange={setForwards} checkPorts={checkPorts} others={others} />
      <output data-testid="list">{forwards.map((f) => `${f.proto}:${f.hostPort}>${f.guestPort}`).join(' ')}</output>
    </>
  )
}

const list = () => screen.getByTestId('list').textContent

/** a portState whose answers wait until release() is called, so the test can act while a pick runs */
function heldPortState(answer: (port: number) => PortState = () => 'free') {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const portState = vi.fn(async (port: number) => {
    await gate
    return answer(port)
  })
  return { portState, release: () => act(async () => release()) }
}

describe('adding a port forward', () => {
  it('adds one row for a double click', async () => {
    const portState = vi.fn(async (): Promise<PortState> => 'free')
    installVmm({ portState })
    const user = userEvent.setup()
    render(<Form start={[]} />)
    await user.dblClick(screen.getByRole('button', { name: 'SSH' }))
    await waitFor(() => expect(list()).toBe('tcp:2222>22'))
    // give a second add every chance to land
    await act(async () => new Promise((r) => setTimeout(r, 50)))
    expect(list()).toBe('tcp:2222>22')
  })

  it('keeps a port typed while the pick was running', async () => {
    const { portState, release } = heldPortState()
    installVmm({ portState })
    const user = userEvent.setup()
    render(<Form start={[{ proto: 'tcp', hostPort: 8080, guestPort: 80 }]} />)
    await user.click(screen.getByRole('button', { name: 'SSH' }))
    // the pick is waiting on the PC, edit the existing row meanwhile
    const host = screen.getAllByRole('spinbutton', { name: 'Host port' })[0]
    await user.clear(host)
    await user.type(host, '8081')
    expect(list()).toBe('tcp:8081>80')
    await release()
    await waitFor(() => expect(list()).toBe('tcp:8081>80 tcp:2222>22'))
  })

  it('keeps focus on the clicked button and marks it aria-disabled while it runs', async () => {
    const { portState, release } = heldPortState()
    installVmm({ portState })
    const user = userEvent.setup()
    render(<Form start={[]} />)
    const ssh = screen.getByRole('button', { name: 'SSH' })
    await user.click(ssh)
    expect(ssh.getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByRole('button', { name: 'RDP' }).getAttribute('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(ssh)
    await release()
    await waitFor(() => expect(list()).toBe('tcp:2222>22'))
    expect(ssh.getAttribute('aria-disabled')).toBe('false')
    expect(document.activeElement).toBe(ssh)
  })

  it('ignores another preset clicked while a pick runs', async () => {
    const { portState, release } = heldPortState()
    installVmm({ portState })
    const user = userEvent.setup()
    render(<Form start={[]} />)
    await user.click(screen.getByRole('button', { name: 'SSH' }))
    await user.click(screen.getByRole('button', { name: 'RDP' }))
    await release()
    await waitFor(() => expect(list()).toBe('tcp:2222>22'))
    await act(async () => new Promise((r) => setTimeout(r, 50)))
    expect(list()).toBe('tcp:2222>22')
  })

  it('still adds a row from the keyboard', async () => {
    installVmm({ portState: async () => 'free' })
    const user = userEvent.setup()
    render(<Form start={[]} />)
    screen.getByRole('button', { name: 'SSH' }).focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(list()).toBe('tcp:2222>22'))
  })

  it('skips ports taken on the PC and ports other VMs use', async () => {
    // 3389 is taken on the PC, 3390 is set up on another VM
    const portState = vi.fn(async (port: number): Promise<PortState> => (port === 3389 ? 'in-use' : 'free'))
    installVmm({ portState })
    const user = userEvent.setup()
    render(<Form start={[]} others={[{ name: 'Windows 11', forwards: [{ proto: 'tcp', hostPort: 3390, guestPort: 3389 }], status: 'off' }]} />)
    await user.click(screen.getByRole('button', { name: 'RDP' }))
    await waitFor(() => expect(list()).toBe('tcp:3391>3389'))
    expect(portState).not.toHaveBeenCalledWith(3390, 'tcp')
  })

  it("doesn't ask the PC while the VM runs and takes the preset's own port", async () => {
    const portState = vi.fn(async (): Promise<PortState> => 'in-use')
    installVmm({ portState })
    const user = userEvent.setup()
    render(<Form start={[]} checkPorts={false} />)
    await user.click(screen.getByRole('button', { name: 'RDP' }))
    await waitFor(() => expect(list()).toBe('tcp:3389>3389'))
    expect(portState).not.toHaveBeenCalled()
  })
})
