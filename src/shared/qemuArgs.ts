import type { VmConfig } from './config'

export interface LaunchOptions {
  /** resolved accelerator ('auto' already turned into whpx or tcg) */
  accel: 'whpx' | 'tcg'
  /** directory holding QEMU's firmware files (share/) */
  qemuShareDir: string
  /** localhost TCP port for the QMP control socket */
  qmpPort?: number
  /** internal snapshot to restore on boot (save states) */
  loadState?: string
  /** whether an ISO file actually exists on disk */
  isoExists: boolean
  /** localhost TCP port for the guest agent channel (qemu-guest-agent in the guest) */
  agentPort?: number
}

/**
 * Builds the qemu-system-x86_64 argument list for a VM.
 *
 * Returns an array that goes straight to child_process.spawn. Never join it into one
 * string: the old PowerShell version did that, and VM names with spaces broke it.
 */
export function buildQemuArgs(cfg: VmConfig, opts: LaunchOptions): string[] {
  const a: string[] = []
  const push = (...xs: string[]) => a.push(...xs)
  const whpx = opts.accel === 'whpx'
  const name = escapeOpt(cfg.name)
  const disk = escapeOpt(cfg.diskPath)

  push('-name', `${name},process=${name}`)
  push('-machine', whpx ? 'q35,accel=whpx,kernel-irqchip=off' : 'q35,accel=tcg')
  push('-cpu', whpx ? 'max' : 'qemu64')
  // one socket with N cores. Guests schedule this a lot better than N separate sockets.
  push('-smp', `cpus=${cfg.cpus},sockets=1,cores=${cfg.cpus},threads=1`)
  push('-m', String(cfg.ramMB))

  if (cfg.firmware === 'uefi') {
    push('-bios', `${opts.qemuShareDir}\\edk2-x86_64-code.fd`)
  }

  // ---- system disk ----
  // writeback cache + threads aio is the fastest safe combo on Windows hosts
  push(
    '-drive',
    `file=${disk},format=qcow2,if=none,id=disk0,cache=writeback,aio=threads,discard=unmap,detect-zeroes=unmap`
  )
  switch (cfg.diskBus) {
    case 'virtio':
      push('-device', 'virtio-blk-pci,drive=disk0,bootindex=1')
      break
    // On q35 the built-in ide.N buses are the AHCI (SATA) controller, so "sata" and "ide"
    // end up as the same device. Both are kept so configs from the old app keep working.
    case 'sata':
    case 'ide':
    default:
      push('-device', 'ide-hd,drive=disk0,bus=ide.0,bootindex=1')
  }

  // ---- installer ISO ----
  const useIso = Boolean(cfg.iso) && opts.isoExists
  if (useIso) {
    push('-drive', `file=${escapeOpt(cfg.iso)},if=none,id=cd0,media=cdrom,readonly=on`)
    push('-device', `ide-cd,drive=cd0,bus=ide.1${cfg.bootFromIso ? ',bootindex=0' : ''}`)
  }
  push('-boot', 'menu=on')

  // ---- network ----
  if (cfg.network === 'nat') {
    // forwards only listen on 127.0.0.1 so the guest isn't exposed to the rest of the network
    const fwd = cfg.forwards.map((f) => `,hostfwd=${f.proto}:127.0.0.1:${f.hostPort}-:${f.guestPort}`).join('')
    push('-nic', `user,model=${cfg.nic}${fwd}`)
  } else push('-nic', 'none')

  // ---- graphics ----
  let gl = false
  switch (cfg.video) {
    case 'virtio':
      push('-device', 'virtio-vga-gl')
      gl = true
      break
    case 'std':
      push('-vga', 'std')
      break
    case 'vmware':
      push('-vga', 'vmware')
      break
    default:
      push('-vga', 'qxl')
  }
  const backend = cfg.display === 'auto' ? 'sdl' : cfg.display
  push('-display', gl ? `${backend},gl=on` : backend)

  // ---- input ----
  // xHCI instead of the default UHCI controller: UHCI gets polled constantly and
  // burns host CPU, which is a big part of the "laggy mouse" feeling.
  if (cfg.usbTablet) push('-device', 'qemu-xhci,id=xhci', '-device', 'usb-tablet,bus=xhci.0')

  // ---- sound ----
  // Output only (hda-output, not hda-duplex): a duplex codec gives the guest a line-in
  // that DirectSound feeds from the host's default recording device.
  if (cfg.sound) push('-audiodev', 'dsound,id=snd0', '-device', 'intel-hda', '-device', 'hda-output,audiodev=snd0')

  // ---- misc guest quality of life ----
  push('-rtc', cfg.os === 'windows' ? 'base=localtime,clock=host' : 'base=utc,clock=host')
  if (cfg.os === 'linux') push('-device', 'virtio-balloon-pci')
  push('-device', 'virtio-rng-pci') // faster boot on Linux guests waiting for entropy

  // ---- control socket ----
  if (opts.qmpPort) push('-qmp', `tcp:127.0.0.1:${opts.qmpPort},server=on,wait=off`)
  if (opts.agentPort) {
    push('-chardev', `socket,id=qga0,host=127.0.0.1,port=${opts.agentPort},server=on,wait=off`)
    push('-device', 'virtio-serial-pci', '-device', 'virtserialport,chardev=qga0,name=org.qemu.guest_agent.0')
  }

  if (opts.loadState) push('-loadvm', opts.loadState)

  if (cfg.extraArgs.trim()) a.push(...splitArgs(cfg.extraArgs))
  return a
}

/** QEMU option values are comma separated, a literal comma is written as two. */
export const escapeOpt = (value: string) => value.replace(/,/g, ',,')

/**
 * Reads a user-typed argument string the way a shell would: whitespace outside double quotes
 * ends an argument, and the quotes themselves are dropped. A quote can start anywhere in an
 * argument, so `file="C:\My VMs\a.qcow2",if=virtio` stays one argument. `\"` is a literal
 * quote, for kernel parameters like `acpi_osi=\"Windows 2015\"`. Any other backslash is kept
 * as it is, so Windows paths need no escaping.
 */
function scanArgs(input: string): { args: string[]; unclosed: boolean } {
  const args: string[] = []
  let cur = ''
  // `""` is an empty argument, so a token can exist with nothing in it
  let inToken = false
  let quoted = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (ch === '\\' && input[i + 1] === '"') {
      cur += '"'
      inToken = true
      i++
    } else if (ch === '"') {
      quoted = !quoted
      inToken = true
    } else if (!quoted && /\s/.test(ch)) {
      if (inToken) args.push(cur)
      cur = ''
      inToken = false
    } else {
      cur += ch
      inToken = true
    }
  }
  if (inToken) args.push(cur)
  return { args, unclosed: quoted }
}

/** Splits a user-typed argument string, see scanArgs. An unclosed quote runs to the end, see extraArgsError. */
export function splitArgs(input: string): string[] {
  return scanArgs(input).args
}

/** What's wrong with an extra arguments string, or null when QEMU can be given it as is. */
export function extraArgsError(input: string): string | null {
  return scanArgs(input).unclosed ? 'A double quote is never closed. Add the closing " or remove the open one. For a quote QEMU should see, write \\".' : null
}
