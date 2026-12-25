import { workLabel, workText, type CloseBehavior, type VmWork } from '@shared/ipc'

/** A message box, the same shape Electron's dialog.showMessageBox takes. */
export interface Question {
  type: 'question' | 'warning'
  title: string
  message: string
  detail?: string
  buttons: string[]
  cancelId: number
  defaultId?: number
  checkboxLabel?: string
  noLink: true
}

export interface Answer {
  response: number
  checkboxChecked?: boolean
}

/** What the quit flow needs from VmRunner. */
export interface QuitRunner {
  runningNames(): string[]
  isRunning(name: string): boolean
  state(name: string): { status: string }
  resume(name: string): Promise<unknown>
  shutdown(name: string): Promise<unknown>
  waitForExit(name: string, timeoutMs: number): Promise<boolean>
  /** while held, the VM can't be started (by unfinished work the quit no longer waits for) */
  holdStarts(name: string, hold: boolean): void
}

/** What the quit flow needs from the app around it: the window, the tray and the dialogs. */
export interface QuitHost {
  runner: QuitRunner
  /** VMs with a profile operation or disk work running, and which */
  vmWork(): Record<string, VmWork>
  /** called whenever a VM starts or finishes work, returns a function that stops it */
  onWork(cb: () => void): () => void
  /** shows a message box on the main window and resolves with the button the user picked */
  ask(q: Question): Promise<Answer>
  /** brings the window up, creating it again if it was closed */
  show(): void
  /** hides the window without saying anything about the tray */
  hide(): void
  /** hides the window to the tray; announce says where it went, the first time in a run */
  toTray(announce?: boolean): void
  balloon(b: { title: string; content: string }): void
  /** rebuilds the tray menu, which shows what the app is waiting for */
  updateTray(): void
  /** quits for real */
  quit(): void
  closeBehavior(): CloseBehavior
  /** saves a new close behavior, for the question's Don't ask again */
  rememberClose(b: CloseBehavior): void
  /** waits until the guest agent answers again, up to timeoutMs */
  guestBack(name: string, timeoutMs: number): Promise<void>
  now(): number
}

/** what quitting in the middle of the work leaves behind */
const cutOff: Record<VmWork, string> = {
  saving: 'no profile is made and the VM is not started again',
  launching: 'the VM may be rolled back to the profile without being started',
  removing: 'the profile may not be deleted',
  cloning: 'the unfinished clone is undone the next time the app starts',
  compacting: 'the unfinished compacted copy is deleted the next time the app starts',
  growing: 'the disk may not get its new size'
}

const WAIT = "Quit when it's done"
const NOW = 'Quit anyway'
const KEEP = 'Keep them running in the tray'
const SHUT = 'Shut down VMs and quit'
const FORCE = 'Force off and quit'
const MORE = 'Wait another minute'
// not Cancel: the guests already got the power button, and nothing here can take that back
const STAY = "Don't quit"
const MINUTE = 60_000

/** VMs whose work the user chose to leave unfinished. Quitting doesn't wait for theirs */
type Abandoned = ReadonlySet<string>
const NONE: Abandoned = new Set()

/**
 * Closing the window and quitting: the questions about running VMs and unfinished work, the
 * waiting that follows, and what the tray offers meanwhile. It keeps no Electron objects of its
 * own, so the orderings here (work finishing while a question is open, a guest that never shuts
 * down) can be tested with fakes.
 */
export class QuitFlow {
  private shutting = false
  /** a question is open on the window: no second copy, and closing the window leaves it up */
  private asking = false
  /** set while Quit when it's done waits. Ends the wait: true quits right away, false stays */
  private endWorkWait: ((quit: boolean) => void) | null = null

  constructor(private readonly host: QuitHost) {}

  /** true while Shut down VMs and quit is waiting for the guests */
  get shuttingDown(): boolean {
    return this.shutting
  }

  /** true while Quit when it's done is waiting for profile or disk work */
  get waitingForWork(): boolean {
    return this.endWorkWait !== null
  }

  /** the tray's Quit now and Don't quit while the work is being waited for */
  endWait(quit: boolean): void {
    this.endWorkWait?.(quit)
  }

