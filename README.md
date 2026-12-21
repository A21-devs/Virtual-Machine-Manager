# Virtual Machine Manager

A free desktop app for running virtual machines on Windows. It uses [QEMU](https://www.qemu.org/) with Windows Hypervisor Platform (WHPX) acceleration, so VMs run on the same hypervisor Hyper-V and WSL use. You don't need a VMware or VirtualBox license.

[![CI](https://img.shields.io/github/actions/workflow/status/A21-devs/Virtual-Machine-Manager/ci.yml?branch=main&label=CI)](https://github.com/A21-devs/Virtual-Machine-Manager/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/A21-devs/Virtual-Machine-Manager?label=release)](https://github.com/A21-devs/Virtual-Machine-Manager/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/A21-devs/Virtual-Machine-Manager/total)](https://github.com/A21-devs/Virtual-Machine-Manager/releases)
[![License: MIT](https://img.shields.io/github/license/A21-devs/Virtual-Machine-Manager)](LICENSE)
[![Windows 10/11](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-0078D4)](#requirements)
[![Stars](https://img.shields.io/github/stars/A21-devs/Virtual-Machine-Manager?style=flat)](https://github.com/A21-devs/Virtual-Machine-Manager/stargazers)

![Powering on a Kali VM, checking its hardware, saving a profile and launching an older one](docs/screenshots/demo.gif)

**[Download the installer](https://github.com/A21-devs/Virtual-Machine-Manager/releases/latest)** · [Wiki](https://github.com/A21-devs/Virtual-Machine-Manager/wiki) · [Roadmap](https://github.com/A21-devs/Virtual-Machine-Manager/wiki/Roadmap) · [Discussions](https://github.com/A21-devs/Virtual-Machine-Manager/discussions)

## Why

I wanted something that feels like VMware Workstation but is free and fully mine. It started as a PowerShell + WinForms script (still in [`legacy/`](legacy/)). This repo is the rewrite as a proper Electron + React + TypeScript app.

## Features

**Run VMs**
- Library of your VMs with a filter, status next to each one and the guest OS at a glance
- Power on, suspend, restart, shut down (ACPI, like pressing the power button) and force off
- Hyper-V acceleration (WHPX) when Windows Hypervisor Platform is on, and plain emulation (TCG) when it isn't
- Fast defaults: virtio disk and network, q35 machine, USB tablet so the mouse isn't captured
- **Auto-start:** mark a VM to start when the app opens, and optionally resume its save state
- **Sound:** optional Intel HD Audio per VM, played through your PC's speakers ([wiki](https://github.com/A21-devs/Virtual-Machine-Manager/wiki/Hardware-settings))
- **Live preview:** the Summary tab shows the running VM's screen, refreshed every 2 seconds while the app is in front. It's scaled down to the size of the box before it's sent, so it stays light
- **CPU and memory:** what each running VM really uses, as a number in the library and with two-minute graphs on the Summary tab
- **Closing with VMs running:** the app asks whether to keep them running in the tray or shut them down cleanly and quit, and can remember the answer. The tray icon lists running VMs with Save state, Shut down and Force off, and Resume for a paused one
- **Quitting mid-work:** a profile save or a clone, compact or disk grow isn't cut off without asking. Quit can wait for it to finish, then quits. If the app is stopped anyway, the next start deletes half-written copies and sorts out an unfinished linked clone so the original VM keeps its disk, and tells you which copy wasn't made

**Save your place**
- **Save state:** close a VM and pick up where you left off next time you power it on. With WHPX the guest hibernates itself (one-time setup in the guest); without it, QEMU writes RAM and disk into the qcow2. It checks first that the drive has room for the save, and since that's an estimate you can choose **Save anyway**. A VM put away hibernated shows its saved session on the Summary tab, and the Hardware tab warns before changes the resume could trip over ([wiki](https://github.com/A21-devs/Virtual-Machine-Manager/wiki/Save-state-and-profiles))
- **Profiles:** save named points in time for a VM ("tools set up", "clean install") with a screenshot and a note, then **Launch** any of them later to go straight back to that moment
- A profile keeps everything that was open in the guest. It's taken while the VM runs, and works for Debian/Ubuntu-based Linux guests today
- A profile of a VM that's off keeps just the disk. It works with any guest and launches with a fresh boot from that point

**Set them up**
- **New VM wizard:** pick the installer ISO, the OS type and a name. The type is guessed from the ISO's file name (Kali, Parrot, Mint, Ubuntu, Debian, Windows 10 and 11) and fills in sensible CPU, RAM, disk, firmware and disk controller ([wiki](https://github.com/A21-devs/Virtual-Machine-Manager/wiki/Your-first-VM))
- Hardware tab: name, guest OS, CPU cores and RAM (sliders that know your PC's limits), disk size and controller, CD/DVD image and whether it boots first, network mode and adapter, graphics, BIOS or UEFI, acceleration and extra QEMU arguments
- **Port forwarding:** reach SSH, RDP or a web server in the guest from your PC, with one-click presets that pick a port that is free on your PC. Forwards only listen on 127.0.0.1, and the editor warns when a port is already taken on your PC (naming the VM when a running one has it) or reserved by Windows, and notes when another VM forwards the same port ([wiki](https://github.com/A21-devs/Virtual-Machine-Manager/wiki/Port-forwarding))
- **Clones:** copy a powered-off VM from the toolbar. A linked clone is ready in seconds and shares the original disk as a read-only base, a full clone is an independent copy and checks first that the drive has room for it. If a linked clone fails and can't put the original disk back, the clone dialog has **Show in folder** for it ([wiki](https://github.com/A21-devs/Virtual-Machine-Manager/wiki/Linked-clones))
- **Disk tools:** see how much space a VM's disk really takes, grow it, or compact it to get back space the guest has freed. Compact checks first that the drive has room for the copy ([wiki](https://github.com/A21-devs/Virtual-Machine-Manager/wiki/Disk-tools))
- Hardware can't be changed while a VM is running, and unsaved edits block Power on so nothing runs with half-applied settings
- **ISOs:** new files in the ISOs folder show up right away, and you can drop an `.iso` anywhere on the window to open the wizard with it (copied into the ISOs folder, or used where it is). A copy checks first that the drive has room
- Log tab with each VM's QEMU output, for when a guest won't boot
- **Keyboard shortcuts:** Ctrl+N new VM, Ctrl+Enter power on or resume, Ctrl+S save hardware changes, Ctrl+F filter the library, Up/Down to move through it from there, Delete to remove a VM (with a confirm), F6 to jump to the newest notification's button and back
- **Settings:** move the data folder (VMs, disks, ISOs, logs) to another drive, or point the app at a QEMU install somewhere else. A QEMU path is checked before it's saved ([wiki](https://github.com/A21-devs/Virtual-Machine-Manager/wiki/Settings))
- Reads VM configs made by the old PowerShell version, so nothing has to be recreated

| | |
|---|---|
| ![Summary tab of a running VM](docs/screenshots/summary.png) | ![Log tab](docs/screenshots/log.png) |
| **Summary:** what the VM is running with, at a glance. | **Log:** QEMU's own output, for when a guest won't boot. |
| ![Hardware tab](docs/screenshots/hardware.png) | ![Profiles tab with two saved profiles](docs/screenshots/profiles.png) |
| **Hardware:** every setting in one place, with hints for the ones that are easy to get wrong. | **Profiles:** save a moment, launch it again later. |

## Requirements

- Windows 10 or 11, 64-bit
- **Windows Hypervisor Platform** turned on: Start → "Turn Windows features on or off" → tick *Windows Hypervisor Platform* → restart. Without it VMs still run, just much slower.
- [QEMU for Windows](https://qemu.weilnetz.de/w64/) installed in `C:\Program Files\qemu` (the installer's default), or its files copied into `%USERPROFILE%\VMs\qemu`. A QEMU on PATH (scoop, MSYS2) is found too, and anywhere else works if you pick it in Settings

## Install

1. Download `Virtual-Machine-Manager-Setup-<version>.exe` from the [latest release](https://github.com/A21-devs/Virtual-Machine-Manager/releases/latest).
2. Run it. It installs for your user only, no admin needed, and you can pick the folder.
3. The installer isn't code signed yet, so Windows SmartScreen may warn you the first time. Click **More info → Run anyway**.

## Your first VM

1. Put an installer ISO in `%USERPROFILE%\VMs\ISOs` (Kali, Ubuntu, Windows, anything QEMU boots), then click **New**. The Hardware form opens for the new VM.
2. Or drag the `.iso` onto the window from wherever it is. You can copy it into the ISOs folder or leave it where it is, and the new VM's form opens with it already in the CD/DVD drive.
3. Fill it in: name, guest OS, the ISO under CD/DVD, cores and memory. Save.
4. Click **Power on**. The VM opens in its own window.

More walkthroughs are in the [wiki](https://github.com/A21-devs/Virtual-Machine-Manager/wiki).

## Where your VMs live

Everything is in `%USERPROFILE%\VMs`:

```
VMs/
  vms/      one .json config per VM
  disks/    qcow2 disk images
  ISOs/     installer images
  qemu/     QEMU binaries (optional, otherwise C:\Program Files\qemu is used)
  profiles/ profile details and screenshots
  logs/     per-VM launch logs
```

Uninstalling the app never touches this folder.

## FAQ

**Is it really free?** Yes. MIT licensed, no account, no telemetry. It runs entirely on your PC.

**Does it work alongside WSL, Docker Desktop or Hyper-V?** Yes. WHPX is the same hypervisor they use, which is why VMware and VirtualBox often fight with them and this doesn't.

**How does Save state work?** It depends on the acceleration, because QEMU's WHPX backend refuses to write a running guest's memory to disk: `savevm` is built on migration, and migration reports "State blocked due to missing dirty memory tracking support".

- **With WHPX** (whenever Windows Hypervisor Platform is on) the app asks the guest to hibernate itself through `qemu-guest-agent`. The guest writes its own memory into its own swap and powers off, and the next **Power on** is a normal boot that the guest resumes from. It needs a [one-time setup in the guest](https://github.com/A21-devs/Virtual-Machine-Manager/wiki/Guest-setup-for-profiles).
- **Without WHPX** (TCG emulation) it's a plain `savevm` into the VM's qcow2, RAM and disk together, and QEMU quits. The next **Power on** loads that save and then deletes it, so a save state is used exactly once.

**Why does saving a profile close the VM for a moment?** Same reason: under WHPX the guest has to hibernate before the disk can be snapshotted, so the VM goes off and starts again. Launching the profile resumes from that hibernation.

**Which guests can keep open apps in a profile or use Save state?** Linux guests based on Debian or Ubuntu (Kali, Ubuntu, Mint, Parrot) after a one-time setup command that the app shows you the first time. It installs `qemu-guest-agent`, makes sure swap is at least as big as RAM, and adds `resume=` to GRUB and the initramfs. A Windows guest needs the same two things by hand, the guest agent from virtio-win and `powercfg /hibernate on`; the setup command doesn't cover Windows and that path hasn't been tested end to end yet ([#42](https://github.com/A21-devs/Virtual-Machine-Manager/issues/42)).

**What about a VM that's off?** **Save profile** on a powered-off VM snapshots just the disk, which needs nothing installed in the guest and works with any OS. Launching it rolls the disk back and boots fresh.

**Can I use my existing VMs?** Any qcow2 disk works: put it in `VMs\disks` and point a new VM at it. VMs from the old PowerShell version show up on their own.

## Build from source

Needs Node.js 24+.

```bash
npm install
npm run dev        # the app with hot reload
npm run dev:web    # just the UI in a browser, with a fake backend (no QEMU needed)
```

| script | what it does |
| --- | --- |
| `npm test` | unit tests (Vitest), plus renderer tests in a jsdom DOM |
| `npm run test:qemu` | also runs integration tests against a real QEMU |
| `npm run typecheck` | TypeScript check |
| `npm run build` | production build into `out/` |
| `npm run dist` | Windows installer into `release/` |

Releases are built by GitHub Actions: pushing a `v*` tag that matches `package.json`'s version runs the tests and publishes the installer.

### Project layout

```
src/
  main/       Electron main process: spawns QEMU, talks to it over QMP and the guest agent
  preload/    the safe bridge between main and the UI
  renderer/   React UI
  shared/     plain TypeScript used by both sides (config model, QEMU args)
tests/        Vitest unit tests, renderer tests (tests/renderer), integration tests that boot QEMU
legacy/       the original PowerShell version
```

## Roadmap

What's shipped, what's next and what's only an idea is on the [Roadmap](https://github.com/A21-devs/Virtual-Machine-Manager/wiki/Roadmap) wiki page. Next up is mostly in the [open issues](https://github.com/A21-devs/Virtual-Machine-Manager/issues). Ideas go in [Discussions](https://github.com/A21-devs/Virtual-Machine-Manager/discussions/categories/ideas).

## Getting help

- How-to guides: the [wiki](https://github.com/A21-devs/Virtual-Machine-Manager/wiki)
- Questions: [Discussions](https://github.com/A21-devs/Virtual-Machine-Manager/discussions)
- Bugs: [open an issue](https://github.com/A21-devs/Virtual-Machine-Manager/issues/new/choose) with the VM's Log tab
- Security problems: privately, see [SECURITY.md](SECURITY.md)

It's one maintainer, so expect a reply within a few days. More in [SUPPORT.md](SUPPORT.md).

## Contributing

Bug reports and PRs are welcome. Issues labelled [first issue](https://github.com/A21-devs/Virtual-Machine-Manager/labels/first%20issue) are small and self-contained. See [CONTRIBUTING.md](CONTRIBUTING.md) for how to set up and what a PR needs.

## Credits

Built by me, with help from [Claude](https://claude.ai) (Anthropic) as a coding assistant.

## License

[MIT](LICENSE)
