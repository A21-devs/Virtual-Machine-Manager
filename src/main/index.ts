import { app, BrowserWindow, dialog, Menu, nativeImage, shell, Tray, type MenuItemConstructorOptions } from 'electron'
import { join } from 'node:path'
import icon from '../../resources/icon.png?asset'
import { workLabel, workText, type AppSettings, type CloseBehavior, type VmWork } from '@shared/ipc'
import { agentCall } from './agent'
import { registerIpc, type Backend } from './ipc'
import { dataPaths, type DataPaths } from './paths'
import { defaultSettings, loadSettings, saveSettings } from './settings'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let backend: Backend | null = null
let settings: AppSettings
// set once quitting is decided, so the window's close handler lets it through
let quitting = false
// Shut down VMs and quit is waiting for the guests. Closing or quitting again does nothing meanwhile
let shuttingDown = false
// Quit when it's done is waiting for profile or disk work. Ends the wait: true quits right away, false stays
let endWorkWait: ((quit: boolean) => void) | null = null
// the still working question is open. Quit and close don't open a second one meanwhile
let askingAboutWork = false
// a question about running VMs is open (still running, or Force off at the end of a shut down).
// Same rule: no second copy from the tray or the window, and closing the window leaves it up
let askingAboutVms = false

// a second copy would start the same VMs again and fight over their disks, so it only
// brings this window to the front
const firstInstance = app.requestSingleInstanceLock()
if (!firstInstance) app.exit(0)

function showWindow(): void {
  if (!mainWindow) return createWindow()
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1200,
    height: 760,
    minWidth: 900,
    minHeight: 560,
    show: false,
    icon,
    backgroundColor: '#1b1b1c',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#1b1b1c', symbolColor: '#ececee', height: 32 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: false
    }
  })

  mainWindow = win
  win.on('closed', () => (mainWindow = null))
  // VMM_SMOKE=1 loads the real app with the window hidden, checks the preload bridge and an IPC
  // round trip, prints SMOKE OK or SMOKE FAIL and exits. scripts/smoke.mjs runs it.
  if (process.env.VMM_SMOKE) {
    win.webContents.once('did-finish-load', async () => {
      try {
        const r = await win.webContents.executeJavaScript(
          `(async () => { for (let i = 0; i < 100 && !document.querySelector('.titlebar span'); i++) await new Promise((r) => setTimeout(r, 100)); const h = await window.vmm.host(); const l = await window.vmm.list(); const s = await window.vmm.settings(); return { api: Object.keys(window.vmm).length, qemu: h.qemuVersion, accel: h.accel, root: h.dataRoot, settingsRoot: s.dataRoot, vms: l.length, title: document.querySelector('.titlebar span')?.textContent ?? null } })()`
        )
        if (!r.title) throw new Error('the renderer did not render the title bar')
        console.log('SMOKE OK ' + JSON.stringify(r))
        app.exit(0)
      } catch (e) {
        console.log('SMOKE FAIL ' + String(e))
        app.exit(1)
      }
    })
    win.webContents.once('did-fail-load', (_e, code, desc) => {
      console.log(`SMOKE FAIL page did not load: ${desc} (${code})`)
      app.exit(1)
    })
  } else {
    win.once('ready-to-show', () => win.show())
  }
  // closing the window used to kill every running VM with it
  // and closing it with only a compact or a profile save going cut that off
  win.on('close', (e) => {
    if (quitting || !backend) return
    // a question is already up on this window, it gets answered there. This comes first because
    // the last guest can power itself off while the question is up, and closing the window then
    // takes the question with it and quits through window-all-closed
    if (askingAboutWork || askingAboutVms) return e.preventDefault()
    if (backend.runner.runningNames().length === 0 && !hasWork()) return
    e.preventDefault()
    // already waiting for the guests or the work: just put the window away again
    if (shuttingDown || endWorkWait) win.hide()
    else if (settings.closeBehavior === 'tray') hideToTray()
    else void quitFromClose()
  })

  // open external links in the real browser, never inside the app
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function ensureTray(): void {
  if (tray) return
  tray = new Tray(nativeImage.createFromPath(icon).resize({ width: 16, height: 16 }))
  tray.setToolTip('Virtual Machine Manager')
  tray.on('click', showWindow)
  updateTrayMenu()
}

