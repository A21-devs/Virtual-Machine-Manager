import { describe, expect, it } from 'vitest'
import { defaultConfig, type VmConfig } from '@shared/config'
import { buildQemuArgs, extraArgsError, splitArgs, type LaunchOptions } from '@shared/qemuArgs'

const base = (over: Partial<VmConfig> = {}): VmConfig => ({ ...defaultConfig('test', 'C:\\VMs\\disks'), ...over })
const opts = (over: Partial<LaunchOptions> = {}): LaunchOptions => ({
  accel: 'whpx',
  qemuShareDir: 'C:\\qemu\\share',
  isoExists: true,
  ...over
})

const valueAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1]

describe('buildQemuArgs', () => {
  it('keeps paths with spaces as single arguments (old PowerShell bug)', () => {
    const args = buildQemuArgs(base({ name: 'Parrot Home', diskPath: 'C:\\VMs\\disks\\Parrot Home.qcow2' }), opts())
    const drive = args.find((a) => a.startsWith('file=C:\\VMs\\disks\\Parrot Home.qcow2'))
    expect(drive).toBeDefined()
  })

  it('escapes commas in names and paths', () => {
    const args = buildQemuArgs(base({ name: 'test, v2', diskPath: 'C:\\VMs,old\\a.qcow2', iso: 'C:\\x,y.iso' }), opts())
    expect(valueAfter(args, '-name')).toBe('test,, v2,process=test,, v2')
    expect(args.some((a) => a.startsWith('file=C:\\VMs,,old\\a.qcow2,format=qcow2'))).toBe(true)
    expect(args.some((a) => a.startsWith('file=C:\\x,,y.iso,'))).toBe(true)
  })

  it('uses whpx with kernel-irqchip off when accelerated', () => {
    expect(valueAfter(buildQemuArgs(base(), opts()), '-machine')).toBe('q35,accel=whpx,kernel-irqchip=off')
    expect(valueAfter(buildQemuArgs(base(), opts({ accel: 'tcg' })), '-machine')).toBe('q35,accel=tcg')
  })

  it('puts all cores on one socket', () => {
    expect(valueAfter(buildQemuArgs(base({ cpus: 6 }), opts()), '-smp')).toBe('cpus=6,sockets=1,cores=6,threads=1')
  })

  it('attaches the disk with the chosen bus', () => {
    expect(buildQemuArgs(base({ diskBus: 'virtio' }), opts())).toContain('virtio-blk-pci,drive=disk0,bootindex=1')
    expect(buildQemuArgs(base({ diskBus: 'ide' }), opts())).toContain('ide-hd,drive=disk0,bus=ide.0,bootindex=1')
  })

  it('boots from the ISO only when asked', () => {
    const withBoot = buildQemuArgs(base({ iso: 'C:\\x.iso', bootFromIso: true }), opts())
    const noBoot = buildQemuArgs(base({ iso: 'C:\\x.iso', bootFromIso: false }), opts())
    expect(withBoot).toContain('ide-cd,drive=cd0,bus=ide.1,bootindex=0')
    expect(noBoot).toContain('ide-cd,drive=cd0,bus=ide.1')
  })

  it('skips the cdrom when the ISO file is missing', () => {
    const args = buildQemuArgs(base({ iso: 'C:\\gone.iso' }), opts({ isoExists: false }))
    expect(args.some((a) => a.includes('cd0'))).toBe(false)
  })

  it('uses an xhci usb tablet', () => {
    const args = buildQemuArgs(base(), opts())
    expect(args).toContain('qemu-xhci,id=xhci')
    expect(args).toContain('usb-tablet,bus=xhci.0')
  })

  it('turns on gl only for virtio graphics', () => {
    expect(valueAfter(buildQemuArgs(base({ video: 'virtio', display: 'gtk' }), opts()), '-display')).toBe('gtk,gl=on')
    expect(valueAfter(buildQemuArgs(base({ video: 'qxl', display: 'gtk' }), opts()), '-display')).toBe('gtk')
  })

  it('adds the QMP socket and save state when given', () => {
    const args = buildQemuArgs(base(), opts({ qmpPort: 45000, loadState: 'before-update' }))
    expect(valueAfter(args, '-qmp')).toBe('tcp:127.0.0.1:45000,server=on,wait=off')
    expect(valueAfter(args, '-loadvm')).toBe('before-update')
  })

  it('adds hostfwd rules bound to localhost', () => {
    const forwards = [
      { proto: 'tcp' as const, hostPort: 2222, guestPort: 22 },
      { proto: 'udp' as const, hostPort: 5353, guestPort: 53 }
    ]
    expect(valueAfter(buildQemuArgs(base({ forwards }), opts()), '-nic')).toBe(
      'user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:2222-:22,hostfwd=udp:127.0.0.1:5353-:53'
    )
    // no network, nothing to forward
    expect(valueAfter(buildQemuArgs(base({ forwards, network: 'none' }), opts()), '-nic')).toBe('none')
  })

  it('adds HDA speakers only when sound is on, without a line-in', () => {
    const quiet = buildQemuArgs(base(), opts())
    expect(quiet).not.toContain('-audiodev')
    expect(quiet).not.toContain('intel-hda')
    const args = buildQemuArgs(base({ sound: true }), opts())
    expect(valueAfter(args, '-audiodev')).toBe('dsound,id=snd0')
    expect(args).toContain('intel-hda')
    expect(args).toContain('hda-output,audiodev=snd0')
    expect(args.some((a) => a.startsWith('hda-duplex') || a.startsWith('hda-micro'))).toBe(false)
  })

  it('appends extra args last', () => {
    // the same example as the field's placeholder
    const args = buildQemuArgs(base({ extraArgs: '-smbios type=1,serial=VM-0001' }), opts())
    expect(args.slice(-2)).toEqual(['-smbios', 'type=1,serial=VM-0001'])
  })
})

