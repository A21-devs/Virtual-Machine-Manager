import { useCallback, useEffect, useRef, useState } from 'react'
import { validateVmName, type VmConfig } from '@shared/config'
import type { DiskInfo, HibernatedInfo, HostInfo, VmStatus, VmUsage, VmWork } from '@shared/ipc'
import { extraArgsError } from '@shared/qemuArgs'
import OsMark from './OsMark'
import Hardware from './Hardware'
import LogView from './LogView'
import Preview from './Preview'
import { forwardError, type OtherVm } from './PortForwards'
import Profiles from './Profiles'
import Sparkline from './Sparkline'
import type { PushToast } from './Toasts'
import { andList, errText, fileName, gb, hardDiskText, isoState, resumeRisks, statusLabel, when, workLabel, type DiskRead } from '../util'

interface Props {
  vm: VmConfig
  status: VmStatus
  host: HostInfo | null
  /** CPU and memory samples of this VM, oldest first, empty while it's off */
  usage: VmUsage[]
  /** why this VM can't be powered on: its disk isn't back in place after a failed linked clone */
  diskHold: string | null
  onSave: (cfg: VmConfig, previousName?: string) => void
  onDelete: (name: string) => void
  /** a profile operation or disk work running on this VM, shown instead of the status */
  work: VmWork | null
  /** for a profile launch or delete, the tag of the profile */
  workTag: string | null
  onDirtyChange: (dirty: boolean) => void
  /** every other VM, Hardware points out host ports they forward too */
  others: OtherVm[]
  toast: PushToast
  onNeedsSetup: (reason: string) => void
  /** Grow disk saved a new size, reload the library */
  onDiskChanged: () => void
}

type Tab = 'summary' | 'hardware' | 'profiles' | 'log'
const TABS: { id: Tab; label: string }[] = [
  { id: 'summary', label: 'Summary' },
  { id: 'hardware', label: 'Hardware' },
  { id: 'profiles', label: 'Profiles' },
  { id: 'log', label: 'Log' }
]