function updateTrayMenu(): void {
  if (!tray || !backend) return
  const runner = backend.runner
  const names = runner.runningNames()
  const work = backend.vmWork()
  const vmItems: MenuItemConstructorOptions[] = names.map((n) => {
    const status = runner.state(n).status
    const w = work[n]
    return {
      // during a profile save the VM still shows as running until the guest has hibernated
      label: `${n} (${w ? workLabel[w].toLowerCase() : status})`,
      submenu: [
        // a power button press in the middle of a hibernate can turn it into a plain shutdown.
        // Same rule as the toolbar: everything but Force off waits for the work
        { label: 'Shut down', enabled: status === 'running' && !w, click: () => void shutDownFromTray(n) },
        { label: 'Force off', click: () => runner.kill(n) }
      ]
    }
  })
  tray.setContextMenu(
    Menu.buildFromTemplate([
      ...(shuttingDown ? [{ label: 'Shutting down, quits when the VMs are off', enabled: false }, { type: 'separator' as const }] : []),
      ...(endWorkWait
        ? [
            { label: 'Quits when the work is done', enabled: false },
            { label: 'Quit now', click: () => endWorkWait?.(true) },
            { label: "Don't quit", click: () => endWorkWait?.(false) },
            { type: 'separator' as const }
          ]
        : []),
      { label: 'Open Virtual Machine Manager', click: showWindow },
      { type: 'separator' },
      ...(vmItems.length ? vmItems : [{ label: 'No VMs running', enabled: false }]),
      { type: 'separator' },
      // while waiting for the work, Quit now above is the way to quit
      ...(endWorkWait ? [] : [{ label: 'Quit', click: () => void requestQuit() }])
    ])
  )
  tray.setToolTip(names.length ? `Virtual Machine Manager, ${names.length} running` : 'Virtual Machine Manager')
}

/** the menu may be stale by the time it's clicked, so the work is checked again */
async function shutDownFromTray(name: string): Promise<void> {
  if (!backend || backend.vmWork()[name]) return
  await backend.runner.shutdown(name).catch(() => undefined)
}

// the first time the window goes to the tray in a run, say where it went. On Windows 11 a new
// tray icon sits in the overflow by default, so otherwise the app just seems to vanish
let toldAboutTray = false

function hideToTray(announce = true): void {
  ensureTray()
  mainWindow?.hide()
  if (announce && !toldAboutTray) {
    toldAboutTray = true
    tray?.displayBalloon({
      title: 'Still running in the tray',
      content: 'Your VMs keep running. Click the tray icon to open the app again, or right-click it to quit.',
      noSound: true
    })
  }
}

/** Quit from the tray: same question as closing the window, minus the tray option */
async function requestQuit(): Promise<void> {
  if (shuttingDown || endWorkWait) return
  // a question is already up: show it instead of a second copy, so the click isn't a no-op
  if (askingAboutWork || askingAboutVms) return showWindow()
  if (backend && hasWork() && !(await workFirst())) return
  if (!backend || backend.runner.runningNames().length === 0) {
    quitting = true
    app.quit()
    return
  }
  showWindow()
  await askAndQuit(false)
}

/** closing the window when it doesn't go to the tray */
async function quitFromClose(): Promise<void> {
  if (hasWork() && !(await workFirst())) return
  if (backend!.runner.runningNames().length === 0) {
    quitting = true
    app.quit()
  } else if (settings.closeBehavior === 'quit') await shutDownAllAndQuit()
  else await askAndQuit(true)
}

function hasWork(): boolean {
  return Object.keys(backend!.vmWork()).length > 0
}

/** what quitting in the middle of the work leaves behind */
const cutOff: Record<VmWork, string> = {
  saving: 'no profile is made and the VM is not started again',
  launching: 'the VM may be rolled back to the profile without being started',
  removing: 'the profile may not be deleted',
  cloning: 'the unfinished copy of the disk stays in the disks folder',
  compacting: 'the unfinished compacted copy stays next to the disk until the next compact',
  growing: 'the disk may not get its new size'
}

const WAIT = "Quit when it's done"
const NOW = 'Quit anyway'

/**
 * Asked before quitting while a profile save or disk work runs, none of which survives the app
 * quitting. True to go on with the quit (right away, or once the work has finished), false to stay.
 */
async function workFirst(): Promise<boolean> {
  const work = Object.entries(backend!.vmWork())
  const buttons = [WAIT, NOW, 'Cancel']
  const opts = {
    type: 'warning' as const,
    title: 'Still working',
    message: work.map(([n, w]) => `${n} is ${workText[w]}.`).join('\n'),
    detail: `If the app quits now, ${[...new Set(work.map(([, w]) => cutOff[w]))].join(', and ')}.`,
    buttons,
    cancelId: 2,
    defaultId: 0,
    noLink: true
  }
  showWindow()
  askingAboutWork = true
  let choice: string | undefined
  try {
    const r = mainWindow ? await dialog.showMessageBox(mainWindow, opts) : await dialog.showMessageBox(opts)
    choice = buttons[r.response]
  } finally {
    askingAboutWork = false
  }
  if (choice === NOW) return true
  if (choice !== WAIT) return false
  // the work may have finished while the question was up
  if (!hasWork()) return true
  hideToTray(false)
  tray?.displayBalloon({
    title: 'Quitting when the work is done',
    content: 'The app quits once it has finished. Right-click the tray icon to quit now or to stay.',
    noSound: true
  })
  return allWorkDone()
}

