import type { Dispatch, ReactNode, SetStateAction } from 'react'
import type { VmConfig } from '@shared/config'
import type { DiskInfo, HostInfo, VmStatus } from '@shared/ipc'
import { diskGB, fileName, gb, isoState } from '../util'
import DiskTools from './DiskTools'
import PortForwards, { type OtherVm } from './PortForwards'
import type { PushToast } from './Toasts'

interface Props {
  form: VmConfig
  setForm: Dispatch<SetStateAction<VmConfig>>
  host: HostInfo | null
  locked: boolean
  /** why the form is locked */
  lockNotice: string
  dirty: boolean
  nameError: string | null
  diskError: string | null
  /** the disk file exists or is held, so Disk size can't be changed here any more */
  sizeLocked: boolean
  /** the disk file as it is now, null while it's read */
  disk: DiskInfo | null
  /** why qemu-img couldn't read the disk file, null when it could (or it's still being read) */
  diskReadError: string | null
  /** read the disk file again, after Grow or Compact */
  reloadDisk: () => void
  /** the extra QEMU arguments can't be split, see extraArgsError */
  argsError: string | null
  /** a port forward row has an error, Save stays off until it's fixed */
  forwardsInvalid: boolean
  onSave: () => void
  onRevert: () => void
  onDelete: () => void
  /** the saved config, the disk tools work on what is on disk, not the form */
  vm: VmConfig
  status: VmStatus
  toast: PushToast
  onDiskChanged: () => void
  /** the rest of the library, for the port forward notes */
  others: OtherVm[]
  /** why the VM's disk isn't back in place, for the disk tools */
  diskHold: string | null
  /** the VM is hibernated and the form changes hardware the resume can trip over (#30) */
  resumeWarning: string | null
}

