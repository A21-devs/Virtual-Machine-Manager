import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { VmmApi } from '@shared/ipc'
import App from '@renderer/App'
import { installVmm } from './vmm'

/**
 * Renders the whole App on a fresh mock (see installVmm) and waits until the library has loaded,
 * so a test starts with Kali selected. Returns the mock and a user-event instance.
 */
export async function renderApp(overrides: Partial<VmmApi> = {}) {
  const vmm = installVmm(overrides)
  const user = userEvent.setup()
  render(<App />)
  await within(await screen.findByRole('listbox', { name: 'Virtual machines' })).findByRole('option', { name: /^Kali/ })
  return { vmm, user }
}