/** resolves true once no VM has work running or Quit now was picked in the tray, false for Don't quit */
function allWorkDone(): Promise<boolean> {
  return new Promise((resolve) => {
    const finish = (quit: boolean) => {
      off()
      endWorkWait = null
      updateTrayMenu()
      resolve(quit)
    }
    const off = backend!.onWork(() => {
      if (!hasWork()) finish(true)
    })
    endWorkWait = finish
    updateTrayMenu()
  })
}

const KEEP = 'Keep them running in the tray'
const SHUT = 'Shut down VMs and quit'

async function askAndQuit(fromClose: boolean): Promise<void> {
  if (shuttingDown || askingAboutVms) return
  // after Quit when it's done the window is in the tray
  showWindow()
  const names = backend!.runner.runningNames()
  const buttons = fromClose ? [KEEP, SHUT, 'Cancel'] : [SHUT, 'Cancel']
  const opts = {
    type: 'question' as const,
    title: 'VMs are still running',
    message: `${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} still running.`,
    detail: fromClose
      ? 'In the tray they keep running and you can open the app again from the tray icon. Shutting down asks each guest to shut down cleanly first.'
      : 'Shutting down asks each guest to shut down cleanly first.',
    buttons,
    cancelId: buttons.length - 1,
    defaultId: 0,
    // only when closing: from the tray's Quit there's just one real choice to remember
    checkboxLabel: fromClose ? "Don't ask again (change this in Settings)" : undefined,
    noLink: true
  }
  askingAboutVms = true
  let r: Electron.MessageBoxReturnValue
  try {
    r = mainWindow ? await dialog.showMessageBox(mainWindow, opts) : await dialog.showMessageBox(opts)
  } finally {
    askingAboutVms = false
  }
  const choice = buttons[r.response]
  if (r.checkboxChecked && (choice === KEEP || choice === SHUT)) rememberClose(choice === KEEP ? 'tray' : 'quit')
  if (choice === KEEP) return hideToTray()
  if (choice === SHUT) return shutDownAllAndQuit()
}

function rememberClose(closeBehavior: CloseBehavior): void {
  settings = { ...settings, closeBehavior }
  // with VMM_DATA_ROOT set, settings.dataRoot is the temp folder. The file keeps its own
  const dir = app.getPath('userData')
  const dataRoot = process.env.VMM_DATA_ROOT ? loadSettings(dir, {}).dataRoot : settings.dataRoot
  try {
    saveSettings(dir, { ...settings, dataRoot })
  } catch {
    // not saved: it asks again next time, which is fine
  }
}

/** resolves once the VM has no profile operation or disk work running */
function workDone(name: string): Promise<void> {
  return new Promise((resolve) => {
    if (!backend!.vmWork()[name]) return resolve()
    const off = backend!.onWork(() => {
      if (backend!.vmWork()[name]) return
      off()
      resolve()
    })
  })
}

/** waits until the guest agent answers, up to timeoutMs. Gives up early if the VM goes away */
async function guestBack(name: string, timeoutMs: number): Promise<void> {
  const runner = backend!.runner
  const until = Date.now() + timeoutMs
  while (Date.now() < until && runner.isRunning(name)) {
    try {
      await agentCall(runner.agentPortOf(name), 'guest-ping', 2000)
      return
    } catch {
      await new Promise((r) => setTimeout(r, 1000))
    }
  }
}

async function shutDownAllAndQuit(): Promise<void> {
  const runner = backend!.runner
  const names = runner.runningNames()
  shuttingDown = true
  // the window goes away right away so the click visibly did something. The tray says what's going on
  hideToTray(false) // it shows its own balloon below
  updateTrayMenu()
  tray?.displayBalloon({
    title: 'Shutting down',
    content: `Waiting for ${names.length === 1 ? names[0] : `${names.length} VMs`} to shut down, then the app quits.`,
    noSound: true
  })
  // a paused guest can't react to the power button, so let it run first. A VM in the middle of a
  // profile save or delete gets the power button press once that's done, not while the guest hibernates
  await Promise.all(
    names.map(async (n) => {
      const saving = backend!.vmWork()[n] === 'saving'
      await workDone(n)
      if (!runner.isRunning(n)) return
      // a session save boots the VM again right before it ends, and the guest misses a power button
      // press while it's still resuming from hibernate. It has the agent, so wait for that to answer
      if (saving) await guestBack(n, 120_000)
      try {
        if (runner.state(n).status === 'paused') await runner.resume(n)
        await runner.shutdown(n)
      } catch {
        // no QMP connection: it ends up in the force off question below
      }
    })
  )
  if (!(await waitForShutdown(names))) return
  quitting = true
  app.quit()
}

