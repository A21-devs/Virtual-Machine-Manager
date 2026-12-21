import { useCallback, useEffect, useRef, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { validateVmName } from '@shared/config'
import { gbText, splitFileError, type CloneInfo } from '@shared/ipc'
import Modal from './Modal'
import { errText } from '../util'

interface Props {
  source: string
  taken: string[]
  /** the source is off with a hibernated session on its disk, which the clone gets too */
  hibernated?: boolean
  /** resolves when the clone is done, throws when it failed (the error is shown in the dialog) */
  onClone: (name: string, linked: boolean) => Promise<void>
  onClose: () => void
}

/** First free "<name> copy", "<name> copy 2", ... Names are compared like Windows file names. */
export function suggestCloneName(source: string, taken: string[]): string {
  const used = (n: string) => taken.some((t) => t.toLowerCase() === n.toLowerCase())
  let n = `${source} copy`
  for (let i = 2; used(n); i++) n = `${source} copy ${i}`
  return n
}

export default function CloneDialog({ source, taken, hibernated = false, onClone, onClose }: Props) {
  const [name, setName] = useState(() => suggestCloneName(source, taken))
  const [linked, setLinked] = useState(true)
  // why a linked clone would be refused (profiles or a save state), null when it can be made
  const [linkedRefusal, setLinkedRefusal] = useState<string | null>(null)
  // what a full clone needs and the drive has, null until cloneInfo answers
  const [space, setSpace] = useState<Pick<CloneInfo, 'fullBytes' | 'free' | 'drive' | 'fullRefusal'> | null>(null)
  // Clone waits for that answer, or an Enter right after opening would send a refused linked clone
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  // shown in the dialog, a toast would end up under the modal backdrop
  const [failed, setFailed] = useState<string | null>(null)
  // a disk the failed clone couldn't move back, offered as Show in folder
  const [failedFile, setFailedFile] = useState<string | null>(null)
  const [folderError, setFolderError] = useState<string | null>(null)
  // only the newest cloneInfo answer is used, and none after the dialog closed
  const asked = useRef(0)
  const ask = useCallback(() => {
    const n = ++asked.current
    return window.vmm
      .cloneInfo(source)
      .then((info) => {
        if (n !== asked.current) return
        setLinkedRefusal(info.linkedRefusal)
        setSpace(info)
        // don't sit on a choice the clone will refuse (#272)
        if (info.linkedRefusal) setLinked(false)
      })
      // can't tell: keep what's shown, the clone itself still checks
      .catch(() => undefined)
  }, [source])

  useEffect(() => {
    let live = true
    ask().finally(() => live && setChecked(true))
    return () => {
      live = false
      asked.current++
    }
  }, [ask])

  // The space line is only a hint, but it shouldn't contradict what just happened: ask again
  // after a failed clone, and when the window gets focus back, which is where the user went to
  // free up space (#289). One qemu-img info and a statfs, cheap enough.
  const busyRef = useRef(busy)
  busyRef.current = busy
  useEffect(() => {
    const onFocus = () => {
      if (!busyRef.current) void ask()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [ask])

  const error = validateVmName(name) ?? (taken.some((t) => t.toLowerCase() === name.trim().toLowerCase()) ? 'A VM with this name already exists' : null)

  async function go() {
    if (error || busy || !checked) return
    setBusy(true)
    setFailed(null)
    setFailedFile(null)
    setFolderError(null)
    try {
      await onClone(name.trim(), linked)
    } catch (e) {
      const { file, message } = splitFileError(errText(e))
      setFailed(message)
      setFailedFile(file)
      void ask()
    } finally {
      setBusy(false)
    }
  }

  // closing mid-copy would hide that it's still running, so the dialog stays until it's done
  const close = () => !busy && onClose()

  return (
    <Modal
      title={`Clone ${source}`}
      onClose={close}
      footer={
        <>
          <span className="spacer" />
          <button className="btn" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={Boolean(error) || busy || !checked} onClick={go}>
            {busy ? 'Cloning…' : 'Clone'}
          </button>
        </>
      }
    >
      <label className="field">
        <span>Name</span>
        <input value={name} disabled={busy} aria-invalid={Boolean(error)} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && go()} />
        {error && <span className="prop-error">{error}</span>}
      </label>
      <fieldset className="field" disabled={busy}>
        <legend>Type</legend>
        <label className={`radio${linkedRefusal ? ' disabled' : ''}`}>
          <input
            type="radio"
            name="clone-kind"
            checked={linked}
            disabled={linkedRefusal !== null}
            aria-describedby={linkedRefusal ? 'clone-linked-refusal' : undefined}
            onChange={() => setLinked(true)}
          />
          <span>
            Linked clone
            <span className="prop-hint"> · seconds, almost no space. Both VMs share the current disk as a read-only base.</span>
            {linkedRefusal && (
              <span id="clone-linked-refusal" className="prop-hint clone-refusal">
                {linkedRefusal}
              </span>
            )}
          </span>
        </label>
        <label className="radio">
          <input
            type="radio"
            name="clone-kind"
            checked={!linked}
            aria-describedby={space && space.fullBytes > 0 ? 'clone-full-space' : undefined}
            onChange={() => setLinked(false)}
          />
          <span>
            Full clone
            <span className="prop-hint"> · an independent copy, takes as long and as much space as copying the disk.</span>
            {/* the clone checks again when it runs, this is only so the choice can be made up front (#273) */}
            {space && space.fullBytes > 0 && (
              <span id="clone-full-space" className={`clone-space ${space.fullRefusal ? 'prop-error' : 'prop-hint'}`}>
                {space.fullRefusal ?? `About ${gbText(space.fullBytes)}${space.free !== null ? `, ${gbText(space.free)} free on ${space.drive}` : ''}.`}
              </span>
            )}
          </span>
        </label>
      </fieldset>
      {hibernated && (
        <p className="prop-hint">
          {source} is hibernated. The clone gets the same saved session: its first power on resumes what was open in {source}.
        </p>
      )}
      {failed && (
        <p className="prop-error clone-error" role="alert">
          Clone failed: {failed}
        </p>
      )}
      {failedFile && (
        <div className="clone-file">
          <button
            className="btn small"
            onClick={() => {
              setFolderError(null)
              window.vmm.showInFolder(failedFile).catch((e) => setFolderError(errText(e)))
            }}
          >
            <FolderOpen size={13} /> Show in folder
          </button>
          {folderError && <span className="prop-error">{folderError}</span>}
        </div>
      )}
      <p className="muted">Profiles stay with {source}. Port forwards are copied to free host ports, and auto-start is off for the copy.</p>
    </Modal>
  )
}
