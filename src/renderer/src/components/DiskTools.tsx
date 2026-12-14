import { useEffect, useState } from 'react'
import type { VmConfig } from '@shared/config'
import type { DiskInfo, VmStatus } from '@shared/ipc'
import type { PushToast } from './Toasts'
import { bytes, diskGB, errText, fileName } from '../util'

interface Props {
  vm: VmConfig
  status: VmStatus
  /** the disk file as VmDetail last read it, null while it's read or when it couldn't be */
  info: DiskInfo | null
  /** why it couldn't be read */
  readError: string | null
  /** ask VmDetail to read the disk file again. A compact changes nothing in the config, so it wouldn't on its own */
  onReload: () => void
  /** the Hardware form has unsaved edits. Growing saves the config, which would throw them away */
  dirty: boolean
  toast: PushToast
  /** the config changed on disk (new size), the library should reload it */
  onChanged: () => void
  /** why the VM's disk isn't at its path right now (after a failed linked clone), see diskHolds */
  diskHold: string | null
}

const MAX_GB = 16384

/** Size of the disk file, plus Grow and Compact. Shown on the Hardware tab once the disk exists. */
export default function DiskTools({ vm, status, info, readError, onReload, dirty, toast, onChanged, diskHold }: Props) {
  const [grow, setGrow] = useState(vm.diskSizeGB)
  const [busy, setBusy] = useState<'grow' | 'compact' | null>(null)
  const off = status === 'off'

  // VmDetail reads the file again on every power change (its size changes while the VM runs) and
  // once a hold goes away. Each new answer resets the Grow field to the size it has now
  useEffect(() => {
    if (info?.exists) setGrow(diskGB(info))
  }, [info])

  // a held VM has no file at its disk path, but it isn't a disk that hasn't been made yet: it's
  // at the .base- path, and Power on (which would make one) is blocked. Grow and Compact refuse it too
  if (diskHold) return <span className="warn-text disk-hold">Grow and Compact aren't possible until its disk is back in place. {diskHold}</span>

  if (readError) return <span className="prop-error">Couldn't read the disk file: {readError}</span>
  if (!info) return null // still loading
  if (!info.exists) return <span className="prop-hint">The disk file is made the first time the VM is powered on.</span>

  const current = diskGB(info)
  const canGrow = Number.isInteger(grow) && grow > current && grow <= MAX_GB

  async function run(kind: 'grow' | 'compact', fn: () => Promise<[string, string?]>) {
    setBusy(kind)
    try {
      const [title, body] = await fn()
      toast('ok', title, body)
      // Grow saves the new size in the config and VmDetail re-reads the disk when that changes, so
      // asking here too would run qemu-img twice. A compact (or a grow to the size the config
      // already had) changes nothing it watches
      if (kind === 'compact' || grow === vm.diskSizeGB) onReload()
      onChanged()
    } catch (e) {
      toast('error', kind === 'grow' ? 'Could not grow the disk' : 'Could not compact the disk', errText(e))
    } finally {
      setBusy(null)
    }
  }

  const blocked = !off ? 'Power off to grow or compact the disk.' : dirty ? 'Save or revert your hardware changes first.' : null
  // the backend refuses these every time, say why up front instead of after a click
  const snapshots = info.snapshotCount > 0 ? "Delete this VM's profiles and save state to grow or compact the disk, qemu-img can't do either with snapshots in it." : null
  const noCompact = snapshots ?? (info.backingFile ? 'A linked clone can grow but not be compacted, that would copy the whole base disk into it.' : null)
  const reason = blocked ?? noCompact

  return (
    <div className="disk-tools">
      <div className="disk-usage">
        <div className="bar" role="img" aria-label={`${bytes(info.actualBytes)} used on this PC, up to ${current} GB`}>
          <span style={{ width: `${Math.min(100, (info.actualBytes / Math.max(1, info.virtualBytes)) * 100)}%` }} />
        </div>
        <span className="muted">
          {bytes(info.actualBytes)} on this PC · up to {current} GB
          {info.snapshotCount > 0 && ` · ${info.snapshotCount} snapshot${info.snapshotCount === 1 ? '' : 's'}`}
          {info.backingFile && ` · linked to ${fileName(info.backingFile)}`}
        </span>
      </div>
      <div className="btn-row">
        <div className="with-unit">
          <input
            type="number"
            aria-label="New disk size"
            min={current}
            max={MAX_GB}
            value={Number.isNaN(grow) ? '' : grow}
            disabled={Boolean(blocked) || busy !== null}
            onChange={(e) => setGrow(e.target.value === '' ? Number.NaN : Number(e.target.value))}
          />
          <span>GB</span>
        </div>
        <button
          className="btn small"
          disabled={Boolean(blocked) || Boolean(snapshots) || busy !== null || !canGrow}
          onClick={() =>
            run('grow', async () => {
              await window.vmm.resizeDisk(vm.name, grow)
              return [`Disk grown to ${grow} GB`, 'Extend the partition inside the guest to use the new space.']
            })
          }
        >
          {busy === 'grow' ? 'Growing…' : 'Grow disk'}
        </button>
        <button
          className="btn small"
          disabled={Boolean(blocked) || Boolean(noCompact) || busy !== null}
          title="Rewrites the disk file to give back space the guest has freed"
          onClick={() =>
            run('compact', async () => {
              const r = await window.vmm.compactDisk(vm.name)
              return [`Compacted ${vm.name}`, `${bytes(r.before)} before, ${bytes(r.after)} now.`]
            })
          }
        >
          {busy === 'compact' ? 'Compacting…' : 'Compact'}
        </button>
      </div>
      {reason && <span className="prop-hint">{reason}</span>}
    </div>
  )
}