export default function VmDetail(props: Props) {
  const { vm, status, host, onSave, onDelete, onDirtyChange } = props
  const work = props.work ? workLabel[props.work] : null
  const [tab, setTab] = useState<Tab>('summary')
  const [form, setForm] = useState<VmConfig>(vm)
  useEffect(() => setForm(vm), [vm])

  const dirty = JSON.stringify(form) !== JSON.stringify(vm)
  const nameError = validateVmName(form.name)
  // the disk file as it is now: read again when it can have changed (power, grow, a hold going away,
  // a compact asking for it). Read here once, for the Summary, the Disk size field and the disk tools.
  // Kept with the name it was read for, so a re-read doesn't unlock the field for a moment and
  // another VM's answer is never used. `error`: diskInfo only throws when there is a file
  // (qemu-img couldn't read it), so that counts as a disk that exists
  const [diskRead, setDiskRead] = useState<{ name: string; info: DiskInfo | null; error: string | null } | null>(null)
  // a compact doesn't change anything in the config, so the disk tools bump this to read again
  const [diskReads, setDiskReads] = useState(0)
  const reloadDisk = useCallback(() => setDiskReads((n) => n + 1), [])
  useEffect(() => {
    let live = true
    window.vmm.diskInfo(vm.name).then(
      (info) => live && setDiskRead({ name: vm.name, info, error: null }),
      (e) => live && setDiskRead({ name: vm.name, info: null, error: errText(e) })
    )
    return () => {
      live = false
    }
  }, [vm.name, vm.diskSizeGB, status, props.diskHold, diskReads])
  const read = diskRead?.name === vm.name ? diskRead : null
  // put away with a Save state that hibernated the guest (#97). Read again on every power change:
  // the marker is set when the guest powers off and cleared once it runs again
  const [hibernated, setHibernated] = useState<{ name: string; info: HibernatedInfo | null } | null>(null)
  useEffect(() => {
    let live = true
    window.vmm.hibernated(vm.name).then(
      (info) => live && setHibernated({ name: vm.name, info }),
      () => live && setHibernated({ name: vm.name, info: null })
    )
    return () => {
      live = false
    }
  }, [vm.name, status])
  const hibernatedInfo = hibernated?.name === vm.name ? hibernated.info : null
  const isHibernated = hibernatedInfo !== null
  // hardware edits that can keep the saved session from resuming (#30). Compared with what the
  // guest hibernated with (#260), so an earlier risky save keeps warning and undoing it stops the
  // warning. A marker from before that has no hardware, then the saved config stands in for it
  const hibernatedWith = hibernatedInfo?.hardware ? { ...vm, ...hibernatedInfo.hardware } : vm
  const risks = isHibernated ? resumeRisks(hibernatedWith, form) : []
  const resumeWarning = risks.length
    ? `${vm.name} is hibernated with its session saved on its disk. Changing the ${andList(risks)} from what it hibernated with can make it fail to resume, and that session is lost. To keep it, power it on and shut it down from inside first.`
    : null
  // only ask on Save about a risk this edit adds: one that was saved before was asked about then
  const savedRisks = isHibernated ? resumeRisks(hibernatedWith, vm) : []
  const newRisks = risks.filter((r) => !savedRisks.includes(r) || resumeRisks(vm, form).includes(r))
  const disk = read?.info ?? null
  // the size is only used to make the disk file. Once there is one (or it's held at its base after a
  // failed linked clone) Grow disk is the way to change it, and a number saved here would only be wrong
  const sizeLocked = props.diskHold !== null || disk?.exists === true || read?.error != null
  // a size typed before the disk info came back would otherwise still be saved
  useEffect(() => {
    if (sizeLocked) setForm((f) => (f.diskSizeGB === vm.diskSizeGB ? f : { ...f, diskSizeGB: vm.diskSizeGB }))
  }, [sizeLocked, vm.diskSizeGB])
  const diskError =
    !sizeLocked && (!Number.isInteger(form.diskSizeGB) || form.diskSizeGB < 5 || form.diskSizeGB > 16384) ? 'Pick a whole number from 5 to 16384 GB' : null
  // Power on refuses these too, but here it's caught while typing
  const argsError = extraArgsError(form.extraArgs)
  const forwardsInvalid = form.forwards.some((_f, i) => forwardError(form.forwards, i) !== null)
  // a profile operation can run while the VM is off (a disk-only save, a launch rolling back), save and delete wait for it
  const locked = status !== 'off' || work !== null
  // same rule as the Save button on the Hardware tab
  const canSave = dirty && !nameError && !diskError && !argsError && !forwardsInvalid && !locked

  const saveForm = () => {
    if (newRisks.length && resumeWarning && !confirm(`${resumeWarning}\n\nSave the changes anyway?`)) return
    onSave(form, vm.name)
  }

  // Ctrl+S saves the hardware form from any tab
  const save = useRef(() => {})
  save.current = () => canSave && saveForm()
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.shiftKey || e.key.toLowerCase() !== 's') return
      e.preventDefault()
      if (!document.querySelector('[role="dialog"]')) save.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // the toolbar lives in App, it needs to know when Power on would ignore unsaved edits
  useEffect(() => {
    onDirtyChange(dirty)
    return () => onDirtyChange(false) // switching VMs throws the edits away
  }, [dirty, onDirtyChange])

  return (
    <main className="detail">
      <div className="detail-head">
        <OsMark os={form.os} large />
        <div className="detail-title">
          <h1>{form.name || 'Untitled'}</h1>
          <span className={`state-text ${status}`} role="status">
            {work ?? statusLabel[status]}
          </span>
        </div>
      </div>

      <nav className="tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            className={tab === t.id ? 'tab active' : 'tab'}
            onClick={() => setTab(t.id)}
          >
            {t.label}
            {t.id === 'hardware' && dirty && <span className="tab-dot" aria-label="unsaved changes" />}
          </button>
        ))}
      </nav>

      <div className="tab-body">
        {tab === 'summary' && <Summary vm={vm} status={status} host={host} usage={props.usage} diskHold={props.diskHold} disk={read ? (read.info ?? 'unreadable') : 'reading'} hibernated={hibernatedInfo} />}
        {tab === 'hardware' && (
          <Hardware
            form={form}
            setForm={setForm}
            host={host}
            locked={locked}
            lockNotice={work ? `${work}. Wait for it to finish.` : 'Power off the VM to change its hardware.'}
            dirty={dirty}
            nameError={nameError}
            diskError={diskError}
            sizeLocked={sizeLocked}
            disk={disk}
            diskReadError={read?.error ?? null}
            reloadDisk={reloadDisk}
            argsError={argsError}
            forwardsInvalid={forwardsInvalid}
            onSave={saveForm}
            resumeWarning={resumeWarning}
            onRevert={() => setForm(vm)}
            onDelete={() => onDelete(vm.name)}
            vm={vm}
            status={status}
            toast={props.toast}
            onDiskChanged={props.onDiskChanged}
            others={props.others}
            diskHold={props.diskHold}
          />
        )}
        {tab === 'profiles' && <Profiles vm={vm} status={status} work={props.work} workTag={props.workTag} toast={props.toast} onNeedsSetup={props.onNeedsSetup} diskHold={props.diskHold} hibernated={isHibernated} />}
        {tab === 'log' && <LogView name={vm.name} status={status} toast={props.toast} />}
      </div>
    </main>
  )
}