export default function Hardware(props: Props) {
  const { form, setForm, host, locked, lockNotice, dirty, nameError, diskError, argsError, forwardsInvalid, onSave, onRevert, onDelete } = props
  const set = <K extends keyof VmConfig>(k: K, v: VmConfig[K]) => setForm((f) => ({ ...f, [k]: v }))
  const maxRam = host ? Math.max(1024, Math.floor((host.totalRamMB - 2048) / 512) * 512) : 32768
  const maxCpu = host?.cpuCount ?? 16
  // a locked field shows the size the disk really has, the config's number can be out of date
  const realGB = props.sizeLocked && props.disk?.exists ? diskGB(props.disk) : null
  const sizeHint = props.diskHold
    ? "Can't be changed until its disk is back in place, see Disk file below"
    : props.sizeLocked && !props.disk
      ? "The disk file exists but its size couldn't be read, see Disk file below"
      : props.sizeLocked
        ? 'The disk file already exists. Grow it under Disk file below'
      : 'Only used when the disk file is created'

  return (
    <div className="hardware">
      {locked && <div className="notice">{lockNotice}</div>}
      <fieldset disabled={locked}>
        <Group title="General">
          <Row label="Name" error={nameError}>
            <input value={form.name} onChange={(e) => set('name', e.target.value)} />
          </Row>
          <Row label="Guest OS">
            <select value={form.os} onChange={(e) => set('os', e.target.value as VmConfig['os'])}>
              <option value="linux">Linux</option>
              <option value="windows">Windows</option>
              <option value="other">Other</option>
            </select>
          </Row>
        </Group>

        <Group title="Processors and memory">
          <Row label="Processor cores" hint={`of ${maxCpu} on this PC`}>
            <div className="slider">
              <input type="range" min={1} max={maxCpu} value={form.cpus} onChange={(e) => set('cpus', Number(e.target.value))} />
              <output>{form.cpus}</output>
            </div>
          </Row>
          <Row label="Memory" hint="leave a few GB for Windows">
            <div className="slider">
              <input type="range" min={512} max={maxRam} step={512} value={form.ramMB} onChange={(e) => set('ramMB', Number(e.target.value))} />
              <output>{gb(form.ramMB)}</output>
            </div>
          </Row>
        </Group>

        <Group title="Storage">
          <Row label="Disk size" error={diskError} msgId="hw-disk-size-msg" hint={sizeHint}>
            <div className="with-unit">
              <input
                type="number"
                min={5}
                max={16384}
                aria-invalid={Boolean(diskError)}
                aria-describedby="hw-disk-size-msg"
                disabled={props.sizeLocked}
                value={realGB ?? (Number.isNaN(form.diskSizeGB) ? '' : form.diskSizeGB)}
                onChange={(e) => set('diskSizeGB', e.target.value === '' ? Number.NaN : Number(e.target.value))}
              />
              <span>GB</span>
            </div>
          </Row>
          <Row label="Disk controller" hint="VirtIO is fastest. Keep IDE for a guest that was installed on IDE.">
            <select value={form.diskBus} onChange={(e) => set('diskBus', e.target.value as VmConfig['diskBus'])}>
              <option value="virtio">VirtIO</option>
              <option value="sata">SATA</option>
              <option value="ide">IDE</option>
            </select>
          </Row>
          <Row label="Disk file">
            <DiskTools
              vm={props.vm}
              status={props.status}
              info={props.disk}
              readError={props.diskReadError}
              onReload={props.reloadDisk}
              dirty={dirty}
              toast={props.toast}
              onChanged={props.onDiskChanged}
              diskHold={props.diskHold}
            />
          </Row>
          <Row label="CD/DVD">
            <select value={form.iso} onChange={(e) => set('iso', e.target.value)}>
              <option value="">Empty</option>
              {host?.isos.map((iso) => (
                <option key={iso} value={iso}>
                  {fileName(iso)}
                </option>
              ))}
              {form.iso && host && isoState(form.iso, host) !== 'listed' && (
                <option value={form.iso}>
                  {fileName(form.iso)} ({isoState(form.iso, host) === 'copying' ? 'still copying' : 'missing'})
                </option>
              )}
            </select>
          </Row>
          <Row label="">
            <label className="check">
              <input type="checkbox" checked={form.bootFromIso} onChange={(e) => set('bootFromIso', e.target.checked)} />
              Boot from CD/DVD first
            </label>
          </Row>
        </Group>

        <Group title="Display and network">
          <Row label="Graphics adapter">
            <select value={form.video} onChange={(e) => set('video', e.target.value as VmConfig['video'])}>
              <option value="qxl">QXL</option>
              <option value="virtio">VirtIO GPU (OpenGL)</option>
              <option value="std">Standard VGA</option>
              <option value="vmware">VMware SVGA</option>
            </select>
          </Row>
          <Row label="Window backend">
            <select value={form.display} onChange={(e) => set('display', e.target.value as VmConfig['display'])}>
              <option value="auto">Automatic (SDL)</option>
              <option value="sdl">SDL</option>
              <option value="gtk">GTK</option>
              <option value="none">None (headless)</option>
            </select>
          </Row>
          <Row label="Network">
            <select value={form.network} onChange={(e) => set('network', e.target.value as VmConfig['network'])}>
              <option value="nat">NAT</option>
              <option value="none">Disconnected</option>
            </select>
          </Row>
          <Row label="Network adapter">
            <select value={form.nic} onChange={(e) => set('nic', e.target.value as VmConfig['nic'])}>
              <option value="virtio-net-pci">VirtIO</option>
              <option value="e1000">Intel E1000</option>
              <option value="rtl8139">Realtek RTL8139</option>
            </select>
          </Row>
        </Group>

        <Group title="Port forwarding">
          <Row
            label="Forwards"
            hint={
              form.network === 'nat'
                ? 'Reach a service in the guest from this PC, for example ssh -p 2222 user@127.0.0.1'
                : 'Only used with NAT networking. You can set them up now, they start working once Network is NAT'
            }
          >
            <PortForwards forwards={form.forwards} checkPorts={!locked} others={props.others} onChange={(f) => set('forwards', f)} />
          </Row>
        </Group>

        <Group title="Sound and startup">
          <Row label="Sound" hint="Speakers only, played through this PC's default output. Windows and most Linux guests have the driver built in">
            <label className="check">
              <input type="checkbox" checked={form.sound} onChange={(e) => set('sound', e.target.checked)} />
              Intel HD Audio
            </label>
          </Row>
          <Row label="When the app opens">
            <label className="check">
              <input type="checkbox" checked={form.autostart} onChange={(e) => set('autostart', e.target.checked)} />
              Start this VM automatically
            </label>
            <label className="check">
              <input type="checkbox" checked={form.resumeLast} disabled={!form.autostart} onChange={(e) => set('resumeLast', e.target.checked)} />
              Resume its saved state if it has one
            </label>
          </Row>
        </Group>

        <Group title="Advanced">
          <Row label="Firmware">
            <select value={form.firmware} onChange={(e) => set('firmware', e.target.value as VmConfig['firmware'])}>
              <option value="bios">BIOS</option>
              <option value="uefi">UEFI</option>
            </select>
          </Row>
          <Row label="Acceleration">
            <select value={form.accel} onChange={(e) => set('accel', e.target.value as VmConfig['accel'])}>
              <option value="auto">Automatic</option>
              <option value="whpx">WHPX</option>
              <option value="tcg">None (TCG)</option>
            </select>
          </Row>
          <Row label="Extra QEMU arguments" error={argsError} msgId="hw-extra-args-msg" hint='Added at the end of the QEMU command line. Put a value with spaces in double quotes, for example file="C:\My VMs\b.qcow2"'>
            <input
              className="mono"
              aria-invalid={Boolean(argsError)}
              aria-describedby="hw-extra-args-msg"
              value={form.extraArgs}
              placeholder="-smbios type=1,serial=VM-0001"
              onChange={(e) => set('extraArgs', e.target.value)}
            />
          </Row>
        </Group>
      </fieldset>

      {/* always there, so screen readers announce the warning when it's filled in. Empty takes no room */}
      <div className={props.resumeWarning ? 'notice' : undefined} role="status">
        {props.resumeWarning}
      </div>
      <div className="form-actions">
        <button className="btn danger-ghost" disabled={locked} onClick={onDelete}>
          Remove from library
        </button>
        <span className="spacer" />
        <button className="btn" disabled={!dirty || locked} onClick={onRevert}>
          Revert
        </button>
        <button className="btn primary" disabled={!dirty || Boolean(nameError) || Boolean(diskError) || Boolean(argsError) || forwardsInvalid || locked} onClick={onSave} title="Save (Ctrl+S)" aria-keyshortcuts="Control+S">
          Save
        </button>
      </div>
    </div>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="group">
      <h2>{title}</h2>
      {children}
    </section>
  )
}

/** `msgId` goes on the error or hint, for the control's aria-describedby */
function Row({ label, hint, error, msgId, children }: { label: string; hint?: string; error?: string | null; msgId?: string; children: ReactNode }) {
  return (
    <div className="prop-row">
      <span className="prop-label">{label}</span>
      <div className="prop-control">
        {children}
        {error ? (
          <span className="prop-error" id={msgId}>
            {error}
          </span>
        ) : hint ? (
          <span className="prop-hint" id={msgId}>
            {hint}
          </span>
        ) : null}
      </div>
    </div>
  )
}
