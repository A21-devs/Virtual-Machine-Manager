// Fake backend so the UI can run in a normal browser (npm run dev:web).
// Handy for working on layout without booting real VMs.
import { defaultConfig, type VmConfig } from '@shared/config'
import { errorWithFile, gbText, noRoomError, resumeHardware, type HibernatedInfo, type AppSettings, type Profile, type VmmApi, type VmRuntimeState, type VmUsage, type VmWork } from '@shared/ipc'

// a gray "desktop" so the preview and profile thumbnails have something to show
function fakeScreen(label: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#23262b"/><rect y="372" width="640" height="28" fill="#15171a"/><rect x="24" y="24" width="300" height="190" rx="4" fill="#2f343b"/><rect x="24" y="24" width="300" height="22" rx="4" fill="#3a4049"/><text x="36" y="40" fill="#cfd3d8" font-family="Segoe UI" font-size="12">${label}</text><text x="36" y="76" fill="#7fd18b" font-family="Consolas" font-size="12">user@vm:~$ _</text></svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

export function installMockApi(): void {
  const disks = 'C:\\Users\\you\\VMs\\disks'
  let vms: VmConfig[] = [
    { ...defaultConfig('Kali', disks), cpus: 8, ramMB: 8192, diskSizeGB: 100, iso: 'C:\\Users\\you\\VMs\\ISOs\\kali-linux-2026.2-installer-amd64.iso', diskBus: 'ide', nic: 'e1000', forwards: [{ proto: 'tcp', hostPort: 2222, guestPort: 22 }] },
    { ...defaultConfig('Parrot Home', disks), cpus: 6, ramMB: 6144, autostart: true, resumeLast: true },
    { ...defaultConfig('Windows 11', disks), os: 'windows', cpus: 8, ramMB: 16384, firmware: 'uefi', diskSizeGB: 128 }
  ]
  const states: Record<string, VmRuntimeState> = {}
  const stateListeners = new Set<(s: VmRuntimeState) => void>()
  const emit = (s: VmRuntimeState) => {
    // like the real backend: any boot uses up a hibernated session, once QEMU is really up
    if (s.status === 'running' || s.status === 'paused') hibernated.delete(s.name)
    states[s.name] = s
    stateListeners.forEach((cb) => cb(s))
  }
  const later = (ms: number, fn: () => void) => setTimeout(fn, ms)
  const saved = new Set<string>(['Parrot Home'])
  // VMs put away with a hibernate save, like the marker the real backend keeps. Windows 11 starts that way
  // when the guest hibernated and with what hardware, like the real marker
  const hibernated = new Map<string, HibernatedInfo>([['Windows 11', { at: Date.now() - 3 * 86_400_000, hardware: resumeHardware(vms[2]) }]])
  const day = 86_400_000
  const profiles: Record<string, Profile[]> = {
    Kali: [
      { tag: 'p1', label: 'Tools set up', note: 'burp, ffuf, wordlists', created: Date.now() - 2 * day, kind: 'session', hasShot: true },
      { tag: 'p0', label: 'Clean install', note: 'updated, nothing else', created: Date.now() - 9 * day, kind: 'session', hasShot: true }
    ]
  }
  const running = (name: string) => (states[name]?.status ?? 'off') !== 'off'
  // the first live save of each VM pretends the guest agent is missing, so the setup dialog can be tried
  const agentReady = new Set<string>()
  // VMs in the middle of a live profile save or disk work, the toolbar is refused like the real backend does
  const busy = new Map<string, VmWork>()
  const tags = new Map<string, string>()
  const workListeners = new Set<(w: { name: string; work: VmWork | null; tag?: string }) => void>()
  const setWork = (name: string, work: VmWork | null, tag?: string) => {
    if (work) busy.set(name, work)
    else busy.delete(name)
    if (work && tag) tags.set(name, tag)
    else tags.delete(name)
    workListeners.forEach((cb) => cb({ name, work, tag }))
  }
  const notBusy = (name: string) => {
    if (busy.has(name)) throw new Error(`${name} is busy. Wait for it to finish.`)
  }
  const withWork = async <T,>(name: string, work: VmWork, fn: () => Promise<T>, tag?: string): Promise<T> => {
    notBusy(name)
    setWork(name, work, tag)
    try {
      return await fn()
    } finally {
      setWork(name, null)
    }
  }
  const isos = ['C:\\Users\\you\\VMs\\ISOs\\kali-linux-2026.2-installer-amd64.iso', 'C:\\Users\\you\\VMs\\ISOs\\Parrot-home-7.3_amd64.iso']

  const startRoot = 'C:\\Users\\you\\VMs'
  let settings: AppSettings = { dataRoot: startRoot, qemuPath: '', closeBehavior: 'ask' }
  const looksLikeQemu = (p: string) => /qemu-system-x86_64\.exe$/i.test(p)

  // ?held=<VM name> shows that VM as held because its disk isn't back, like after a failed linked clone
  const heldVm = new URLSearchParams(location.search).get('held')
  const holds: Record<string, string> = heldVm ? { [heldVm]: `${heldVm}'s disk is still at C:\\Users\\you\\VMs\\disks\\${heldVm}.base-mock.qcow2. Restart the app and it moves it back.` } : {}
  const holdListeners = new Set<(h: Record<string, string>) => void>()
  // ?clonefail makes every linked clone fail the way one does when the source's disk can't be moved back
  const cloneFails = new URLSearchParams(location.search).has('clonefail')
  // the backend's text (linkedCloneRefusal) for a VM with profiles
  const mockLinkedRefusal = "A linked clone freezes the current disk as a shared base, and this VM's profiles would be stuck inside it. Delete them first, or make a full clone."
  // ?full makes the free space check refuse every save of a running VM, until Save anyway
  const driveFull = new URLSearchParams(location.search).has('full')
  // what diskInfo reports as the file's size, which a full clone copies
  const mockFullCloneBytes = (name: string) => Math.round((vms.find((v) => v.name === name)?.diskSizeGB ?? 64) * 1024 ** 3 * 0.31)
  // like spaceError in main/space.ts, with its 512 MB headroom
  const mockFullRefusal = (name: string, free: number) => {
    const need = mockFullCloneBytes(name) + 512 * 1024 ** 2
    if (free >= need) return null
    const tip = profiles[name]?.length ? 'Free up some space and try again.' : 'Free up some space, or make a linked clone, which takes almost none.'
    return `A full clone needs about ${gbText(need)} free on C:, there's ${gbText(free)}. ${tip}`
  }
  const noRoom = (name: string) => {
    const ram = (vms.find((v) => v.name === name)?.ramMB ?? 4096) / 1024
    return noRoomError(
      `Saving the running session needs about ${(ram / 2 + 0.5).toFixed(1)} GB free on C:, there's 1.2 GB. The saved state can take up to the VM's memory (${ram.toFixed(1)} GB). Free up some space and try again.`
    )
  }

  const api: VmmApi = {
    host: async () => ({
      appVersion: '0.0.0-dev',
      qemuPath: settings.qemuPath || 'C:\\Users\\you\\VMs\\qemu\\qemu-system-x86_64.exe',
      qemuVersion: '11.1.0',
      accel: 'whpx',
      dataRoot: startRoot, // like the real app, a new data folder is only used after a restart
      isos: [...isos],
      isosWriting: [],
      cpuCount: 24,
      totalRamMB: 31744
    }),
    list: async () => [...vms],
    newConfig: async (name) => defaultConfig(name?.trim() || `New VM ${vms.length + 1}`, disks),
    save: async (cfg, prev) => {
      if (!prev && vms.some((v) => v.name.toLowerCase() === cfg.name.toLowerCase())) throw new Error(`A VM called "${cfg.name}" already exists`)
      if (prev && prev !== cfg.name && profiles[prev]) {
        profiles[cfg.name] = profiles[prev]
        delete profiles[prev]
      }
      // the real marker moves with the profiles folder
      const marker = prev && prev !== cfg.name ? hibernated.get(prev) : undefined
      if (prev && marker) {
        hibernated.set(cfg.name, marker)
        hibernated.delete(prev)
      }
      vms = vms.filter((v) => v.name !== prev && v.name !== cfg.name).concat(cfg)
      return cfg
    },
    remove: async (name) => {
      vms = vms.filter((v) => v.name !== name)
    },
    autostart: async () => undefined,
    // with ?held=, also the red note a restart that couldn't move the disk back shows
    startupNotes: async () =>
      heldVm
        ? [{ kind: 'error', title: "A VM's disk isn't back in place", body: holds[heldVm], path: `C:\\Users\\you\\VMs\\disks\\${heldVm}.base-mock.qcow2` }]
        : [],
    start: async (name, opts) => {
      notBusy(name)
      if (holds[name]) throw new Error(holds[name])
      const resumed = Boolean(opts?.resume && saved.delete(name))
      emit({ name, status: 'starting', pid: 1234, startedAt: Date.now() })
      later(900, () => emit({ name, status: 'running', pid: 1234, startedAt: Date.now() }))
      return { resumed }
    },
    power: async (name, action) => {
      const s = states[name]
      if (!s) return
      if (action !== 'kill') notBusy(name)
      if (action === 'pause') emit({ ...s, status: 'paused' })
      if (action === 'resume') emit({ ...s, status: 'running' })
      if (action === 'kill' || action === 'shutdown') later(400, () => emit({ name, status: 'off', pid: null, startedAt: null }))
    },
    states: async () => Object.values(states),
    diskHolds: async () => ({ ...holds }),
    vmWork: async () => ({ work: Object.fromEntries(busy), tags: Object.fromEntries(tags) }),
    saveState: async (name, anyway) => {
      notBusy(name)
      if (driveFull && !anyway) throw noRoom(name)
      // the mock pretends to be WHPX: the guest hibernates and powers off by itself
      later(1500, () => {
        const v = vms.find((x) => x.name === name)
        hibernated.set(name, { at: Date.now(), hardware: v ? resumeHardware(v) : null })
        emit({ name, status: 'off', pid: null, startedAt: null })
      })
      return { method: 'hibernate' }
    },
    hasSaveState: async (name) => saved.has(name),
    hibernated: async (name) => hibernated.get(name) ?? null,
    discardSaveState: async (name) => void saved.delete(name),
    // a real held VM lists no profiles (its disk isn't there to read), the mock keeps them so the
    // disabled Launch and Delete can be looked at with ?held=
    profiles: async (name) => [...(profiles[name] ?? [])],
    takeProfile: async (name, label, note, anyway) => {
      if (holds[name]) throw new Error(holds[name])
      if (!running(name)) {
        const kind = hibernated.has(name) ? 'session' : 'disk'
        const p: Profile = { tag: `p${Date.now().toString(36)}`, label: label.trim(), note: note.trim(), created: Date.now(), kind, hasShot: false }
        profiles[name] = [p, ...(profiles[name] ?? [])]
        return p
      }
      if (states[name]?.status === 'starting') throw new Error(`${name} is still starting. Try again once it is up.`)
      if (states[name]?.status !== 'running') throw new Error('Resume the VM first, a paused guest cannot save itself')
      if (driveFull && !anyway) throw noRoom(name)
      if (!agentReady.has(name)) {
        agentReady.add(name)
        throw new Error('needs-guest-setup: The guest agent is not answering.')
      }
      // long enough to look at the toolbar while it runs
      setWork(name, 'saving')
      await new Promise((r) => setTimeout(r, 4000)).finally(() => setWork(name, null))
      const p: Profile = { tag: `p${Date.now().toString(36)}`, label: label.trim(), note: note.trim(), created: Date.now(), kind: 'session', hasShot: true }
      profiles[name] = [p, ...(profiles[name] ?? [])]
      return p
    },
    launchProfile: (name, tag, force) =>
      withWork(
        name,
        'launching',
        async () => {
          if (holds[name]) throw new Error(holds[name])
          if (running(name) && !force) throw new Error('vm-running')
          if (running(name)) {
            emit({ name, status: 'off', pid: null, startedAt: null })
            await new Promise((r) => setTimeout(r, 300))
          }
          // long enough to switch to another VM and back in dev:web
          await new Promise((r) => setTimeout(r, 2500))
          // not api.start, that refuses while the launch itself is the VM's work
          emit({ name, status: 'starting', pid: 1234, startedAt: Date.now() })
          later(900, () => emit({ name, status: 'running', pid: 1234, startedAt: Date.now() }))
        },
        tag
      ),
    deleteProfile: (name, tag) =>
      withWork(
        name,
        'removing',
        async () => {
          if (holds[name]) throw new Error(holds[name])
          await new Promise((r) => setTimeout(r, 2500))
          profiles[name] = (profiles[name] ?? []).filter((p) => p.tag !== tag)
        },
        tag
      ),
    editProfile: async (name, tag, label, note) => {
      // like the real one: refused during a profile save, launch or delete, fine during disk work
      const w = busy.get(name)
      if (w === 'saving' || w === 'launching' || w === 'removing') throw new Error(`${name} is still busy with another profile. Wait for it to finish.`)
      profiles[name] = (profiles[name] ?? []).map((p) => (p.tag === tag ? { ...p, label: label.trim(), note: note.trim() } : p))
    },
    profileShot: async (name, tag) => fakeScreen(`${name} · ${tag}`),
    // the clock changes every refresh, so it's easy to see the preview update
    preview: async (name) => (running(name) ? fakeScreen(`${name} · ${new Date().toLocaleTimeString()}`) : null),
    // pretend Remote Desktop is on, so the in-use warning can be seen in dev:web
    // RDP taken like on a PC with Remote Desktop on, and one of Hyper-V's reserved blocks
    portState: async (port, proto) => (proto === 'tcp' && port === 3389 ? 'in-use' : proto === 'tcp' && port >= 50000 && port <= 50059 ? 'reserved' : 'free'),
    guestSetupCommand: async () => 'curl -sL 10.0.2.2:7777/s | sudo bash',
    // a browser doesn't hand out real paths, pretend the file came from Downloads
    pathForFile: (file) => `C:\\Users\\you\\Downloads\\${file.name}`,
    clone: (name, newName, linked) =>
      withWork(name, 'cloning', async () => {
        await new Promise((r) => setTimeout(r, linked ? 300 : 1500)) // a full copy takes a while
        const src = vms.find((v) => v.name === name)
        if (!src) throw new Error(`No VM called "${name}"`)
        if (running(name)) throw new Error(`Power off ${name} before you clone it.`)
        const n = newName.trim()
        if (vms.some((v) => v.name.toLowerCase() === n.toLowerCase())) throw new Error(`A VM called "${n}" already exists`)
        if (linked && profiles[name]?.length) throw new Error(mockLinkedRefusal)
        if (!linked && driveFull) {
          const refused = mockFullRefusal(name, 1.2 * 1024 ** 3)
          if (refused) throw new Error(refused)
        }
        if (linked && cloneFails) {
          // like cloneVm when qemu-img fails and the source's disk can't be renamed back
          const base = `${disks}\\${name}.base-mock.qcow2`
          holds[name] = `${name}'s disk is still at ${base}. Restart the app and it moves it back.`
          holdListeners.forEach((cb) => cb({ ...holds }))
          throw errorWithFile(
            base,
            `qemu-img: Could not create '${disks}\\${n}.qcow2': Permission denied\n\n${name}'s disk couldn't be moved back yet. Restart the app before you start ${name}: it moves the disk back from ${base}.`
          )
        }
        const copy = { ...src, name: n, diskPath: `${disks}\\${n}.qcow2`, autostart: false, resumeLast: false }
        vms = [...vms, copy]
        // the copied disk holds the same hibernated session, like the real backend's marker
        // with the source's time, the session is from then
        const marker = hibernated.get(name)
        if (marker) hibernated.set(n, marker)
        return copy
      }),
    cloneInfo: async (name) => {
      const fullBytes = mockFullCloneBytes(name)
      // ?full leaves 1.2 GB on C:, like the save check
      const free = driveFull ? 1.2 * 1024 ** 3 : 40 * 1024 ** 3
      return { linkedRefusal: profiles[name]?.length ? mockLinkedRefusal : null, fullBytes, free, drive: 'C:', fullRefusal: mockFullRefusal(name, free) }
    },
    diskInfo: async (name) => {
      const v = vms.find((x) => x.name === name)
      const size = (v?.diskSizeGB ?? 64) * 1024 ** 3
      // the real app finds no file at a held VM's disk path, its disk is at the .base- path
      if (holds[name]) return { exists: false, virtualBytes: 0, actualBytes: 0, backingFile: null, snapshotCount: 0 }
      return { exists: true, virtualBytes: size, actualBytes: Math.round(size * 0.31), backingFile: null, snapshotCount: profiles[name]?.length ?? 0 }
    },
    resizeDisk: (name, sizeGB) =>
      withWork(name, 'growing', async () => {
        if (running(name)) throw new Error(`Power off ${name} before you resize its disk.`)
        if (holds[name]) throw new Error(holds[name])
        const v = vms.find((x) => x.name === name)
        if (v && sizeGB < v.diskSizeGB) throw new Error(`The disk is already ${v.diskSizeGB} GB. It can only grow.`)
        await new Promise((r) => setTimeout(r, 800))
        vms = vms.map((x) => (x.name === name ? { ...x, diskSizeGB: sizeGB } : x))
      }),
    // long enough to look at the toolbar while it runs
    compactDisk: (name) =>
      withWork(name, 'compacting', async () => {
        if (running(name)) throw new Error(`Power off ${name} before you compact its disk.`)
        if (holds[name]) throw new Error(holds[name])
        await new Promise((r) => setTimeout(r, 4000))
        return { before: 31 * 1024 ** 3, after: 22 * 1024 ** 3 }
      }),
    // a browser has no file picker that hands out paths
    pickFile: async () => null,
    pickFolder: async () => null,
    settings: async () => ({ ...settings }),
    saveSettings: async (s) => {
      if (s.qemuPath && !looksLikeQemu(s.qemuPath)) throw new Error("That file doesn't run as QEMU. Pick qemu-system-x86_64.exe from your QEMU folder.")
      settings = { ...s }
      return { restartNeeded: s.dataRoot.toLowerCase() !== startRoot.toLowerCase() }
    },
    checkQemu: async (p) => (looksLikeQemu(p) ? '11.1.0' : null),
    relaunch: async () => {
      if (Object.values(states).some((s) => s.status !== 'off')) throw new Error('Power off the running VMs first, a restart would cut them off.')
      location.reload()
    },
    importIso: async (path, mode) => {
      await new Promise((r) => setTimeout(r, mode === 'copy' ? 800 : 100))
      const final = mode === 'copy' ? `C:\\Users\\you\\VMs\\ISOs\\${path.split('\\').pop()}` : path
      if (!isos.includes(final)) isos.push(final)
      return final
    },
    openDataFolder: async () => undefined,
    showInFolder: async () => undefined,
    showWindow: async () => undefined,
    openLog: async () => '',
    readLog: async (name) => `> qemu-system-x86_64.exe -name ${name} -machine q35,accel=whpx,kernel-irqchip=off ...`,
    onState: (cb) => {
      stateListeners.add(cb)
      return () => stateListeners.delete(cb)
    },
    onCrash: () => () => undefined,
    onAutostartIssue: () => () => undefined,
    onHibernateEnd: () => () => undefined,
    // there's no tray in the browser
    onTraySaveState: () => () => undefined,
    onDiskHolds: (cb) => {
      holdListeners.add(cb)
      return () => holdListeners.delete(cb)
    },
    onVmWork: (cb) => {
      workListeners.add(cb)
      return () => workListeners.delete(cb)
    },
    onUsage: (cb) => {
      // made-up numbers that wobble a bit, so the UI has something to draw
      const t = setInterval(() => {
        const u: Record<string, VmUsage> = {}
        for (const s of Object.values(states)) {
          if (s.status === 'off') continue
          const vm = vms.find((v) => v.name === s.name)
          u[s.name] = { cpuPercent: s.status === 'paused' ? 0 : 4 + Math.random() * 18, memMB: Math.round((vm?.ramMB ?? 2048) * (0.55 + Math.random() * 0.05)) }
        }
        cb(u)
      }, 2000)
      return () => clearInterval(t)
    },
    onHostChanged: () => () => undefined
  }
  window.vmm = api
}
