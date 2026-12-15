import { useCallback, useEffect, useState } from 'react'
import { Camera, Pencil, Play, Trash2 } from 'lucide-react'
import type { VmConfig } from '@shared/config'
import { splitNoRoom, type Profile, type VmStatus, type VmWork } from '@shared/ipc'
import type { PushToast } from './Toasts'
import { SAVE_ANYWAY_NOTE, errText, staleSaveAnyway, when, workLabel } from '../util'

interface Props {
  vm: VmConfig
  status: VmStatus
  /**
   * what the backend says is running on this VM. The tab's own busy state is lost when another
   * VM is selected and this one comes back, this isn't
   */
  work: VmWork | null
  /** for a launch or delete, which profile it is. Marks the right row after the tab was remounted */
  workTag: string | null
  toast: PushToast
  /** the guest agent didn't answer, show the one-time setup */
  onNeedsSetup: (reason: string) => void
  /** why the VM can't start because its disk isn't back in place, see diskHolds */
  diskHold: string | null
  /** off with a hibernated session on its disk: a profile saved now keeps that session */
  hibernated: boolean
}

const KIND: Record<Profile['kind'], string> = {
  session: 'everything that was open',
  full: 'memory + disk',
  disk: 'disk only, boots fresh'
}

export default function Profiles({ vm, status, work, workTag, toast, onNeedsSetup, diskHold, hibernated }: Props) {
  const [list, setList] = useState<Profile[] | null>(null)
  const [label, setLabel] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const off = status === 'off'
  // started here, or still running from before this tab was last shown, or disk work
  const held = busy !== null || work !== null
  // off saves the disk only. Starting or paused can't do either yet.
  // a held VM's disk isn't at its path, the backend refuses all three with the same reason
  const canTake = (status === 'running' || off) && label.trim() !== '' && !held && diskHold === null

  const load = useCallback(async () => {
    try {
      setList(await window.vmm.profiles(vm.name))
    } catch (e) {
      setList([])
      toast('error', 'Could not read profiles', errText(e))
    }
  }, [vm.name, toast])

  // saving and launching turn the VM off and on again, so reload on every status change.
  // A disk-only save doesn't change the status, it shows up when its work ends
  useEffect(() => {
    load()
  }, [load, status, work])

  /** saveAnyway: offered when the free space check refused a save of the running VM */
  async function act(key: string, fn: () => Promise<unknown>, ok?: string, saveAnyway?: () => void) {
    setBusy(key)
    try {
      await fn()
      if (ok) toast('ok', ok)
    } catch (e) {
      const msg = errText(e)
      const room = splitNoRoom(msg)
      if (msg.startsWith('needs-guest-setup')) onNeedsSetup(msg.replace(/^needs-guest-setup:\s*/, ''))
      else if (room !== null && saveAnyway) {
        // tied to the VM's state: turned off or booted again since, the refusal no longer applies
        const action = { label: 'Save anyway', closes: true, run: saveAnyway, vm: vm.name, stale: staleSaveAnyway(vm.name, room) }
        toast('error', 'Not enough free space', `${room}\n\n${SAVE_ANYWAY_NOTE}`, { action })
      }
      else toast('error', 'That did not work', room ?? msg)
    } finally {
      setBusy(null)
      load()
    }
  }

  const save = () => take(label.trim(), note, false)

  // Save anyway repeats the save with the name and note it was asked with, not what the fields hold by then
  const take = (name: string, noteText: string, anyway: boolean) => {
    // the key says which kind of save is running, the status flips to off and back during a session save
    const wasOff = off
    act(
      wasOff ? 'take-disk' : 'take',
      async () => {
        await window.vmm.takeProfile(vm.name, name, noteText, anyway)
        // only what was saved. After a Save anyway the fields can hold something typed since
        setLabel((cur) => (cur.trim() === name ? '' : cur))
        setNote((cur) => (cur === noteText ? '' : cur))
      },
      wasOff ? `Saved "${name}"` : `Saved "${name}". ${vm.name} is coming back up.`,
      anyway ? undefined : () => take(name, noteText, true)
    )
  }

  function launch(p: Profile) {
    if (!off && !confirm(`${vm.name} is on. Turn it off and launch "${p.label}"? Anything not saved in a profile is lost.`)) return
    act(`l${p.tag}`, () => window.vmm.launchProfile(vm.name, p.tag, !off), `Launching "${p.label}"`)
  }

  const savingSession = busy === 'take'
  // work this tab didn't start, or started before it was last unmounted. For a launch or delete
  // the backend says which profile, so its row can show it. Every button waits either way
  const otherWork = busy === null && work !== null
  const workProfile = otherWork && workTag ? list?.find((p) => p.tag === workTag) : undefined
  /** what is happening to this row's profile, whoever started it */
  const rowWork = (p: Profile): 'launching' | 'removing' | null =>
    busy === `l${p.tag}` || (otherWork && work === 'launching' && workTag === p.tag)
      ? 'launching'
      : busy === `d${p.tag}` || (otherWork && work === 'removing' && workTag === p.tag)
        ? 'removing'
        : null
  const hint = diskHold
    ? `Not possible until its disk is back in place. ${diskHold}`
    : otherWork
      ? `${workLabel[work]}${workProfile ? ` "${workProfile.label}"` : ''} on ${vm.name}. Wait for it to finish.`
      : status === 'running' || savingSession
        ? `Saves everything that's open in ${vm.name}. It closes for a moment while it saves, then comes right back. Launch the profile any time to return to exactly this point.`
        : status === 'paused'
          ? `${vm.name} is paused. Resume it to save a profile, a paused guest can't save itself.`
          : status === 'starting'
            ? `${vm.name} is starting. Wait until it's up to save a profile.`
            : hibernated
              ? `${vm.name} is hibernated, so this saves its disk with the session on it. Launching it later resumes that session.`
              : `${vm.name} is off, so this saves the disk only. Launching it later boots fresh from that point. Power it on first to save everything that's open.`

  return (
    <div className="profiles">
      <section className="panel">
        <h2>Save a profile</h2>
        <p className={diskHold ? 'warn-text' : 'muted'}>{hint}</p>
        <div className="profile-form">
          <input
            placeholder="Name, e.g. tools set up"
            aria-label="Profile name"
            value={label}
            maxLength={80}
            disabled={held || diskHold !== null}
            onChange={(e) => setLabel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || !canTake) return
              // otherwise the same keypress clicks whatever a dialog opened by save() focuses
              e.preventDefault()
              save()
            }}
          />
          <input placeholder="Note (optional)" aria-label="Profile note" value={note} disabled={held || diskHold !== null} onChange={(e) => setNote(e.target.value)} />
          <button className="btn primary" disabled={!canTake} onClick={save}>
            <Camera size={14} /> {busy === 'take' || busy === 'take-disk' || (otherWork && work === 'saving') ? 'Saving…' : 'Save profile'}
          </button>
        </div>
        {savingSession && <p className="muted saving-note">{vm.name} is writing everything to its disk. This can take a minute with a lot of RAM.</p>}
      </section>

      <section>
        <h2 className="section-title">
          Profiles {list && list.length > 0 && <span className="count">{list.length}</span>}
        </h2>
        {list === null ? (
          <p className="muted">Loading…</p>
        ) : list.length === 0 ? (
          <p className="muted">No profiles yet.</p>
        ) : (
          <ul className="profile-list">
            {list.map((p) => (
              <li key={p.tag} className="profile-card" aria-busy={rowWork(p) !== null}>
                <Shot vm={vm.name} p={p} />
                <div className="profile-info">
                  {editing === p.tag ? (
                    <EditForm
                      p={p}
                      onCancel={() => setEditing(null)}
                      onSave={(l, n) =>
                        act('edit', async () => {
                          await window.vmm.editProfile(vm.name, p.tag, l, n)
                          setEditing(null)
                        })
                      }
                    />
                  ) : (
                    <>
                      <strong>{p.label}</strong>
                      <span className="muted">
                        {when(p.created)} · {KIND[p.kind]}
                      </span>
                      {p.note && <span className="profile-note">{p.note}</span>}
                      {rowWork(p) === 'removing' && <span className="muted">Deleting…</span>}
                    </>
                  )}
                </div>
                {editing !== p.tag && (
                  <div className="profile-actions">
                    <button
                      className="btn small primary"
                      aria-label={`Launch ${p.label}`}
                      disabled={held || status === 'starting' || diskHold !== null}
                      onClick={() => launch(p)}
                      title={diskHold ?? 'Go back to this profile and start it'}
                    >
                      <Play size={13} /> {rowWork(p) === 'launching' ? 'Launching…' : 'Launch'}
                    </button>
                    <button className="icon-btn" aria-label={`Edit ${p.label}`} title="Rename or change the note" disabled={held} onClick={() => setEditing(p.tag)}>
                      <Pencil size={14} />
                    </button>
                    <button
                      className="icon-btn danger"
                      aria-label={`Delete ${p.label}`}
                      title={diskHold ?? 'Delete'}
                      disabled={held || diskHold !== null}
                      onClick={() => confirm(`Delete the profile "${p.label}"?`) && act(`d${p.tag}`, () => window.vmm.deleteProfile(vm.name, p.tag), 'Profile deleted')}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

function Shot({ vm, p }: { vm: string; p: Profile }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    if (!p.hasShot) return
    let alive = true
    window.vmm.profileShot(vm, p.tag).then(
      (s) => alive && setSrc(s),
      () => undefined // the card just says "No screenshot"
    )
    return () => {
      alive = false
    }
  }, [vm, p.tag, p.hasShot])
  return <div className="profile-shot">{src ? <img src={src} alt={`Screen of ${p.label}`} /> : <span>No screenshot</span>}</div>
}

function EditForm({ p, onSave, onCancel }: { p: Profile; onSave: (label: string, note: string) => void; onCancel: () => void }) {
  const [label, setLabel] = useState(p.label)
  const [note, setNote] = useState(p.note)
  return (
    <div className="profile-edit">
      <input aria-label="Profile name" value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} autoFocus />
      <input aria-label="Profile note" value={note} placeholder="Note" onChange={(e) => setNote(e.target.value)} />
      <div className="btn-row">
        <button className="btn small primary" disabled={!label.trim()} onClick={() => onSave(label, note)}>
          Save
        </button>
        <button className="btn small" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  )
}