describe('splitArgs', () => {
  it('keeps quoted parts together', () => {
    expect(splitArgs('-drive "file=C:\\a b.img" -snapshot')).toEqual(['-drive', 'file=C:\\a b.img', '-snapshot'])
  })
  it('handles empty input', () => {
    expect(splitArgs('   ')).toEqual([])
  })
  it('keeps a quote inside an option value in the same argument', () => {
    expect(splitArgs('-drive file="C:\\a b.qcow2",if=virtio')).toEqual(['-drive', 'file=C:\\a b.qcow2,if=virtio'])
  })
  it('splits quoted arguments next to each other', () => {
    expect(splitArgs('"-device" "virtio-net"')).toEqual(['-device', 'virtio-net'])
  })
  it('keeps an empty quoted argument', () => {
    expect(splitArgs('-append ""')).toEqual(['-append', ''])
  })
  it('gives a literal quote for \" and keeps other backslashes', () => {
    expect(splitArgs('-append "quiet acpi_osi=\\"Windows 2015\\""')).toEqual(['-append', 'quiet acpi_osi="Windows 2015"'])
    expect(splitArgs('-append acpi_osi=\\"Windows')).toEqual(['-append', 'acpi_osi="Windows'])
    expect(splitArgs('-L C:\\qemu\\share')).toEqual(['-L', 'C:\\qemu\\share'])
  })
  it('treats tabs and line breaks as spaces', () => {
    expect(splitArgs('-m\t512\n -snapshot')).toEqual(['-m', '512', '-snapshot'])
  })
})

describe('extraArgsError', () => {
  it('accepts balanced quotes', () => {
    expect(extraArgsError('-drive file="C:\\a b.qcow2",if=virtio')).toBeNull()
    expect(extraArgsError('')).toBeNull()
  })
  it('names an unclosed quote', () => {
    expect(extraArgsError('-drive file="C:\\a b.qcow2,if=virtio')).toMatch(/never closed/)
  })
  it('does not count an escaped quote as an open one', () => {
    expect(extraArgsError('-append acpi_osi=\\"Linux')).toBeNull()
    // a folder path ending in a backslash before its closing quote reads as an escape, and is reported
    expect(extraArgsError('-L "C:\\qemu share\\"')).toMatch(/never closed/)
  })
})
