import { app, BrowserWindow, dialog, Menu, nativeImage, shell, Tray } from 'electron'
import { join } from 'node:path'
import icon from '../../resources/icon.png?asset'
import type { AppSettings, CloseBehavior } from '@shared/ipc'
import { agentCall } from './agent'
import { registerIpc, type Backend } from './ipc'
import { dataPaths, type DataPaths } from './paths'
import { QuitFlow, trayMenu } from './quitFlow'
import { defaultSettings, loadSettings, saveSettings } from './settings'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let backend: Backend | null = null
let settings: AppSettings
// the questions and the waiting behind closing the window and quitting, see quitFlow.ts
let quitFlow: QuitFlow | null = null
// set once quitting is decided, so the window's close handler lets it through
let quitting = false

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
    if (quitting || !quitFlow) return
    if (quitFlow.onClose()) e.preventDefault()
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
  if (!tray || !backend || !quitFlow) return
  const runner = backend.runner
  const names = runner.runningNames()
  const items = trayMenu({
    names,
    status: (n) => runner.state(n).status,
    work: backend.vmWork(),
    shuttingDown: quitFlow.shuttingDown,
    waitingForWork: quitFlow.waitingForWork,
    open: showWindow,
    shutDown: (n) => void shutDownFromTray(n),
    resume: (n) => void resumeFromTray(n),
    saving: (n) => backend?.isHibernating(n) ?? false,
    saveState: saveStateFromTray,
    forceOff: (n) => runner.kill(n),
    endWait: (q) => quitFlow?.endWait(q),
    quit: () => void quitFlow?.requestQuit()
  })
  tray.setContextMenu(Menu.buildFromTemplate(items))
  tray.setToolTip(names.length ? `Virtual Machine Manager, ${names.length} running` : 'Virtual Machine Manager')
}

/** from the tray the window is most likely hidden, so a failed action is said in a balloon */
function trayFailed(title: string, e: unknown): void {
  tray?.displayBalloon({ title, content: e instanceof Error ? e.message : String(e), noSound: true })
}

/**
 * the menu may be stale by the time it's clicked, so the checks behind "enabled" are made
 * again. Only a running VM gets the power button: a paused guest would hold on to it and shut
 * down later, as soon as it's resumed
 */
async function shutDownFromTray(name: string): Promise<void> {
  if (!backend || backend.vmWork()[name] || backend.runner.state(name).status !== 'running') return
  try {
    // inside the try: shutdown() throws before returning a promise when QMP isn't connected
    await backend.runner.shutdown(name)
  } catch (e) {
    trayFailed(`Couldn't shut down ${name}`, e)
  }
}

/** same checks as Shut down, and only a VM that is still paused gets 'cont' */
async function resumeFromTray(name: string): Promise<void> {
  if (!backend || backend.vmWork()[name] || backend.runner.state(name).status !== 'paused') return
  try {
    await backend.runner.resume(name)
  } catch (e) {
    trayFailed(`Couldn't resume ${name}`, e)
  }
}

/**
 * Save state runs in the window like the toolbar's, so the guest setup dialog, Save anyway and
 * the saving state behave the same. The window stays hidden unless the save needs an answer.
 */
function saveStateFromTray(name: string): void {
  if (!backend || backend.vmWork()[name] || backend.isHibernating(name) || backend.runner.state(name).status !== 'running') return
  if (!mainWindow) {
    // closed rather than hidden: nothing is listening, so open it and let the toolbar do it
    showWindow()
    tray?.displayBalloon({ title: `${name} wasn't saved`, content: 'The window had to be opened first. Use Save state in the toolbar.', noSound: true })
    return
  }
  mainWindow.webContents.send('tray:save-state', name)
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
  const be = backend
  quitFlow = new QuitFlow({
    runner: be.runner,
    vmWork: () => be.vmWork(),
    onWork: (cb) => be.onWork(cb),
    ask: (q) => (mainWindow ? dialog.showMessageBox(mainWindow, q) : dialog.showMessageBox(q)),
    show: showWindow,
    hide: () => mainWindow?.hide(),
    toTray: hideToTray,
    balloon: (b) => tray?.displayBalloon({ ...b, noSound: true }),
    updateTray: updateTrayMenu,
    quit: () => {
      quitting = true
      app.quit()
    },
    closeBehavior: () => settings.closeBehavior,
    rememberClose,
    guestBack,
    now: () => Date.now()
  })
  be.runner.on('state', updateTrayMenu)
  be.onWork(updateTrayMenu)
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