  /**
   * The window's close button. True to keep the window (the caller calls preventDefault), false
   * to let it close. Anything else that has to happen is started here.
   */
  onClose(): boolean {
    const host = this.host
    // a question is already up on this window, it gets answered there. This comes first because
    // the last guest can power itself off while the question is up, and closing the window then
    // takes the question with it
    if (this.asking) return true
    if (host.runner.runningNames().length === 0 && !this.hasWork()) return false
    // already waiting for the guests or the work: just put the window away again
    if (this.shutting || this.endWorkWait) host.hide()
    else if (host.closeBehavior() === 'tray') host.toTray()
    else void this.quitFromClose()
    return true
  }

  /** Quit from the tray: same questions as closing the window, minus the tray option */
  async requestQuit(): Promise<void> {
    const host = this.host
    if (this.shutting || this.endWorkWait) return
    // a question is already up: show it instead of a second copy, so the click isn't a no-op
    if (this.asking) return host.show()
    const abandoned = this.hasWork() ? await this.workFirst() : NONE
    if (!abandoned) return
    if (host.runner.runningNames().length === 0) return host.quit()
    host.show()
    if (!(await this.askAndQuit(false, abandoned))) this.release(abandoned)
  }

  /** closing the window when it doesn't go to the tray */
  private async quitFromClose(): Promise<void> {
    const host = this.host
    const abandoned = this.hasWork() ? await this.workFirst() : NONE
    if (!abandoned) return
    if (host.runner.runningNames().length === 0) return host.quit()
    if (host.closeBehavior() === 'quit') return this.shutDownAllAndQuit(abandoned)
    if (!(await this.askAndQuit(true, abandoned))) this.release(abandoned)
  }

  private hasWork(): boolean {
    return Object.keys(this.host.vmWork()).length > 0
  }

  /** asks, and marks a question as open for as long as it is up. Undefined choice: dismissed */
  private async question(q: Question): Promise<{ choice?: string; checked?: boolean }> {
    this.asking = true
    try {
      const r = await this.host.ask(q)
      return { choice: q.buttons[r.response], checked: r.checkboxChecked }
    } finally {
      this.asking = false
    }
  }

  /**
   * Asked before quitting while a profile save or disk work runs, none of which survives the app
   * quitting. False to stay. Otherwise the quit goes on, right away or once the work has finished,
   * and the result names the VMs whose work was left unfinished (Quit anyway, or Quit now in the
   * tray), so the rest of the quit doesn't wait for it after all.
   */
  private async workFirst(): Promise<Abandoned | false> {
    const host = this.host
    const work = Object.entries(host.vmWork())
    host.show()
    const { choice } = await this.question({
      type: 'warning',
      title: 'Still working',
      message: work.map(([n, w]) => `${n} is ${workText[w]}.`).join('\n'),
      detail: `If the app quits now, ${[...new Set(work.map(([, w]) => cutOff[w]))].join(', and ')}.`,
      buttons: [WAIT, NOW, 'Cancel'],
      cancelId: 2,
      defaultId: 0,
      noLink: true
    })
    // only the VMs the question named: work that started while it was up wasn't asked about
    if (choice === NOW) return this.abandon(new Set(work.map(([n]) => n)))
    if (choice !== WAIT) return false
    // the work may have finished while the question was up
    if (!this.hasWork()) return NONE
    host.toTray(false)
    host.balloon({
      title: 'Quitting when the work is done',
      content: 'The app quits once it has finished. Right-click the tray icon to quit now or to stay.'
    })
    const quit = await this.allWorkDone()
    if (!quit) return false
    // Quit now in the tray leaves whatever is still running unfinished
    return this.abandon(new Set(Object.keys(host.vmWork())))
  }

  /**
   * The quit no longer waits for these VMs' work, which keeps running until the app is gone. A
   * session save boots the guest again at its end, only for the quit to kill it, so hold that off.
   */
  private abandon(names: Abandoned): Abandoned {
    for (const n of names) this.host.runner.holdStarts(n, true)
    return names
  }