function Summary({
  vm,
  status,
  host,
  usage,
  diskHold,
  disk,
  hibernated
}: {
  vm: VmConfig
  status: VmStatus
  host: HostInfo | null
  usage: VmUsage[]
  diskHold: string | null
  disk: DiskRead
  /** off with a hibernated session on its disk, see window.vmm.hibernated */
  hibernated: HibernatedInfo | null
}) {
  const [hasSave, setHasSave] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const [discardError, setDiscardError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    // checked again on every status change: saving turns the VM off, Power on uses the save up
    window.vmm.hasSaveState(vm.name).then((h) => live && setHasSave(h), () => live && setHasSave(false))
    return () => {
      live = false
    }
  }, [vm.name, status])

  const discard = async () => {
    if (!confirm(`Throw away the save state of ${vm.name}? It will start fresh next time.`)) return
    setDiscarding(true)
    setDiscardError(null)
    try {
      await window.vmm.discardSaveState(vm.name)
      setHasSave(false)
    } catch (e) {
      setDiscardError(errText(e))
    } finally {
      setDiscarding(false)
    }
  }

  const iso = vm.iso && host ? isoState(vm.iso, host) : 'listed'
  const isoMissing = iso === 'missing'
  const rows: [string, React.ReactNode][] = [
    ['Guest OS', vm.os === 'linux' ? 'Linux' : vm.os === 'windows' ? 'Windows' : 'Other'],
    ['Processors', `${vm.cpus} cores`],
    ['Memory', gb(vm.ramMB)],
    ['Hard disk', hardDiskText(vm, disk, diskHold !== null)],
    [
      'CD/DVD',
      vm.iso ? (
        <span className={isoMissing ? 'warn-text' : ''} title={vm.iso}>
          {fileName(vm.iso)}
          {isoMissing ? ' (file missing)' : iso === 'copying' ? ' (still copying)' : vm.bootFromIso ? ' · boots first' : ''}
        </span>
      ) : (
        'Empty'
      )
    ],
    ['Network', vm.network === 'nat' ? `NAT · ${vm.nic}` : 'Disconnected'],
    ...(vm.network === 'nat' && vm.forwards.length
      ? [['Forwards', vm.forwards.map((f) => `${f.proto.toUpperCase()} ${f.hostPort} → ${f.guestPort}`).join(', ')] as [string, React.ReactNode]]
      : []),
    ['Display', `${vm.video.toUpperCase()} · ${vm.display === 'auto' ? 'SDL' : vm.display.toUpperCase()} window`],
    ['Firmware', vm.firmware === 'uefi' ? 'UEFI' : 'BIOS'],
    ['Sound', vm.sound ? 'Intel HD Audio' : 'None'],
    ['Startup', vm.autostart ? `Starts with the app${vm.resumeLast ? ', resumes saved state' : ''}` : 'Manual'],
    ['Disk file', <span className="mono" title={vm.diskPath}>{vm.diskPath}</span>]
  ]
  if (hasSave) {
    rows.splice(1, 0, [
      'Save state',
      <span className="save-row">
        Power on resumes it
        <button className="btn small danger-ghost" disabled={status !== 'off' || discarding} onClick={discard} title={status !== 'off' ? 'Turn the VM off first' : undefined}>
          Discard
        </button>
        {discardError && <span className="warn-text">{discardError}</span>}
      </span>
    ])
  }
  // only while off: once it runs the marker is cleared, but the status can change first
  // when matters most on a clone, which gets its source's session however old it is (#271)
  if (hibernated && status === 'off') {
    const since = hibernated.at !== null ? ` on ${when(hibernated.at)}` : ''
    // hardware saved since it hibernated (#260): resuming is now the unlikely outcome
    const changed = hibernated.hardware ? resumeRisks({ ...vm, ...hibernated.hardware }, vm) : []
    rows.splice(1, 0, [
      'Saved session',
      changed.length ? (
        <span className="warn-text">
          The guest hibernated{since}, and its {andList(changed)} changed since. Power on may not resume what was open, and the session can be lost
        </span>
      ) : (
        `The guest hibernated${since}. Power on resumes what was open`
      )
    ])
  }
  // first, it's the one thing about this VM that needs doing before anything else
  if (diskHold) rows.unshift(['Power on', <span className="warn-text">Not possible until its disk is back in place. {diskHold}</span>])
  return (
    <div className="summary">
      <div className="summary-left">
        <Preview name={vm.name} status={status} />
        {status !== 'off' && <Usage usage={usage} ramMB={vm.ramMB} />}
      </div>
      <table className="props">
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}>
              <th scope="row">{k}</th>
              <td>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Live CPU and memory of the QEMU process, with the last two minutes as sparklines. */
function Usage({ usage, ramMB }: { usage: VmUsage[]; ramMB: number }) {
  const last = usage[usage.length - 1]
  // QEMU itself needs some memory on top of the guest's
  const memMax = Math.max(ramMB + 512, ...usage.map((u) => u.memMB))
  return (
    <div className="usage" role="group" aria-label="Resource use">
      <div className="usage-item">
        <span className="muted">CPU</span>
        <strong>{last ? `${last.cpuPercent.toFixed(0)}%` : '…'}</strong>
        <Sparkline values={usage.map((u) => u.cpuPercent)} max={100} label="CPU use over the last two minutes" />
      </div>
      <div className="usage-item">
        <span className="muted">Memory</span>
        <strong>{last ? gb(last.memMB) : '…'}</strong>
        <Sparkline values={usage.map((u) => u.memMB)} max={memMax} label="Memory use over the last two minutes" />
      </div>
    </div>
  )
}
