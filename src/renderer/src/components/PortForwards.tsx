import { useEffect, useId, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { validPort, type PortForward } from '@shared/config'
import type { PortState } from '@shared/ipc'

interface Props {
  forwards: PortForward[]
  onChange: (f: PortForward[]) => void
  /** off while the VM runs, its own QEMU holds these ports then and every row would say "in use" */
  checkPorts: boolean
  /** every other VM in the library, to point out host ports they are set up to use too */
  others: { name: string; forwards: PortForward[] }[]
}

const PRESETS: { label: string; f: PortForward }[] = [
  { label: 'SSH', f: { proto: 'tcp', hostPort: 2222, guestPort: 22 } },
  { label: 'RDP', f: { proto: 'tcp', hostPort: 3389, guestPort: 3389 } },
  { label: 'HTTP', f: { proto: 'tcp', hostPort: 8080, guestPort: 80 } }
]

/** Problems with one row, or null. Exported so the Save button can block on it. */
export function forwardError(list: PortForward[], i: number): string | null {
  const f = list[i]
  if (!validPort(f.hostPort) || !validPort(f.guestPort)) return 'Ports go from 1 to 65535'
  if (list.some((o, j) => j < i && o.proto === f.proto && o.hostPort === f.hostPort)) return `${f.proto.toUpperCase()} ${f.hostPort} is used twice`
  return null
}

/**
 * "Kali also uses TCP 2222" when other VMs forward the same host port, or null. Only a note:
 * both VMs can be kept as long as they don't run at the same time.
 */
export function sharedText(f: PortForward, others: Props['others']): string | null {
  const names = others.filter((o) => o.forwards.some((g) => g.proto === f.proto && g.hostPort === f.hostPort)).map((o) => o.name)
  if (names.length === 0) return null
  const port = `${f.proto.toUpperCase()} ${f.hostPort}`
  if (names.length === 1) return `${names[0]} also uses ${port}`
  if (names.length === 2) return `${names[0]} and ${names[1]} also use ${port}`
  return `${names[0]} and ${names.length - 1} other VMs also use ${port}`
}

const takenText = {
  'in-use': 'In use on this PC right now',
  // nothing is listening, so "in use" would send the user looking for a program that isn't there
  reserved: 'Reserved by Windows, pick another port'
} as const

export default function PortForwards({ forwards, onChange, checkPorts, others }: Props) {
  // keyed "tcp:2222", the same port number can be free on one protocol and taken on the other
  const [taken, setTaken] = useState<Record<string, PortState>>({})
  const idBase = useId()

  // warn about host ports something else on this PC already has bound
  useEffect(() => {
    if (!checkPorts) {
      setTaken({})
      return
    }
    let live = true
    const valid = forwards.filter((f) => validPort(f.hostPort))
    Promise.all(valid.map(async (f) => [`${f.proto}:${f.hostPort}`, await window.vmm.portState(f.hostPort, f.proto)] as const)).then(
      (pairs) => live && setTaken(Object.fromEntries(pairs))
    )
    return () => {
      live = false
    }
  }, [forwards, checkPorts])

  const update = (i: number, patch: Partial<PortForward>) => onChange(forwards.map((f, j) => (j === i ? { ...f, ...patch } : f)))
  const add = (f: PortForward) => {
    let host = f.hostPort
    while (forwards.some((o) => o.proto === f.proto && o.hostPort === host)) host++
    onChange([...forwards, { ...f, hostPort: host }])
  }
  // an empty box is NaN while typing, so the row shows its error instead of jumping to 0
  const port = (v: string) => (v === '' ? Number.NaN : Number(v))
  const shown = (n: number) => (Number.isNaN(n) ? '' : n)

  return (
    <div className="forwards">
      {forwards.length > 0 && (
        <table className="fwd-table">
          <thead>
            <tr>
              <th>Protocol</th>
              <th>This PC (127.0.0.1)</th>
              <th>Guest port</th>
              <th>
                <span className="sr-only">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {forwards.map((f, i) => {
              const err = forwardError(forwards, i)
              const state = taken[`${f.proto}:${f.hostPort}`]
              const busy = !err && state !== undefined && state !== 'free' ? takenText[state] : null
              // taken on the PC says more than "set up on another VM", that VM may be the one holding it
              const shared = !err && !busy ? sharedText(f, others) : null
              const note = err ?? busy ?? shared
              const noteId = `${idBase}-${i}`
              // screen readers announce the row's problem with the port inputs, not only as a cell at the end
              const described = note ? noteId : undefined
              return (
                <tr key={i}>
                  <td>
                    <select aria-label="Protocol" value={f.proto} onChange={(e) => update(i, { proto: e.target.value as PortForward['proto'] })}>
                      <option value="tcp">TCP</option>
                      <option value="udp">UDP</option>
                    </select>
                  </td>
                  <td>
                    <input type="number" aria-label="Host port" aria-invalid={Boolean(err)} aria-describedby={described} min={1} max={65535} value={shown(f.hostPort)} onChange={(e) => update(i, { hostPort: port(e.target.value) })} />
                  </td>
                  <td>
                    <input type="number" aria-label="Guest port" aria-invalid={Boolean(err)} aria-describedby={described} min={1} max={65535} value={shown(f.guestPort)} onChange={(e) => update(i, { guestPort: port(e.target.value) })} />
                  </td>
                  <td>
                    <button className="icon-btn danger" aria-label="Remove forward" onClick={() => onChange(forwards.filter((_f, j) => j !== i))}>
                      <Trash2 size={14} />
                    </button>
                  </td>
                  {note && (
                    <td id={noteId} className={err ? 'prop-error' : busy ? 'warn-text' : 'note-text'}>
                      {note}
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      <div className="btn-row">
        <button className="btn small" onClick={() => add({ proto: 'tcp', hostPort: 10022, guestPort: 22 })}>
          <Plus size={13} /> Add
        </button>
        {PRESETS.map((p) => (
          <button key={p.label} className="btn small" onClick={() => add(p.f)}>
            {p.label}
          </button>
        ))}
      </div>
    </div>
  )
}