  /** the quit didn't happen after all, the abandoned work may finish normally again */
  private release(names: Abandoned): void {
    for (const n of names) this.host.runner.holdStarts(n, false)
  }

  /** resolves true once no VM has work running or Quit now was picked in the tray, false for Don't quit */
  private allWorkDone(): Promise<boolean> {
    return new Promise((resolve) => {
      const finish = (quit: boolean): void => {
        off()
        this.endWorkWait = null
        this.host.updateTray()
        resolve(quit)
      }
      const off = this.host.onWork(() => {
        if (!this.hasWork()) finish(true)
      })
      this.endWorkWait = finish
      this.host.updateTray()
    })
  }

  /** true once the app is on its way out (shutting down the VMs), false if it stays */
  private async askAndQuit(fromClose: boolean, abandoned: Abandoned): Promise<boolean> {
    const host = this.host
    if (this.shutting || this.asking) return false
    // after Quit when it's done the window is in the tray
    host.show()
    const names = host.runner.runningNames()
    const { choice, checked } = await this.question({
      type: 'question',
      title: 'VMs are still running',
      message: `${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} still running.`,
      detail: fromClose
        ? 'In the tray they keep running and you can open the app again from the tray icon. Shutting down asks each guest to shut down cleanly first.'
        : 'Shutting down asks each guest to shut down cleanly first.',
      buttons: fromClose ? [KEEP, SHUT, 'Cancel'] : [SHUT, 'Cancel'],
      cancelId: fromClose ? 2 : 1,
      defaultId: 0,
      // only when closing: from the tray's Quit there's just one real choice to remember
      checkboxLabel: fromClose ? "Don't ask again (change this in Settings)" : undefined,
      noLink: true
    })
    if (checked && (choice === KEEP || choice === SHUT)) {
      host.rememberClose(choice === KEEP ? 'tray' : 'quit')
    }
    if (choice === SHUT) {
      // it lets go of the abandoned VMs itself if the quit is cancelled later on
      await this.shutDownAllAndQuit(abandoned)
      return true
    }
    if (choice === KEEP) host.toTray()
    return false
  }

  private async shutDownAllAndQuit(abandoned: Abandoned): Promise<void> {
    const host = this.host
    const runner = host.runner
    const names = runner.runningNames()
    this.shutting = true
    // the window goes away right away so the click visibly did something. The tray says what's going on
    host.toTray(false) // it shows its own balloon below
    host.updateTray()
    host.balloon({
      title: 'Shutting down',
      content: `Waiting for ${names.length === 1 ? names[0] : `${names.length} VMs`} to shut down, then the app quits.`
    })
    // a paused guest can't react to the power button, so let it run first. A VM in the middle of a
    // profile save or delete gets the power button press once that's done, not while the guest
    // hibernates. Unless the user already said to leave that work unfinished: then waiting for it
    // only makes the quit look stuck, and a hibernate the power button turns into a shutdown is fine
    // VMs the power button press didn't reach (no QMP connection): they won't turn off on their own
    const unreached = new Set<string>()
    const press = async (n: string): Promise<void> => {
      if (!(await this.pressPower(n))) unreached.add(n)
    }
    await Promise.all(
      names.map(async (n) => {
        if (abandoned.has(n)) return press(n)
        const saving = host.vmWork()[n] === 'saving'
        await this.workDone(n)
        if (!runner.isRunning(n)) return
        // a session save boots the VM again right before it ends, and the guest misses a power button
        // press while it's still resuming from hibernate. It has the agent, so wait for that to answer
        if (saving) await host.guestBack(n, 120_000)
        await press(n)
      })
    )
    if (!(await this.waitForShutdown(names, unreached))) return this.release(abandoned)
    host.quit()
  }

