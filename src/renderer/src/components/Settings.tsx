import { useEffect, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import type { AppSettings, CloseBehavior } from '@shared/ipc'
import Modal from './Modal'
import { errText } from '../util'

interface Props {
  /** the data folder the app is using right now, from host(). Differs from the saved one until a restart */
  inUse?: string
  onClose: () => void
  /** something was saved, the host info (QEMU version, paths) should be read again */
  onSaved: () => void
}

const CLOSE: { value: CloseBehavior; label: string; hint: string }[] = [
  { value: 'ask', label: 'Ask every time', hint: 'Keep them running in the tray, or shut them down' },
  { value: 'tray', label: 'Keep them running in the tray', hint: 'Quit from the tray icon' },
  { value: 'quit', label: 'Shut them down and quit', hint: 'Each guest gets the power button first, like Shut down' }
]

// C:\something or \\server\share. The main process resolves the path, this is only for the hint
const absolute = (p: string) => /^[a-zA-Z]:[\\/]/.test(p.trim()) || /^\\\\[^\\]+\\[^\\]+/.test(p.trim())

export default function Settings({ inUse, onClose, onSaved }: Props) {
  const [s, setS] = useState<AppSettings | null>(null)
  const [orig, setOrig] = useState<AppSettings | null>(null)
  // undefined: not checked yet (or no path set), null: doesn't run, string: the QEMU version
  const [qemuCheck, setQemuCheck] = useState<string | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [restart, setRestart] = useState(false)

  useEffect(() => {
    window.vmm
      .settings()
      .then((x) => {
        setS(x)
        setOrig(x)
      })
      .catch((e) => setError(errText(e)))
  }, [])

  const qemuPath = s?.qemuPath.trim() ?? ''
  useEffect(() => {
    setQemuCheck(undefined)
    if (!qemuPath) return
    let live = true
    // every check starts QEMU once, so wait until typing stops
    const t = setTimeout(() => {
      window.vmm
        .checkQemu(qemuPath)
        .then((v) => live && setQemuCheck(v))
        .catch(() => live && setQemuCheck(null))
    }, 300)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [qemuPath])

  if (!s || !orig) {
    return (
      <Modal title="Settings" onClose={onClose} width={560}>
        {error ? <p className="prop-error">{error}</p> : <p className="muted">Loading…</p>}
      </Modal>
    )
  }

  const set = (patch: Partial<AppSettings>) => setS({ ...s, ...patch })
  const changed = s.dataRoot.trim() !== orig.dataRoot || qemuPath !== orig.qemuPath || s.closeBehavior !== orig.closeBehavior
  const rootOk = absolute(s.dataRoot)
  const qemuOk = !qemuPath || qemuCheck !== null
  const checking = Boolean(qemuPath) && qemuCheck === undefined
  // saved earlier with Later, or the saved folder couldn't be used at startup
  const sameFolder = (a: string, b: string) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase()
  const notInUse = !restart && Boolean(inUse) && sameFolder(s.dataRoot.trim(), orig.dataRoot) && !sameFolder(orig.dataRoot, inUse!)

  async function save() {
    setError(null)
    setSaving(true)
    try {
      const r = await window.vmm.saveSettings({ ...s!, dataRoot: s!.dataRoot.trim(), qemuPath })
      onSaved()
      if (r.restartNeeded) setRestart(true)
      else onClose()
    } catch (e) {
      setError(errText(e))
    } finally {
      setSaving(false)
    }
  }

  async function relaunch() {
    setError(null)
    try {
      await window.vmm.relaunch()
    } catch (e) {
      setError(errText(e))
    }
  }

  const footer = restart ? (
    <>
      {error ? <span className="prop-error">{error}</span> : <span className="muted">The new data folder is used after a restart.</span>}
      <span className="spacer" />
      <button className="btn" onClick={onClose}>
        Later
      </button>
      <button className="btn primary" onClick={relaunch}>
        Restart now
      </button>
    </>
  ) : (
    <>
      {error && <span className="prop-error">{error}</span>}
      <span className="spacer" />
      <button className="btn" onClick={onClose}>
        Cancel
      </button>
      <button className="btn primary" disabled={!changed || !rootOk || !qemuOk || checking || saving} onClick={save}>
        {saving ? 'Saving…' : 'Save'}
      </button>
    </>
  )

  return (
    <Modal title="Settings" onClose={onClose} footer={footer} width={560}>
      <div className="settings">
        <div className="field">
          <label htmlFor="set-root">Data folder</label>
          <div className="input-row">
            <input id="set-root" className="mono" value={s.dataRoot} disabled={restart} onChange={(e) => set({ dataRoot: e.target.value })} />
            <button className="btn small" disabled={restart} onClick={() => window.vmm.pickFolder(s.dataRoot).then((p) => p && set({ dataRoot: p }))}>
              <FolderOpen size={13} /> Browse
            </button>
          </div>
          {!rootOk ? (
            <span className="prop-error">Use a full path, like D:\VMs.</span>
          ) : notInUse ? (
            <span className="prop-hint">
              Not in use yet, the app is still using <span className="mono">{inUse}</span> until it restarts.{' '}
              <button className="link-btn" onClick={relaunch}>
                Restart now
              </button>
            </span>
          ) : (
            <span className="prop-hint">VM configs, disks, ISOs and logs live here. Files already in the old folder are not moved.</span>
          )}
        </div>

        <div className="field">
          <label htmlFor="set-qemu">QEMU</label>
          <div className="input-row">
            <input id="set-qemu" className="mono" value={s.qemuPath} placeholder="Find automatically" disabled={restart} onChange={(e) => set({ qemuPath: e.target.value })} />
            <button className="btn small" disabled={restart} onClick={() => window.vmm.pickFile(s.qemuPath, 'qemu').then((p) => p && set({ qemuPath: p }))}>
              <FolderOpen size={13} /> Browse
            </button>
          </div>
          {!qemuPath ? (
            <span className="prop-hint">Looks in the data folder's qemu\ directory, then C:\Program Files\qemu.</span>
          ) : checking ? (
            <span className="prop-hint">Checking…</span>
          ) : qemuCheck ? (
            <span className="prop-hint ok-text">Works, QEMU {qemuCheck}. Used from the next Power on.</span>
          ) : (
            <span className="prop-error">This doesn't run. Pick qemu-system-x86_64.exe.</span>
          )}
        </div>

        <fieldset className="field">
          <legend>When I close the window with VMs running</legend>
          {CLOSE.map((c) => (
            <label key={c.value} className="radio">
              <input type="radio" name="close" checked={s.closeBehavior === c.value} disabled={restart} onChange={() => set({ closeBehavior: c.value })} />
              <span>
                {c.label}
                <span className="prop-hint"> · {c.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
      </div>
    </Modal>
  )
}
