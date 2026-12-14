import { describe, expect, it } from 'vitest'
import { hibernateEndToast } from '../src/renderer/src/util'

describe('hibernateEndToast', () => {
  it('confirms a save the guest finished', () => {
    expect(hibernateEndToast('Kali', 'guest')).toMatchObject({ kind: 'ok', title: 'Saved Kali', sticky: false })
  })

  it('says an interrupted save saved nothing', () => {
    const t = hibernateEndToast('Kali', 'host')
    expect(t).toMatchObject({ kind: 'error', title: "Kali's save was interrupted" })
    expect(t.body).toMatch(/Nothing was saved/)
  })

  it('keeps a timeout up and points at the guest log', () => {
    const t = hibernateEndToast('Kali', 'timeout')
    expect(t).toMatchObject({ kind: 'error', title: "Kali didn't finish saving", sticky: true })
    expect(t.body).toMatch(/after 5 minutes/)
    expect(t.body).toMatch(/journalctl -b -u systemd-hibernate\.service/)
    expect(t.body).toMatch(/Save state can be tried again/)
  })
})