  /**
   * Waits a minute for each guest, then asks about the ones still up. True to go on with the quit,
   * false if the user cancelled. A Windows guest installing updates on shutdown regularly needs
   * longer than a minute, so the question offers another minute as well as Force off.
   */
  private async waitForShutdown(names: string[], unreached: ReadonlySet<string>): Promise<boolean> {
    const host = this.host
    let waiting = names
    // real time, not rounds of the question: it counts a question left unanswered for a while too
    const since = host.now()
    for (;;) {
      const done = await Promise.all(waiting.map((n) => host.runner.waitForExit(n, MINUTE)))
      waiting = waiting.filter((_n, i) => !done[i])
      if (!waiting.length) return true
      const minutes = Math.max(1, Math.round((host.now() - since) / MINUTE))
      const off = names.filter((n) => !waiting.includes(n))
      const asked = waiting.filter((n) => !unreached.has(n))
      const notAsked = waiting.filter((n) => unreached.has(n))
      host.show()
      const { choice } = await this.question({
        type: 'warning',
        title: 'Still running',
        message: `${waiting.join(', ')} ${waiting.length === 1 ? 'has' : 'have'} not shut down ${minutes === 1 ? 'within a minute' : `in ${minutes} minutes`}.`,
        detail: [
          // so Don't quit doesn't leave the user wondering where the other VMs went
          off.length ? `${off.join(', ')} ${off.length === 1 ? 'is' : 'are'} already off.` : '',
          `A guest installing updates on shutdown can take a few minutes. Force off loses anything unsaved inside ${waiting.length === 1 ? 'it' : 'them'}.`,
          asked.length
            ? `Don't quit keeps the app open, but ${asked.length === waiting.length ? (asked.length === 1 ? 'the guest was' : 'the guests were') : asked.join(', ') + (asked.length === 1 ? ' was' : ' were')} already asked to shut down and may still turn off.`
            : '',
          notAsked.length
            ? `The app couldn't reach ${notAsked.join(', ')} to ask ${notAsked.length === 1 ? 'it' : 'them'} to shut down, so ${notAsked.length === 1 ? 'it' : 'they'} won't turn off by ${notAsked.length === 1 ? 'itself' : 'themselves'}. Force off is the way to turn ${notAsked.length === 1 ? 'it' : 'them'} off.`
            : ''
        ]
          .filter(Boolean)
          .join('\n\n'),
        // waiting longer only helps a guest that got the power button
        buttons: asked.length ? [MORE, FORCE, STAY] : [FORCE, STAY],
        cancelId: asked.length ? 2 : 1,
        defaultId: 0,
        noLink: true
      })
      if (choice === FORCE) return true
      if (choice !== MORE) {
        this.shutting = false
        host.updateTray()
        return false
      }
      // back out of the way for the next minute, the tray already says what the app is waiting for
      host.toTray(false)
    }
  }

  /** false if the press didn't reach a running guest */
  private async pressPower(name: string): Promise<boolean> {
    const runner = this.host.runner
    if (!runner.isRunning(name)) return true
    try {
      if (runner.state(name).status === 'paused') await runner.resume(name)
      await runner.shutdown(name)
      return true
    } catch {
      // no QMP connection: it ends up in the force off question, which says so
      return false
    }
  }

  /** resolves once the VM has no profile operation or disk work running */
  private workDone(name: string): Promise<void> {
    return new Promise((resolve) => {
      if (!this.host.vmWork()[name]) return resolve()
      const off = this.host.onWork(() => {
        if (this.host.vmWork()[name]) return
        off()
        resolve()
      })
    })
  }
}

/** A tray menu item, the subset of Electron's MenuItemConstructorOptions the tray menu uses. */
export interface TrayItem {
  label?: string
  type?: 'separator'
  enabled?: boolean
  click?: () => void
  submenu?: TrayItem[]
}

