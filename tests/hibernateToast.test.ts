import { describe, expect, it } from 'vitest'
import { hibernateEndToast } from '../src/renderer/src/util'

describe('hibernateEndToast', () => {
  it('confirms a save the guest finished', () => {
    expect(hibernateEndToast('Kali', 'guest')).toMatchObject({ kind: 'ok', title: 'Saved Kali' })
  })

  it('confirms a save the guest finished after the timeout', () => {
    const t = hibernateEndToast('Kali', 'late')
    expect(t).toMatchObject({ kind: 'ok', title: 'Saved Kali after all' })
    expect(t.body).toMatch(/most likely because it finished saving\. Power on brings it back/)
    // a shutdown from inside the guest looks the same to QEMU
    expect(t.body).toMatch(/If it was shut down from inside the guest instead, Power on starts it fresh/)
  })

  it('says an interrupted save saved nothing', () => {
    const t = hibernateEndToast('Kali', 'host')
    expect(t).toMatchObject({ kind: 'error', title: "Kali's save was interrupted" })
    expect(t.body).toMatch(/Nothing was saved/)
  })

  it('reports a timeout as an error, which stays up, and points at the guest log', () => {
    const t = hibernateEndToast('Kali', 'timeout')
    expect(t).toMatchObject({ kind: 'error', title: "Kali didn't finish saving" })
    // it can still finish late, so it doesn't claim nothing was saved
    expect(t.body).toMatch(/Nothing has been saved so far/)
    // and that the app keeps watching for that
    expect(t.body).toMatch(/If it turns itself off in the next 25 minutes, the app tells you the save went through after all/)
    expect(t.body).toMatch(/after 5 minutes/)
    expect(t.body).toMatch(/journalctl -b -u systemd-hibernate\.service/)
    expect(t.body).toMatch(/Save state can be tried again/)
  })
})
