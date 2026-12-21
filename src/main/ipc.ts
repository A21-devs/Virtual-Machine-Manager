import { app, dialog, ipcMain, nativeImage, shell, type BrowserWindow } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { cpus, totalmem } from 'node:os'
import { dirname, isAbsolute } from 'node:path'
import { defaultConfig, validPort, type VmConfig } from '@shared/config'
import { workText, type AppSettings, type CloneInfo, type DiskInfo, type DiskWork, type HostInfo, type PowerAction, type Profile, type PortState, type SaveStateResult, type StartResult, type StartupNote, type VmWork, type VmWorkState } from '@shared/ipc'
import { agentHibernate } from './agent'
import { cloneInfo, cloneVm, compactDisk, recoverLinkedClones, removeUnfinishedCompacts, removeUnfinishedDisks, resizeDisk, samePath } from './disks'
import { runAutostart } from './autostart'
import { watchHibernate } from './saveWatch'
import { GuestSetupServer } from './guestSetup'
import { ISO_SETTLE_MS, importIso, listIsos, removeUnfinishedCopies, watchFolder } from './isos'
import { detectAccel, findQemu, qemuVersion, showInFolderError, type DataPaths } from './paths'
import { portState } from './ports'
import { PREVIEW_WIDTH, PreviewCache } from './preview'
import { Profiles } from './profiles'
import { needSaveRoom, reserveSave } from './space'
import { checkDataRoot, loadSettings, normalizeSettings, saveSettings } from './settings'
import { deleteConfig, deleteLog, freeDiskPath, listConfigs, logFile, moveLog, saveConfig } from './store'
import { UsageSampler } from './usage'
import { QUICKSAVE, VmRunner } from './vmRunner'

/** What the rest of the main process needs from the IPC layer. */
export interface Backend {
  runner: VmRunner
  configs: () => VmConfig[]
  /** Same as the renderer's Power on. With resume, a quick save state is loaded if there is one. */
  startVm: (name: string, resume: boolean) => Promise<StartResult>
  /** VMs with a profile operation or disk work running, and which */
  vmWork: () => Record<string, VmWork>
  /** the guest is hibernating for a Save state, so saving again is refused until it ends */
  isHibernating: (name: string) => boolean
  /** called whenever a VM starts or finishes work or a hibernate, returns a function that stops it */
  onWork: (cb: () => void) => () => void
  /** stops background work (ISO folder watcher, usage sampler) before the app quits */
  dispose: () => void
}

/** What the IPC layer needs from the app around it. */
export interface IpcContext {
  paths: DataPaths
  getWindow: () => BrowserWindow | null
  /** Electron's userData folder, where settings.json lives */
  settingsDir: string
  getSettings: () => AppSettings
  setSettings: (s: AppSettings) => void
  /** restarts the app, used after the data folder changes */
  relaunch: () => void
}