const FORCE = 'Force off and quit'
const MORE = 'Wait another minute'
const MINUTE = 60_000

/**
 * Waits a minute for each guest, then asks about the ones still up. True to go on with the quit,
 * false if the user cancelled. A Windows guest installing updates on shutdown regularly needs
 * longer than a minute, so the question offers another minute as well as Force off.
 */
async function waitForShutdown(names: string[]): Promise<boolean> {
  const runner = backend!.runner
  let waiting = names
  // real time, not rounds of the question: it counts a question left unanswered for a while too
  const since = Date.now()
  for (;;) {
    const done = await Promise.all(waiting.map((n) => runner.waitForExit(n, MINUTE)))
    waiting = waiting.filter((_n, i) => !done[i])
    if (!waiting.length) return true
    const minutes = Math.max(1, Math.round((Date.now() - since) / MINUTE))
    const opts = {
      type: 'warning' as const,
      title: 'Still running',
      message: `${waiting.join(', ')} ${waiting.length === 1 ? 'has' : 'have'} not shut down ${minutes === 1 ? 'within a minute' : `in ${minutes} minutes`}.`,
      detail: `A guest installing updates on shutdown can take a few minutes. Force off loses anything unsaved inside ${waiting.length === 1 ? 'it' : 'them'}.`,
      buttons: [MORE, FORCE, 'Cancel'],
      cancelId: 2,
      defaultId: 0,
      noLink: true
    }
    showWindow()
    // same as the other questions: closing the window leaves this one up instead of hiding it
    askingAboutVms = true
    let r: Electron.MessageBoxReturnValue
    try {
      r = mainWindow ? await dialog.showMessageBox(mainWindow, opts) : await dialog.showMessageBox(opts)
    } finally {
      askingAboutVms = false
    }
    const choice = opts.buttons[r.response]
    if (choice === FORCE) return true
    if (choice !== MORE) {
      shuttingDown = false
      updateTrayMenu()
      return false
    }
    // back out of the way for the next minute, the tray already says what the app is waiting for
    hideToTray(false)
  }
}

app.on('second-instance', showWindow)

app.whenReady().then(() => {
  if (!firstInstance) return
  const settingsDir = app.getPath('userData')
  settings = loadSettings(settingsDir)
  let paths: DataPaths
  let fallbackFrom: string | null = null
  try {
    paths = dataPaths(settings.dataRoot)
  } catch {
    // the saved folder is gone or can't be written (unplugged drive, no permission). Start with
    // the default one for this run instead of not starting at all. settings keeps the saved
    // folder, so saving something else in Settings doesn't overwrite it with the fallback.
    fallbackFrom = settings.dataRoot
    paths = dataPaths(defaultSettings().dataRoot)
  }
  backend = registerIpc({
    paths,
    getWindow: () => mainWindow,
    settingsDir,
    getSettings: () => settings,
    setSettings: (s) => (settings = s),
    relaunch: () => {
      quitting = true
      app.relaunch()
      app.quit() // before-quit still stops the folder watcher and the usage sampler
    }
  })
  backend.runner.on('state', updateTrayMenu)
  backend.onWork(updateTrayMenu)
  app.on('before-quit', () => {
    quitting = true
    backend?.dispose()
    backend?.runner.killAll()
  })
  // auto-start runs when the renderer asks for it (the 'autostart' IPC), once it can show errors
  createWindow()
  if (fallbackFrom) {
    const msg = `Your data folder ${fallbackFrom} can't be used right now, so the app is using ${paths.root} for this run. Plug the drive in and restart, or pick another folder in Settings.`
    void (mainWindow ? dialog.showMessageBox(mainWindow, { type: 'warning', title: 'Data folder not found', message: msg }) : dialog.showMessageBox({ type: 'warning', message: msg }))
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  // the window only closes for real when no VM is running (otherwise the close handler asks
  // first), so there's nothing left for a tray icon to hold on to
  if (process.platform !== 'darwin') app.quit()
})
