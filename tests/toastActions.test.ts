import { describe, expect, it } from 'vitest'
import type { Toast } from '../src/renderer/src/components/Toasts'
import { SAVE_ANYWAY_NOTE, dropVmActions, staleSaveAnyway } from '../src/renderer/src/util'

const run = () => undefined
const saveAnyway = (vm: string, id: number): Toast => ({
  id,
  kind: 'error',
  title: `Could not save ${vm}`,
  body: 'needs about 8 GB free\n\nThe check is an estimate',
  action: { label: 'Save anyway', closes: true, run, vm, stale: `needs about 8 GB free\n\n${vm} was turned off since.` }
})

describe('dropping the actions offered for a VM', () => {
  it('takes the button off and shows the stale message instead of the old one', () => {
    const [t] = dropVmActions([saveAnyway('Kali', 1)], 'Kali')
    expect(t.action).toBeUndefined()
    // replaced, not appended: the text about Save anyway goes with the button
    expect(t.body).toBe('needs about 8 GB free\n\nKali was turned off since.')
    expect(t.title).toBe('Could not save Kali')
  })

  it("leaves other VMs' toasts and actions that aren't tied to a VM alone", () => {
    const folder: Toast = { id: 3, kind: 'info', title: 'note', action: { label: 'Show in folder', run } }
    const items = [saveAnyway('Kali', 1), saveAnyway('Debian', 2), folder]
    const out = dropVmActions(items, 'Kali')
    expect(out[0].action).toBeUndefined()
    expect(out[1]).toBe(items[1])
    expect(out[2]).toBe(items[2])
  })

  it('gives the same array back when there is nothing to drop, so React skips the update', () => {
    const items = [saveAnyway('Debian', 2)]
    expect(dropVmActions(items, 'Kali')).toBe(items)
  })

  it('keeps the message when the action has no stale text', () => {
    const plain: Toast = { id: 4, kind: 'error', title: 't', body: 'b', action: { label: 'x', run, vm: 'Kali' } }
    const noBody: Toast = { id: 5, kind: 'error', title: 't', action: { label: 'x', run, vm: 'Kali', stale: 'gone' } }
    const [a, b] = dropVmActions([plain, noBody], 'Kali')
    expect(a.body).toBe('b')
    expect(a.action).toBeUndefined()
    expect(b.body).toBe('gone')
  })

  it('builds the Save anyway stale message from the space message, without the Save anyway note', () => {
    const msg = staleSaveAnyway('Kali', "Saving needs about 9 GB free on C:\\, there's 3 GB.")
    expect(msg).toMatch(/^Saving needs about 9 GB/)
    expect(msg).toMatch(/Kali was turned off, paused or restarted since/)
    expect(msg).not.toContain(SAVE_ANYWAY_NOTE)
  })
})