export function registerIpc(ctx: IpcContext): Backend {
  const { paths, getWindow } = ctx
  // read on every call, so a QEMU path saved in Settings is used from the next start on
  const qemu = () => findQemu(paths, ctx.getSettings().qemuPath)
  const runner = new VmRunner(paths, qemu)
  const guestSetup = new GuestSetupServer()
  const send = (channel: string, payload?: unknown) => getWindow()?.webContents.send(channel, payload)
  // the renderer and the tray menu both follow which VMs have work running
  const workListeners = new Set<() => void>()
  const announceWork = (name: string, work: VmWork | null, tag?: string) => {
    send('vm:work', { name, work, tag })
    for (const cb of workListeners) cb()
  }
  const profiles = new Profiles(paths, runner, announceWork)
  /** numbers each VM's toolbar Save state that hibernates, so only the newest reports a late finish */
  const hibernateWatches = new Map<string, number>()
  /**
   * VMs whose guest accepted a hibernate and hasn't ended it yet. A second request would only
   * hibernate it again, and the tray menu greys out Save state for them like the toolbar does
   */
  const hibernating = new Set<string>()
  const setHibernating = (name: string, on: boolean) => {
    if (on === hibernating.has(name)) return
    if (on) hibernating.add(name)
    else hibernating.delete(name)
    for (const cb of workListeners) cb()
  }
  // the live preview: a JPEG sized for the preview box instead of QEMU's full-size PNG
  const previews = new PreviewCache((png) => {
    const img = nativeImage.createFromBuffer(png)
    // not something nativeImage can read, send it as it came
    if (img.isEmpty()) return `data:image/png;base64,${png.toString('base64')}`
    const small = img.getSize().width > PREVIEW_WIDTH ? img.resize({ width: PREVIEW_WIDTH, quality: 'good' }) : img
    return `data:image/jpeg;base64,${small.toJPEG(80).toString('base64')}`
  })

  runner.on('state', (s) => {
    if (s.status === 'off') previews.forget(s.name)
    // any boot resumes a hibernated guest (or throws its session away), either way it's used up.
    // Not at 'starting': a QEMU that exits during boot never ran the guest, the session is still there
    if (s.status === 'running' || s.status === 'paused') profiles.clearHibernated(s.name)
    send('vm:state', s)
  })
  runner.on('crash', (c) => send('vm:crash', c))
  runner.on('holds', () => send('vm:holds', runner.diskHolds()))

  // a copy the app was closed in the middle of. Nothing copies yet, the single instance lock
  // keeps a second copy of the app from doing it either
  const leftovers = removeUnfinishedCopies(paths.isos)
  if (leftovers.length) console.log(`removed unfinished ISO copies: ${leftovers.join(', ')}`)

  // the same for a clone or a compact the app was quit in the middle of, which can be tens of GB
  const halfDisks = [...removeUnfinishedDisks(paths.disks), ...removeUnfinishedCompacts(listConfigs(paths))]
  if (halfDisks.length) console.log(`removed unfinished disk files: ${halfDisks.join(', ')}`)
  // and a linked clone stopped between moving the source's disk and making the overlays
  const relinked = recoverLinkedClones(paths.disks, listConfigs(paths))
  if (relinked.done.length) console.log(`put right unfinished linked clones: ${relinked.done.join('; ')}`)
  // the console isn't there in the installed app, so the ones that matter to the user go to the
  // renderer too. Deleted temp files above don't: nothing the user did is missing
  let startupNotes: StartupNote[] = relinked.notes.map((n) => ({ kind: 'info', ...n }))
  // Show in folder must work for every file a note names, also when no VM in the library has
  // its disk next to it any more (the VM was removed after the failed clone)
  const noteFolders = relinked.stuck.map((s) => dirname(s.base))
  for (const s of relinked.stuck) {
    console.warn(s.message)
    startupNotes.push({ kind: 'error', title: "A VM's disk isn't back in place", body: s.message, path: s.base })
    // a Power on would make a blank disk where the real one should go back
    for (const c of listConfigs(paths)) if (samePath(c.diskPath, s.diskPath)) runner.holdStarts(c.name, true, s.message)
  }

  // new or removed ISOs show up without restarting the app
  const stopIsoWatch = watchFolder(paths.isos, () => send('host:changed'))
  // an ISO left out of the list because it was still being written: nothing in the folder may
  // change once the copy is done (it only gets its old modified time back), so look again later
  let isoRecheck: NodeJS.Timeout | null = null
  const recheckIsos = () => {
    if (isoRecheck) return
    isoRecheck = setTimeout(() => {
      isoRecheck = null
      send('host:changed')
    }, ISO_SETTLE_MS)
  }

  // CPU and memory of each running VM, every 2 s. Idle while nothing runs.
  const usage = new UsageSampler(() => runner.pids(), (u) => send('vm:usage', u))
  usage.start()

  const byName = (name: string): VmConfig => {
    const cfg = listConfigs(paths).find((c) => c.name === name)
    if (!cfg) throw new Error(`No VM called "${name}"`)
    return cfg
  }

  ipcMain.handle('host', async (): Promise<HostInfo> => {
    const qemuPath = qemu()
    const { isos, writing } = listIsos(paths.isos, listConfigs(paths))
    if (writing.length > 0) recheckIsos()
    return {
      appVersion: app.getVersion(),
      qemuPath,
      qemuVersion: qemuPath ? await qemuVersion(qemuPath) : null,
      accel: qemuPath ? await detectAccel(qemuPath) : null,
      dataRoot: paths.root,
      isos,
      isosWriting: writing,
      cpuCount: cpus().length,
      totalRamMB: Math.floor(totalmem() / 1024 / 1024)
    }
  })

  // an .iso dropped on the window: used where it is, or copied into the ISOs folder
  ipcMain.handle('importIso', (_e, path: string, mode: 'copy' | 'reference') => importIso(path, paths.isos, mode))

  ipcMain.handle('list', () => listConfigs(paths))

  ipcMain.handle('pickFile', async (_e, current: string, kind: 'iso' | 'qemu') => {
    if (kind !== 'iso' && kind !== 'qemu') throw new Error(`Unknown file kind: ${String(kind)}`)
    const win = getWindow()
    const filters = kind === 'iso' ? [{ name: 'Disc images', extensions: ['iso'] }] : [{ name: 'QEMU', extensions: ['exe'] }]
    const opts = { defaultPath: current || (kind === 'iso' ? paths.isos : undefined), properties: ['openFile' as const], filters }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return r.canceled ? null : r.filePaths[0] ?? null
  })

  ipcMain.handle('newConfig', (_e, name?: string) => {
    const all = listConfigs(paths)
    let n = typeof name === 'string' ? name.trim() : ''
    if (!n) {
      const taken = new Set(all.map((c) => c.name.toLowerCase()))
      let i = 1
      while (taken.has(`new vm ${i}`)) i++
      n = `New VM ${i}`
    }
    const cfg = defaultConfig(n, paths.disks)
    return { ...cfg, diskPath: freeDiskPath(paths.disks, n, all.map((c) => c.diskPath)) }
  })

  ipcMain.handle('save', (_e, cfg: VmConfig, previousName?: string) => {
    // a rename deletes the old config file, so the old name has to be a VM that exists
    if (previousName !== undefined && previousName !== cfg.name) byName(previousName)
    notBusy(previousName ?? cfg.name)
    // a rename moves the profiles folder, an edit in flight would write to the old one again
    if (previousName && previousName !== cfg.name && profiles.isEditing(previousName)) {
      throw new Error(`${previousName} is saving a profile's name. Try again in a moment.`)
    }
    const saved = saveConfig(paths, cfg, previousName)
    // labels and screenshots are kept by VM name, so they have to move along
    if (previousName && previousName !== saved.name) {
      // a VM held because its disk isn't back yet must stay held under its new name
      runner.renameHolds(previousName, saved.name)
      try {
        profiles.rename(previousName, saved.name)
      } catch (e) {
        // the config is already saved, a stuck screenshot folder shouldn't make that look failed
        console.warn(`could not move the profiles of ${previousName}:`, e)
      }
      // QEMU holds the log open while the VM runs, the next start writes a fresh one anyway
      if (runner.state(previousName).status === 'off') {
        try {
          moveLog(paths.logs, previousName, saved.name)
        } catch (e) {
          console.warn(`could not move the log of ${previousName}:`, e)
        }
      }
    }
    return saved
  })

  // a full clone or a compact works on the disk for minutes, nothing may start or change the VM
  // meanwhile. The renderer is told too, so the toolbar can show it and disable what would be refused
  const diskWork = new Map<string, DiskWork>()
  const withDiskWork = async <T>(name: string, work: DiskWork, fn: () => Promise<T>): Promise<T> => {
    byName(name) // only a real VM gets announced to the renderer
    notBusy(name)
    diskWork.set(name, work)
    announceWork(name, work)
    try {
      return await fn()
    } finally {
      diskWork.delete(name)
      announceWork(name, null)
    }
  }

  // a profile save leaves the VM off for a while before booting it again, disk work needs it off throughout
  const notBusy = (name: string) => {
    const work = diskWork.get(name)
    if (work) throw new Error(`${name} is ${workText[work]}. Wait for it to finish.`)
    if (profiles.isBusy(name)) throw new Error(`${name} is busy with a profile. Wait for it to finish.`)
  }

  ipcMain.handle('cloneInfo', (_e, name: string): Promise<CloneInfo> => cloneInfo(runner.img(), paths, byName(name)))

  ipcMain.handle('clone', async (_e, name: string, newName: unknown, linked: unknown) => {
    if (typeof newName !== 'string') throw new Error('Name is required')
    return withDiskWork(name, 'cloning', async () => {
      const cfg = byName(name)
      const copy = await cloneVm(runner, paths, cfg, newName, linked === true, listConfigs(paths), (c) => saveConfig(paths, c))
      // the copied disk holds the source's hibernated session, the clone's first boot resumes it.
      // The clone is made by now, so a marker that can't be written doesn't fail it, but the clone
      // then gets no Saved session row and no warning before hardware changes that break the resume
      try {
        profiles.copyHibernated(cfg.name, copy.name)
      } catch (e) {
        console.warn(`${copy.name} has ${cfg.name}'s hibernated session on its disk, but it couldn't be marked as hibernated: ${(e as Error).message}`)
      }
      return copy
    })
  })

  // ---- disk tools ----
  ipcMain.handle('diskInfo', async (_e, name: string): Promise<DiskInfo> => {
    const cfg = byName(name)
    if (!existsSync(cfg.diskPath)) return { exists: false, virtualBytes: 0, actualBytes: 0, backingFile: null, snapshotCount: 0 }
    // -U reads it even while the VM runs
    const info = await runner.img().info(cfg.diskPath)
    return { exists: true, virtualBytes: info.virtualBytes, actualBytes: info.actualBytes, backingFile: info.backingFile, snapshotCount: info.snapshots.length }
  })
  ipcMain.handle('resizeDisk', (_e, name: string, sizeGB: unknown) =>
    withDiskWork(name, 'growing', async () => {
      const cfg = byName(name)
      const size = Number(sizeGB)
      await resizeDisk(runner, cfg, size)
      // keep the config's size in step, it's what the Hardware tab and the next create use
      saveConfig(paths, { ...cfg, diskSizeGB: size }, cfg.name)
    })
  )
  ipcMain.handle('compactDisk', (_e, name: string) => withDiskWork(name, 'compacting', () => compactDisk(runner, byName(name))))

  ipcMain.handle('remove', (_e, name: string) => {
    byName(name) // only a real VM, the name ends up in file paths
    notBusy(name)
    if (runner.state(name).status !== 'off') throw new Error('Turn the VM off before deleting it')
    deleteConfig(paths, name) // the disk file is kept on purpose
    // the profiles folder is kept with the disk, but a new VM by this name starts out not saved
    profiles.clearHibernated(name)
    try {
      deleteLog(paths.logs, name)
    } catch (e) {
      // the VM is gone either way, a log another program has open shouldn't make Delete look failed
      console.warn(`could not delete the log of ${name}:`, e)
    }
  })

  const startVm = async (name: string, resume: boolean): Promise<StartResult> => {
    notBusy(name)
    const cfg = byName(name)
    if (resume && (await runner.hasSaveState(cfg))) {
      await runner.start(cfg, { loadState: QUICKSAVE })
      // a save state is used once. Loading it again later would throw away
      // everything done on the disk since, so drop it as soon as it's loaded.
      try {
        await runner.deleteSnapshotLive(name, QUICKSAVE)
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e)
        return {
          resumed: true,
          warning: `The save state could not be removed after loading it (${why}). Discard it on the Summary tab once ${name} is off, otherwise the next Power on goes back to it and loses what you did since.`
        }
      }
      return { resumed: true }
    }
    await runner.start(cfg)
    return { resumed: false }
  }

  ipcMain.handle('start', (_e, name: string, opts?: { resume?: boolean }) => startVm(name, opts?.resume === true))

  // The renderer asks for this once its listeners are up, so a VM that fails right away
  // still gets a toast. A reload of the window must not start everything a second time.
  let autostarted = false
  ipcMain.handle('autostart', async (): Promise<void> => {
    if (autostarted) return
    autostarted = true
    // each problem is sent as it happens, a failed first VM shouldn't wait for the rest to start
    await runAutostart(listConfigs(paths), startVm, (issue) => send('vm:autostart-issue', issue))
  })

  // like autostart: once, so a reload of the window doesn't show them again
  ipcMain.handle('startupNotes', (): StartupNote[] => {
    const notes = startupNotes
    startupNotes = []
    return notes
  })

  ipcMain.handle('saveState', async (_e, name: string, anyway: unknown): Promise<SaveStateResult> => {
    // a profile save may be waiting for this guest to hibernate, a second request would
    // hibernate it for the toolbar instead and the profile would snapshot the wrong save
    notBusy(name)
    if (hibernating.has(name)) throw new Error(`${name} is already saving. It turns off by itself when it's done.`)
    const accel = runner.accelOf(name)
    if (!accel) throw new Error(`${name} is not running`)
    // savevm writes the RAM into the disk file, hibernating fills the guest's swap in it.
    // Only a guess, so the user can choose Save anyway after seeing it fail
    const cfg = byName(name)
    if (anyway !== true) needSaveRoom(cfg)
    // right after the check (Save anyway writes just as much), so a compact or clone started on
    // another VM meanwhile leaves room for this save. Released once the guest is off
    const release = reserveSave(cfg)
    // marked before the first await: the tray has no busy button like the toolbar, so a second
    // click while the guest agent is still answering must be refused too
    setHibernating(name, true)
    if (accel === 'tcg') {
      try {
        await runner.saveAndQuit(name)
      } finally {
        release()
        setHibernating(name, false)
      }
      return { method: 'savevm' }
    }
    // QEMU can't write WHPX memory to disk, so the guest saves itself: it hibernates
    // to its own swap, powers off, and the next normal boot picks up where it was.
    try {
      await agentHibernate(runner.agentPortOf(name))
    } catch (e) {
      release()
      setHibernating(name, false)
      // most likely qemu-guest-agent isn't installed yet, the UI offers the one-time setup
      return { method: 'needs-setup', reason: e instanceof Error ? e.message : String(e) }
    }
    runner.markExpectedExit(name)
    const watch = (hibernateWatches.get(name) ?? 0) + 1
    hibernateWatches.set(name, watch)
    // the renderer shows it as saving until it hears how it ended. A Force off before the guest
    // is done leaves a half-written image the guest throws away, that mustn't look like a save
    watchHibernate(
      runner,
      name,
      (end) => {
        release()
        // before the renderer hears of it, so it reads the new state when it asks.
        // 'host' (turned off from outside first) leaves an image the guest throws away.
        // The marker is extra information: a config or marker file that can't be read or written
        // must not keep the end event from going out, or the VM shows as saving for good
        if (end.how === 'guest' || end.how === 'late') {
          try {
            profiles.markHibernated(byName(name))
          } catch (e) {
            console.warn(`${name} hibernated, but it couldn't be marked as hibernated: ${(e as Error).message}`)
          }
        }
        // still running: a crash from here on is news again, like after a profile save's timeout
        if (end.how === 'timeout') runner.markExpectedExit(name, false)
        // guest and host: it's off. timeout: still running, Save state can be tried again.
        // late comes after a timeout, which already cleared it
        setHibernating(name, false)
        send('vm:hibernate-end', end)
      },
      // after a timeout, a newer Save state or a profile save hibernates the guest itself and says so
      { current: () => hibernateWatches.get(name) === watch && !profiles.isBusy(name) }
    )
      .catch(() => undefined) // the window can be going away while the app quits, nobody to tell then
      .finally(() => {
        release()
        // in case the watch ended without a report. Not when a newer save of this VM is running
        if (hibernateWatches.get(name) === watch) setHibernating(name, false)
      })
    return { method: 'hibernate' }
  })

  ipcMain.handle('guestSetupCommand', () => guestSetup.command())

  // a Save state started from the tray that needs an answer (guest setup, Save anyway) brings
  // the hidden window back so the dialog or toast can be seen
  ipcMain.handle('showWindow', () => {
    const win = getWindow()
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  })

  ipcMain.handle('hasSaveState', (_e, name: string) => runner.hasSaveState(byName(name)))
  ipcMain.handle('hibernated', (_e, name: string) => profiles.hibernatedInfo(byName(name).name))

  ipcMain.handle('discardSaveState', async (_e, name: string) => {
    notBusy(name)
    const cfg = byName(name)
    if (runner.isRunning(name)) throw new Error('Turn the VM off first')
    if (await runner.hasSaveState(cfg)) await runner.img().snapshotDelete(cfg.diskPath, QUICKSAVE)
  })

  ipcMain.handle('profiles', (_e, name: string) => profiles.list(byName(name)))
  ipcMain.handle('takeProfile', (_e, name: string, label: string, note: string, anyway: unknown): Promise<Profile> => {
    // a profile of a VM that is off writes into its disk, which a compact or clone is reading or replacing
    notBusy(name)
    return profiles.take(byName(name), String(label), String(note ?? ''), anyway === true)
  })
  ipcMain.handle('launchProfile', (_e, name: string, tag: string, force: boolean) => {
    notBusy(name)
    return profiles.launch(byName(name), tag, force === true)
  })
  ipcMain.handle('deleteProfile', (_e, name: string, tag: string) => {
    notBusy(name)
    return profiles.remove(byName(name), tag)
  })
  ipcMain.handle('editProfile', (_e, name: string, tag: string, label: string, note: string) =>
    profiles.edit(byName(name), tag, String(label), String(note ?? ''))
  )
  // byName makes sure the folder it reads from belongs to a real VM
  ipcMain.handle('profileShot', (_e, name: string, tag: string) => profiles.shot(byName(name).name, tag))

  ipcMain.handle('power', async (_e, name: string, action: PowerAction) => {
    // Force off stays available: it's the way out when a guest never finishes hibernating
    if (action === 'kill') return runner.kill(name)
    // pause, reset or shut down in the middle of a profile save would stall or break the hibernation
    notBusy(name)
    await runner[action](name)
  })

  ipcMain.handle('states', () => runner.allStates())
  const vmWork = (): Record<string, VmWork> => ({ ...profiles.work(), ...Object.fromEntries(diskWork) })
  ipcMain.handle('vmWork', (): VmWorkState => ({ work: vmWork(), tags: profiles.workTags() }))
  ipcMain.handle('diskHolds', () => runner.diskHolds())

  // the Summary tab's live screen
  ipcMain.handle('preview', async (_e, name: string): Promise<string | null> => {
    const png = await runner.screenPng(name)
    return png ? previews.get(name, png) : null
  })
  // the port forward editor warns about host ports something else already has
  ipcMain.handle('portState', (_e, port: unknown, proto: unknown): Promise<PortState> | PortState =>
    typeof port === 'number' && validPort(port) ? portState(port, proto === 'udp' ? 'udp' : 'tcp') : 'in-use'
  )
  ipcMain.handle('openDataFolder', () => shell.openPath(paths.root))
  // for toasts about a file. Limited to places the app keeps files, the renderer shouldn't be
  // able to point Explorer anywhere it likes
  ipcMain.handle('showInFolder', (_e, file: unknown) => {
    const err = showInFolderError(file, [paths.root], [...listConfigs(paths).map((c) => dirname(c.diskPath)), ...noteFolders])
    if (err) throw new Error(err)
    shell.showItemInFolder(file as string)
  })
  // openPath reports failures as a string instead of throwing, hand it to the renderer to show
  ipcMain.handle('openLog', async (_e, name: string): Promise<string> => {
    const file = logFile(paths.logs, listConfigs(paths), name)
    if (!existsSync(file)) return 'There is no log yet. It is written the first time the VM starts.'
    return shell.openPath(file)
  })
  ipcMain.handle('readLog', (_e, name: string) => {
    try {
      // an unknown name (VM just removed or renamed) reads as an empty log, like a VM that never ran
      const text = readFileSync(logFile(paths.logs, listConfigs(paths), name), 'utf8')
      return text.length > 200_000 ? text.slice(-200_000) : text // only the tail of huge logs
    } catch {
      return ''
    }
  })

  // ---- settings ----
  ipcMain.handle('settings', () => ctx.getSettings())
  ipcMain.handle('saveSettings', async (_e, s: AppSettings) => {
    const clean = normalizeSettings(s)
    if (clean.qemuPath && !(await checkQemu(clean.qemuPath))) throw new Error("That file doesn't run as QEMU. Pick qemu-system-x86_64.exe from your QEMU folder.")
    const envRoot = process.env.VMM_DATA_ROOT
    // only when the user picked another folder. Compared with the saved one, not paths.root: after
    // a startup fallback those differ, and the unplugged folder must not block saving the rest
    if (!envRoot && clean.dataRoot.toLowerCase() !== ctx.getSettings().dataRoot.toLowerCase()) {
      // a folder the app can't write would stop it from starting after the restart
      const problem = checkDataRoot(clean.dataRoot)
      if (problem) throw new Error(problem)
    }
    // with VMM_DATA_ROOT set (tests, dev runs) the data folder can't be changed here, and the
    // real settings file keeps its own data folder instead of getting the temp one written in
    const saved = saveSettings(ctx.settingsDir, envRoot ? { ...clean, dataRoot: loadSettings(ctx.settingsDir, {}).dataRoot } : clean)
    ctx.setSettings(envRoot ? { ...saved, dataRoot: envRoot } : saved)
    // the data folder is read once at startup, the QEMU path applies from the next start on
    return { restartNeeded: !envRoot && saved.dataRoot.toLowerCase() !== paths.root.toLowerCase() }
  })
  ipcMain.handle('checkQemu', (_e, path: unknown) => (typeof path === 'string' ? checkQemu(path) : null))
  ipcMain.handle('pickFolder', async (_e, current: string) => {
    const win = getWindow()
    const opts = { defaultPath: current || undefined, properties: ['openDirectory' as const, 'createDirectory' as const] }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return r.canceled ? null : r.filePaths[0] ?? null
  })
  ipcMain.handle('relaunch', () => {
    // a restart would kill running VMs, so it's refused instead
    const running = listConfigs(paths).filter((c) => runner.isRunning(c.name)).map((c) => c.name)
    if (running.length) throw new Error(`Power off ${running.join(', ')} first, a restart would cut ${running.length === 1 ? 'it' : 'them'} off.`)
    // a compact, clone or profile save would be cut off halfway too
    const busy = Object.entries(vmWork())
    if (busy.length) throw new Error(`${busy.map(([n, w]) => `${n} is ${workText[w]}`).join(', ')}. Wait for that to finish before restarting.`)
    ctx.relaunch()
  })

  return {
    runner,
    configs: () => listConfigs(paths),
    startVm,
    vmWork,
    isHibernating: (name) => hibernating.has(name),
    onWork: (cb) => {
      workListeners.add(cb)
      return () => workListeners.delete(cb)
    },
    dispose: () => {
      stopIsoWatch()
      if (isoRecheck) clearTimeout(isoRecheck)
      usage.stop()
    }
  }
}

/** The QEMU version if path is a qemu-system-x86_64.exe that runs, otherwise null. */
async function checkQemu(path: string): Promise<string | null> {
  if (!isAbsolute(path) || !/qemu-system-x86_64(\.exe)?$/i.test(path) || !existsSync(path)) return null
  return qemuVersion(path)
}
