import { useEffect, useId, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { validPort, type PortForward } from '@shared/config'
import type { PortState, VmStatus } from '@shared/ipc'

interface Props {
  forwards: PortForward[]
  onChange: (f: PortForward[]) => void
  /** off while the VM runs, its own QEMU holds these ports then and every row would say "in use" */
  checkPorts: boolean
  /** every other VM in the library, to point out host ports they are set up to use too */
  others: OtherVm[]
}

/** another VM in the library. Any status but off means its QEMU is up and holds its forwarded ports */
export interface OtherVm {
  name: string
  forwards: PortForward[]
  status?: VmStatus
}

const isUp = (o: OtherVm) => o.status !== undefined && o.status !== 'off'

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

/**
 * "Kali is running and has this port" when a running VM forwards the same host port, or null.
 * For a row whose port is in use: that VM is almost always what holds it, and it's the same
 * VM Power on names when it refuses.
 */
export function holderText(f: PortForward, others: Props['others']): string | null {
  const holder = others.find((o) => isUp(o) && o.forwards.some((g) => g.proto === f.proto && g.hostPort === f.hostPort))
  return holder ? `${holder.name} is running and has this port` : null
}

/** How many ports a new row asks the PC about before it settles for one no VM uses. */
export const PRESET_TRIES = 20

/**
 * The host port a new row starts on: the preset's own port, or the next one up that this VM
 * and the other VMs don't forward and that is free on this PC. Other VMs' ports are skipped
 * even when they're free right now, they are only free while that VM is off. `state` is null
 * while the PC can't be asked (the VM is running). After PRESET_TRIES taken ports it stops
 * asking and takes the first port no VM uses, and the row shows why it's taken.
 */
export async function presetPort(
  f: PortForward,
  mine: PortForward[],
  others: Props['others'],
  state: ((port: number, proto: PortForward['proto']) => Promise<PortState>) | null
): Promise<number> {
  const used = new Set([...mine, ...others.flatMap((o) => o.forwards)].filter((g) => g.proto === f.proto).map((g) => g.hostPort))
  let first: number | null = null
  let tries = 0
  for (let port = f.hostPort; port <= 65535; port++) {
    if (used.has(port)) continue
    first ??= port
    if (!state || tries >= PRESET_TRIES) return first
    tries++
    // a check that fails says nothing about the port, take it and let the row's own check speak
    const s = await state(port, f.proto).catch(() => 'free' as const)
    if (s === 'free') return port
  }
  return first ?? f.hostPort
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

  // another VM starting or stopping takes or frees ports, so the rows are checked again then. By
  // status, not only on/off: at 'starting' its QEMU may not have bound the ports yet
  const runningOthers = JSON.stringify(others.filter(isUp).map((o) => [o.name, o.status]))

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
  }, [forwards, checkPorts, runningOthers])

  // asking the PC about ports takes a moment. Rows typed meanwhile must not be lost, so the new
  // row is added to the list as it is when the answer comes, and a second click waits its turn
  const latest = useRef(forwards)
  latest.current = forwards
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  // aria-disabled, not disabled: disabling the button that was just pressed drops keyboard focus.
  // The ref is the real guard, a double click lands before the state update renders
  const [adding, setAdding] = useState(false)
  const addingNow = useRef(false)

  // the ref only covers a pick that is still running. Asking the PC is quick, so the second click
  // of a double click usually comes after the first row is in and would add another one on the
  // next port. detail is 2 for that click. Enter and Space give 0, so each press still adds a row
  // (holding Enter down repeats the click and adds one per repeat, like any held key)
  const addClick = (e: ReactMouseEvent, f: PortForward) => {
    if (e.detail > 1) return
    add(f)
  }
  const update = (i: number, patch: Partial<PortForward>) => onChange(forwards.map((f, j) => (j === i ? { ...f, ...patch } : f)))
  const add = async (f: PortForward) => {
    if (addingNow.current) return
    addingNow.current = true
    setAdding(true)
    try {
      const host = await presetPort(f, latest.current, others, checkPorts ? (p, proto) => window.vmm.portState(p, proto) : null)
      if (mounted.current) onChange([...latest.current, { ...f, hostPort: host }])
    } finally {
      addingNow.current = false
      if (mounted.current) setAdding(false)
    }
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
              const busy = err || state === undefined || state === 'free' ? null : (state === 'in-use' && holderText(f, others)) || takenText[state]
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
        <button className="btn small" aria-disabled={adding} onClick={(e) => addClick(e, { proto: 'tcp', hostPort: 10022, guestPort: 22 })}>
          <Plus size={13} /> Add
        </button>
        {PRESETS.map((p) => (
          <button key={p.label} className="btn small" aria-disabled={adding} onClick={(e) => addClick(e, p.f)}>
            {p.label}
          </button>
        ))}
      </div>
    </div>
  )
}