/** The tray menu: what the app is waiting for, each running VM, and Quit. */
export function trayMenu(o: {
  names: string[]
  status: (name: string) => string
  work: Record<string, VmWork>
  shuttingDown: boolean
  waitingForWork: boolean
  open: () => void
  shutDown: (name: string) => void
  resume: (name: string) => void
  /** the guest is hibernating for a Save state */
  saving: (name: string) => boolean
  saveState: (name: string) => void
  forceOff: (name: string) => void
  endWait: (quit: boolean) => void
  quit: () => void
}): TrayItem[] {
  const vmItems: TrayItem[] = o.names.map((n) => {
    const status = o.status(n)
    const w = o.work[n]
    const saving = o.saving(n)
    return {
      // during a profile save the VM still shows as running until the guest has hibernated
      label: `${n} (${w ? workLabel[w].toLowerCase() : saving ? 'saving state' : status})`,
      submenu: [
        // a paused VM can't react to Shut down, so without this the window had to be opened to
        // get it going again. Only there for paused ones, like the toolbar's Resume
        ...(status === 'paused' ? [{ label: 'Resume', enabled: !w, click: () => o.resume(n) }] : []),
        // same rules as the toolbar: running, no work, not already hibernating
        { label: 'Save state', enabled: status === 'running' && !w && !saving, click: () => o.saveState(n) },
        // a power button press in the middle of a hibernate can turn it into a plain shutdown.
        // Same rule as the toolbar: everything but Force off waits for the work
        { label: 'Shut down', enabled: status === 'running' && !w, click: () => o.shutDown(n) },
        { label: 'Force off', click: () => o.forceOff(n) }
      ]
    }
  })
  return [
    ...(o.shuttingDown ? [{ label: 'Shutting down, quits when the VMs are off', enabled: false }, { type: 'separator' as const }] : []),
    ...(o.waitingForWork
      ? [
          { label: 'Quits when the work is done', enabled: false },
          { label: 'Quit now', click: () => o.endWait(true) },
          { label: "Don't quit", click: () => o.endWait(false) },
          { type: 'separator' as const }
        ]
      : []),
    { label: 'Open Virtual Machine Manager', click: o.open },
    { type: 'separator' as const },
    ...(vmItems.length ? vmItems : [{ label: 'No VMs running', enabled: false }]),
    { type: 'separator' as const },
    // while waiting for the work, Quit now above is the way to quit
    ...(o.waitingForWork ? [] : [{ label: 'Quit', click: o.quit }])
  ]
}

/** What a click on a VM's tray menu item needs from the app around it. */
export interface TrayHost {
  runner: Pick<QuitRunner, 'state' | 'shutdown' | 'resume'>
  vmWork(): Record<string, VmWork>
  /** the guest is hibernating for a Save state */
  isHibernating(name: string): boolean
  /** brings the window up, creating it again if it was closed */
  show(): void
  balloon(b: { title: string; content: string }): void
  /** has the window save the VM like its toolbar does. False if there is no window */
  saveInWindow(name: string): boolean
}

/**
 * The clicks behind the VM items in the tray menu. The menu may be stale by the time it's clicked,
 * so the checks behind "enabled" are made again.
 */
export function trayActions(host: TrayHost): {
  shutDown: (name: string) => Promise<void>
  resume: (name: string) => Promise<void>
  saveState: (name: string) => void
} {
  const ready = (name: string, status: string): boolean => !host.vmWork()[name] && host.runner.state(name).status === status
  /** from the tray the window is most likely hidden, so a failed action is said in a balloon */
  const failed = (title: string, e: unknown): void => host.balloon({ title, content: e instanceof Error ? e.message : String(e) })
  return {
    // only a running VM gets the power button: a paused guest would hold on to it and shut down
    // later, as soon as it's resumed
    async shutDown(name) {
      if (!ready(name, 'running')) return
      try {
        // inside the try: shutdown() throws before returning a promise when QMP isn't connected
        await host.runner.shutdown(name)
      } catch (e) {
        failed(`Couldn't shut down ${name}`, e)
      }
    },
    // only a VM that is still paused gets 'cont'
    async resume(name) {
      if (!ready(name, 'paused')) return
      try {
        await host.runner.resume(name)
      } catch (e) {
        failed(`Couldn't resume ${name}`, e)
      }
    },
    // Save state runs in the window like the toolbar's, so the guest setup dialog, Save anyway and
    // the saving state behave the same. The window stays hidden unless the save needs an answer
    saveState(name) {
      if (!ready(name, 'running') || host.isHibernating(name)) return
      if (host.saveInWindow(name)) return
      // closed rather than hidden: nothing is listening, so open it and let the toolbar do it
      host.show()
      host.balloon({ title: `${name} wasn't saved`, content: 'The window had to be opened first. Use Save state in the toolbar.' })
    }
  }
}
