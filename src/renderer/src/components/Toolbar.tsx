import { Copy, Pause, Play, Plus, Power, RotateCcw, Save, Settings, Square } from 'lucide-react'
import type { VmConfig } from '@shared/config'
import type { PowerAction, VmStatus } from '@shared/ipc'

interface Props {
  vm: VmConfig | null
  status: VmStatus
  busy: boolean
  onNew: () => void
  onStart: () => void
  onPower: (a: PowerAction) => void
  onSaveState: () => void
  onClone: () => void
  onSettings: () => void
  /** what Save state will do for this VM, shown as the tooltip */
  saveHint: string
  /** the guest is hibernating, Save state was already sent */
  saving: boolean
  /** a profile operation runs on this VM (shown as the status). Everything but Force off waits */
  work: string | null
  /** why this VM can't be powered on: its disk isn't back in place after a failed linked clone */
  diskHold: string | null
}

const ICON = 16

export default function Toolbar({ vm, status, busy, onNew, onStart, onPower, onSaveState, onClone, onSettings, saveHint, saving, work, diskHold }: Props) {
  const off = status === 'off'
  const live = status === 'running' || status === 'paused'
  // the backend refuses these until the profile operation is done, say why instead
  const held = busy || work !== null
  const wait = work ? `${work}. Wait for it to finish.` : undefined
  return (
    <div className="toolbar" role="toolbar" aria-label="Virtual machine actions">
      <button className="tb-btn" onClick={onNew} title="New virtual machine (Ctrl+N)" aria-keyshortcuts="Control+N">
        <Plus size={ICON} /> New
      </button>
      <span className="tb-sep" />
      {off || !vm ? (
        <button className="tb-btn run" disabled={!vm || held || diskHold !== null} onClick={onStart} title={wait ?? diskHold ?? 'Power on (Ctrl+Enter)'} aria-keyshortcuts="Control+Enter">
          <Play size={ICON} /> Power on
        </button>
      ) : status === 'paused' ? (
        <button className="tb-btn run" disabled={held} onClick={() => onPower('resume')} title={wait ?? 'Resume (Ctrl+Enter)'} aria-keyshortcuts="Control+Enter">
          <Play size={ICON} /> Resume
        </button>
      ) : (
        <button className="tb-btn" disabled={held || status === 'starting'} onClick={() => onPower('pause')} title={wait}>
          <Pause size={ICON} /> Suspend
        </button>
      )}
      <button className="tb-btn" disabled={status !== 'running' || held || saving} onClick={onSaveState} title={wait ?? (saving ? 'Saving, the VM turns off when it is done' : saveHint)}>
        <Save size={ICON} /> Save state
      </button>
      <button className="tb-btn" disabled={!live || held} onClick={() => onPower('reset')} title={wait}>
        <RotateCcw size={ICON} /> Restart
      </button>
      <button className="tb-btn" disabled={!live || held} onClick={() => onPower('shutdown')} title={wait ?? 'Asks the guest OS to shut down'}>
        <Power size={ICON} /> Shut down
      </button>
      <span className="tb-sep" />
      <button
        className="tb-btn"
        disabled={!vm || !off || held || diskHold !== null}
        onClick={onClone}
        title={!vm ? undefined : wait ?? diskHold ?? (off ? 'Make a copy of this VM' : 'Power off to clone')}
      >
        <Copy size={ICON} /> Clone
      </button>
      <span className="tb-sep" />
      <button className="tb-btn danger" disabled={off || !vm} onClick={() => onPower('kill')} title="Turns the VM off immediately, unsaved work in the guest is lost">
        <Square size={ICON} /> Force off
      </button>
      <span className="spacer" />
      <button className="tb-btn" onClick={onSettings} aria-label="Settings" title="Settings">
        <Settings size={ICON} />
      </button>
    </div>
  )
}
