import { describe, expect, it } from 'vitest'
import type { CloseBehavior, VmWork } from '@shared/ipc'
import { QuitFlow, trayActions, trayMenu, type Question, type QuitHost } from '../src/main/quitFlow'

const KEEP = 'Keep them running in the tray'
const SHUT = 'Shut down VMs and quit'
const WAIT = "Quit when it's done"
const NOW = 'Quit anyway'
const MORE = 'Wait another minute'
const FORCE = 'Force off and quit'
const STAY = "Don't quit"

class FakeRunner {
  running = new Set<string>()
  statuses: Record<string, string> = {}
  /** guests that ignore the power button, so waitForExit times out */
  stuck = new Set<string>()
  /** guests whose QMP connection is gone, so the power button can't be pressed */
  unreachable = new Set<string>()
  calls: string[] = []
  /** VMs the flow has said must not be started again */
  held = new Set<string>()

  runningNames(): string[] {
    return [...this.running]
  }
  isRunning(name: string): boolean {
    return this.running.has(name)
  }
  state(name: string): { status: string } {
    return { status: this.statuses[name] ?? 'running' }
  }
  async resume(name: string): Promise<void> {
    this.calls.push(`resume:${name}`)
    this.statuses[name] = 'running'
  }
  async shutdown(name: string): Promise<void> {
    if (this.unreachable.has(name)) throw new Error('QMP is not connected')
    this.calls.push(`shutdown:${name}`)
    if (!this.stuck.has(name)) this.running.delete(name)
  }
  async waitForExit(name: string): Promise<boolean> {
    this.calls.push(`wait:${name}`)
    return !this.running.has(name)
  }
  holdStarts(name: string, hold: boolean): void {
    if (hold) this.held.add(name)
    else this.held.delete(name)
  }
}

/** what the answer callback says: the button to click, and the checkbox if there is one */
type Click = string | { button: string; checked: boolean }

function setup(o: { running?: string[]; statuses?: Record<string, string>; work?: Record<string, VmWork>; closeBehavior?: CloseBehavior; answer?: (q: Question) => Click } = {}) {
  const runner = new FakeRunner()
  for (const n of o.running ?? []) runner.running.add(n)
  Object.assign(runner.statuses, o.statuses ?? {})
  let work: Record<string, VmWork> = { ...(o.work ?? {}) }
  const workCbs = new Set<() => void>()
  const asked: Question[] = []
  const log: string[] = []
  let remembered: CloseBehavior | null = null
  let now = 0
  const host: QuitHost = {
    runner,
    vmWork: () => work,
    onWork: (cb) => {
      workCbs.add(cb)
      return () => workCbs.delete(cb)
    },
    ask: async (q) => {
      asked.push(q)
      const click = o.answer?.(q) ?? q.buttons[q.cancelId]
      const button = typeof click === 'string' ? click : click.button
      const response = q.buttons.indexOf(button)
      if (response < 0) throw new Error(`no ${button} button in ${q.buttons.join(' / ')}`)
      return { response, checkboxChecked: typeof click === 'string' ? false : click.checked }
    },
    show: () => log.push('show'),
    hide: () => log.push('hide'),
    toTray: (announce) => log.push(`toTray:${announce !== false}`),
    balloon: (b) => log.push(`balloon:${b.title}`),
    updateTray: () => log.push('updateTray'),
    quit: () => log.push('quit'),
    closeBehavior: () => o.closeBehavior ?? 'ask',
    rememberClose: (b) => {
      remembered = b
    },
    guestBack: async (name) => void log.push(`guestBack:${name}`),
    now: () => now
  }
  const flow = new QuitFlow(host)
  return {
    flow,
    runner,
    asked,
    log,
    get remembered(): CloseBehavior | null {
      return remembered
    },
    titles: (): string[] => asked.map((q) => q.title),
    /** replaces the work and tells the flow about it, like the IPC layer does */
    setWork(next: Record<string, VmWork>): void {
      work = next
      for (const cb of [...workCbs]) cb()
    },
    advance(ms: number): void {
      now += ms
    }
  }
}

/** lets the pending promises inside the flow run */
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

describe('QuitFlow.onClose', () => {
  it('lets the window close when nothing is running and nothing is working', () => {
    const t = setup()
    expect(t.flow.onClose()).toBe(false)
    expect(t.asked).toEqual([])
  })

  it('hides to the tray without asking when that is the close behavior', () => {
    const t = setup({ running: ['win11'], closeBehavior: 'tray' })
    expect(t.flow.onClose()).toBe(true)
    expect(t.log).toEqual(['toTray:true'])
    expect(t.asked).toEqual([])
  })

  it('asks about running VMs and does nothing on Cancel', async () => {
    const t = setup({ running: ['win11', 'kali'], answer: () => 'Cancel' })
    expect(t.flow.onClose()).toBe(true)
    await settle()
    expect(t.asked).toHaveLength(1)
    expect(t.asked[0].message).toBe('win11, kali are still running.')
    expect(t.asked[0].buttons).toEqual([KEEP, SHUT, 'Cancel'])
    expect(t.log).not.toContain('quit')
    expect(t.runner.calls).toEqual([])
  })

  it("remembers the close behavior when Don't ask again is ticked", async () => {
    const t = setup({ running: ['win11'], answer: () => ({ button: KEEP, checked: true }) })
    t.flow.onClose()
    await settle()
    expect(t.remembered).toBe('tray')
    expect(t.log).toContain('toTray:true')
  })

  it('resumes a paused guest before pressing the power button, then quits', async () => {
    const t = setup({ running: ['win11', 'kali'], statuses: { kali: 'paused' }, answer: () => SHUT })
    t.flow.onClose()
    await settle()
    expect(t.runner.calls).toEqual(['shutdown:win11', 'resume:kali', 'shutdown:kali', 'wait:win11', 'wait:kali'])
    expect(t.log).toContain('quit')
  })

  it('shuts down without asking when the close behavior is quit', async () => {
    const t = setup({ running: ['win11'], closeBehavior: 'quit' })
    t.flow.onClose()
    await settle()
    expect(t.asked).toEqual([])
    expect(t.runner.calls).toEqual(['shutdown:win11', 'wait:win11'])
    expect(t.log).toContain('quit')
  })

  it('keeps the window and asks only once while a question is open', async () => {
    let asks = 0
    const t = setup({
      running: ['win11'],
      answer: () => {
        asks++
        return 'Cancel'
      }
    })
    expect(t.flow.onClose()).toBe(true)
    expect(t.flow.onClose()).toBe(true)
    expect(t.flow.onClose()).toBe(true)
    await settle()
    expect(asks).toBe(1)
    expect(t.log).not.toContain('hide')
  })
})

describe('QuitFlow.requestQuit', () => {
  it('quits right away with nothing running', async () => {
    const t = setup()
    await t.flow.requestQuit()
    expect(t.asked).toEqual([])
    expect(t.log).toContain('quit')
  })

  it('asks without the tray option', async () => {
    const t = setup({ running: ['win11'], answer: () => 'Cancel' })
    await t.flow.requestQuit()
    expect(t.asked[0].buttons).toEqual([SHUT, 'Cancel'])
  })

  it('shows the window instead of a second question', async () => {
    const t = setup({ running: ['win11'], answer: () => 'Cancel' })
    const closing = t.flow.onClose()
    await t.flow.requestQuit()
    expect(closing).toBe(true)
    expect(t.asked).toHaveLength(1)
    expect(t.log.filter((l) => l === 'show').length).toBeGreaterThan(1)
    await settle()
  })
})

describe('QuitFlow work in progress', () => {
  it('names the work and what quitting loses', async () => {
    const t = setup({ work: { win11: 'saving', kali: 'compacting' }, answer: () => 'Cancel' })
    await t.flow.requestQuit()
    expect(t.asked[0].title).toBe('Still working')
    expect(t.asked[0].message).toBe('win11 is saving a profile.\nkali is having its disk compacted.')
    expect(t.asked[0].detail).toContain('no profile is made')
    expect(t.log).not.toContain('quit')
  })

  it('quits anyway when asked to, without waiting', async () => {
    const t = setup({ work: { win11: 'cloning' }, answer: () => NOW })
    await t.flow.requestQuit()
    expect(t.log).toContain('quit')
  })

  it('waits for the work, then quits', async () => {
    const t = setup({ work: { win11: 'compacting' }, answer: () => WAIT })
    const quitting = t.flow.requestQuit()
    await settle()
    expect(t.flow.waitingForWork).toBe(true)
    expect(t.log).toContain('balloon:Quitting when the work is done')
    expect(t.log).not.toContain('quit')
    t.setWork({})
    await quitting
    expect(t.flow.waitingForWork).toBe(false)
    expect(t.log).toContain('quit')
  })

  it('does not wait when the work finished while the question was open', async () => {
    // the work ends with the question still up, so there is nothing left to wait for
    const t: ReturnType<typeof setup> = setup({
      work: { win11: 'compacting' },
      answer: () => {
        t.setWork({})
        return WAIT
      }
    })
    await t.flow.requestQuit()
    expect(t.flow.waitingForWork).toBe(false)
    expect(t.log).not.toContain('balloon:Quitting when the work is done')
    expect(t.log).toContain('quit')
  })

  it("stays when Don't quit is picked in the tray while waiting", async () => {
    const t = setup({ work: { win11: 'compacting' }, answer: () => WAIT })
    const quitting = t.flow.requestQuit()
    await settle()
    t.flow.endWait(false)
    await quitting
    expect(t.flow.waitingForWork).toBe(false)
    expect(t.log).not.toContain('quit')
  })

  it('quits now when the tray says so, with the work still running', async () => {
    const t = setup({ running: [], work: { win11: 'compacting' }, answer: () => WAIT })
    const quitting = t.flow.requestQuit()
    await settle()
    t.flow.endWait(true)
    await quitting
    expect(t.log).toContain('quit')
  })

  it('presses the power button only once a VM has finished its work', async () => {
    // a profile save started while the question was up: a hibernating guest must not get the
    // power button in the middle of it
    const t: ReturnType<typeof setup> = setup({
      running: ['win11'],
      answer: () => {
        t.setWork({ win11: 'saving' })
        return SHUT
      }
    })
    t.flow.onClose()
    await settle()
    expect(t.runner.calls).toEqual([])
    t.setWork({})
    await settle()
    // a save boots the VM again at the end, so it waits for the agent before the power button
    expect(t.log).toContain('guestBack:win11')
    expect(t.runner.calls).toEqual(['shutdown:win11', 'wait:win11'])
    expect(t.log).toContain('quit')
  })
})

describe('QuitFlow after Quit anyway', () => {
  it('presses the power button right away on a VM whose work was abandoned', async () => {
    const t = setup({ running: ['win11'], work: { win11: 'saving' }, answer: (q) => (q.title === 'Still working' ? NOW : SHUT) })
    await t.flow.requestQuit()
    // the save is still going, and nothing waits for it
    expect(t.titles()).toEqual(['Still working', 'VMs are still running'])
    expect(t.log).not.toContain('guestBack:win11')
    expect(t.runner.calls).toEqual(['shutdown:win11', 'wait:win11'])
    expect(t.log).toContain('quit')
  })

  it('does the same when closing the window with the quit close behavior', async () => {
    const t = setup({ running: ['win11'], work: { win11: 'compacting' }, closeBehavior: 'quit', answer: () => NOW })
    t.flow.onClose()
    await settle()
    expect(t.runner.calls).toEqual(['shutdown:win11', 'wait:win11'])
    expect(t.log).toContain('quit')
  })

  it('still waits for work on another VM that started after the question', async () => {
    const t: ReturnType<typeof setup> = setup({
      running: ['win11', 'kali'],
      work: { win11: 'saving' },
      answer: (q) => {
        if (q.title === 'Still working') return NOW
        t.setWork({ win11: 'saving', kali: 'removing' })
        return SHUT
      }
    })
    const quitting = t.flow.requestQuit()
    await settle()
    expect(t.runner.calls).toEqual(['shutdown:win11'])
    t.setWork({ win11: 'saving' })
    await quitting
    expect(t.runner.calls).toContain('shutdown:kali')
    expect(t.log).toContain('quit')
  })

  it('keeps an abandoned save from starting the VM again during the quit', async () => {
    const t = setup({ running: ['win11'], work: { win11: 'saving' }, answer: (q) => (q.title === 'Still working' ? NOW : SHUT) })
    await t.flow.requestQuit()
    expect([...t.runner.held]).toEqual(['win11'])
  })

  it('lets go of the hold when the quit is cancelled', async () => {
    const t = setup({ running: ['win11'], work: { win11: 'saving' }, answer: (q) => (q.title === 'Still working' ? NOW : 'Cancel') })
    await t.flow.requestQuit()
    expect(t.log).not.toContain('quit')
    expect([...t.runner.held]).toEqual([])
  })

  it('lets go of the hold when the VMs are kept running in the tray', async () => {
    const t = setup({ running: ['win11'], work: { win11: 'saving' }, answer: (q) => (q.title === 'Still working' ? NOW : KEEP) })
    t.flow.onClose()
    await settle()
    expect(t.log).toContain('toTray:true')
    expect([...t.runner.held]).toEqual([])
  })

  it("lets go of the hold on Don't quit in the Force off question", async () => {
    const t = setup({ running: ['win11'], work: { win11: 'saving' }, answer: (q) => (q.title === 'Still working' ? NOW : q.title === 'Still running' ? STAY : SHUT) })
    t.runner.stuck.add('win11')
    await t.flow.requestQuit()
    expect(t.titles()).toContain('Still running')
    expect([...t.runner.held]).toEqual([])
  })

  it('only counts the work the question named as abandoned', async () => {
    const t: ReturnType<typeof setup> = setup({
      running: ['win11', 'kali'],
      work: { win11: 'saving' },
      answer: (q) => {
        if (q.title !== 'Still working') return SHUT
        // kali starts deleting a profile while the question is open
        t.setWork({ win11: 'saving', kali: 'removing' })
        return NOW
      }
    })
    const quitting = t.flow.requestQuit()
    await settle()
    expect([...t.runner.held]).toEqual(['win11'])
    expect(t.runner.calls).toEqual(['shutdown:win11'])
    t.setWork({ win11: 'saving' })
    await quitting
    expect(t.runner.calls).toContain('shutdown:kali')
  })

  it('treats Quit now in the tray like Quit anyway', async () => {
    const t = setup({ running: ['win11'], work: { win11: 'compacting' }, answer: (q) => (q.title === 'Still working' ? WAIT : SHUT) })
    const quitting = t.flow.requestQuit()
    await settle()
    t.flow.endWait(true)
    await quitting
    expect(t.runner.calls).toEqual(['shutdown:win11', 'wait:win11'])
    expect(t.log).toContain('quit')
  })
})

describe('QuitFlow guests that do not shut down', () => {
  it('waits another minute and quits when the guest goes away', async () => {
    const t = setup({
      running: ['win11'],
      closeBehavior: 'quit',
      answer: (q) => {
        expect(q.title).toBe('Still running')
        expect(q.message).toBe('win11 has not shut down within a minute.')
        t.runner.running.delete('win11')
        return MORE
      }
    })
    t.runner.stuck.add('win11')
    t.flow.onClose()
    await settle()
    expect(t.asked).toHaveLength(1)
    expect(t.runner.calls).toEqual(['shutdown:win11', 'wait:win11', 'wait:win11'])
    expect(t.log).toContain('quit')
  })

  it('counts the real wait, not the number of questions', async () => {
    const t = setup({
      running: ['win11', 'kali'],
      closeBehavior: 'quit',
      answer: (q) => {
        if (t.asked.length === 1) {
          t.advance(4 * 60_000)
          return MORE
        }
        expect(q.message).toBe('win11, kali have not shut down in 4 minutes.')
        expect(q.detail).toContain('unsaved inside them')
        return FORCE
      }
    })
    t.runner.stuck.add('win11')
    t.runner.stuck.add('kali')
    t.flow.onClose()
    await settle()
    expect(t.asked).toHaveLength(2)
    expect(t.log).toContain('quit')
  })

  it("stops the quit on Don't quit and puts the tray back", async () => {
    const t = setup({ running: ['win11'], closeBehavior: 'quit', answer: () => STAY })
    t.runner.stuck.add('win11')
    t.flow.onClose()
    await settle()
    expect(t.flow.shuttingDown).toBe(false)
    expect(t.log).not.toContain('quit')
    expect(t.log.filter((l) => l === 'updateTray').length).toBeGreaterThan(1)
  })

  it("says the shut down can't be taken back, and which VMs are already off", async () => {
    const t = setup({ running: ['win11', 'kali', 'debian'], closeBehavior: 'quit', answer: () => STAY })
    t.runner.stuck.add('win11')
    t.flow.onClose()
    await settle()
    const q = t.asked[0]
    expect(q.buttons).toEqual([MORE, FORCE, STAY])
    expect(q.buttons[q.cancelId]).toBe(STAY)
    expect(q.detail).toMatch(/^kali, debian are already off\./)
    expect(q.detail).toContain('the guest was already asked to shut down')
  })

  it("doesn't say a guest it couldn't reach was asked to shut down", async () => {
    const t = setup({ running: ['win11', 'kali'], closeBehavior: 'quit', answer: () => STAY })
    t.runner.stuck.add('win11')
    t.runner.stuck.add('kali')
    t.runner.unreachable.add('kali')
    t.flow.onClose()
    await settle()
    const detail = t.asked[0].detail ?? ''
    expect(detail).toContain('but win11 was already asked to shut down')
    expect(detail).toContain("The app couldn't reach kali to ask it to shut down, so it won't turn off by itself.")
  })

  it('leaves out the asked sentence when no guest could be reached', async () => {
    const t = setup({ running: ['win11'], closeBehavior: 'quit', answer: () => STAY })
    t.runner.stuck.add('win11')
    t.runner.unreachable.add('win11')
    t.flow.onClose()
    await settle()
    expect(t.asked[0].detail).not.toContain('already asked')
    expect(t.asked[0].detail).toContain("couldn't reach win11")
    // another minute can't help, so it isn't offered
    expect(t.asked[0].buttons).toEqual([FORCE, STAY])
    expect(t.asked[0].buttons[t.asked[0].cancelId]).toBe(STAY)
  })

  it('names nothing as off when every guest is still up', async () => {
    const t = setup({ running: ['win11', 'kali'], closeBehavior: 'quit', answer: () => STAY })
    t.runner.stuck.add('win11')
    t.runner.stuck.add('kali')
    t.flow.onClose()
    await settle()
    expect(t.asked[0].detail).not.toContain('already off')
    expect(t.asked[0].detail).toContain('the guests were already asked')
  })
})

describe('trayMenu', () => {
  const base = {
    names: [] as string[],
    status: () => 'running',
    work: {} as Record<string, VmWork>,
    shuttingDown: false,
    waitingForWork: false,
    open: () => undefined,
    shutDown: () => undefined,
    resume: () => undefined,
    saving: () => false,
    saveState: () => undefined,
    forceOff: () => undefined,
    endWait: () => undefined,
    quit: () => undefined
  }
  const labels = (items: ReturnType<typeof trayMenu>): string[] => items.filter((i) => i.label).map((i) => i.label as string)

  it('offers Save state for a running VM (#93)', () => {
    const saved: string[] = []
    const items = trayMenu({ ...base, names: ['kali'], saveState: (n) => saved.push(n) })
    const vm = items.find((i) => i.label?.startsWith('kali'))
    expect(vm?.submenu?.map((s) => [s.label, s.enabled])).toEqual([
      ['Save state', true],
      ['Shut down', true],
      ['Force off', undefined]
    ])
    vm?.submenu?.find((s) => s.label === 'Save state')?.click?.()
    expect(saved).toEqual(['kali'])
  })

  it('greys out Save state while the guest hibernates, and says so', () => {
    const items = trayMenu({ ...base, names: ['kali', 'parrot'], saving: (n) => n === 'kali' })
    const kali = items.find((i) => i.label?.startsWith('kali'))
    const parrot = items.find((i) => i.label?.startsWith('parrot'))
    expect(kali?.label).toBe('kali (saving state)')
    expect(kali?.submenu?.find((s) => s.label === 'Save state')?.enabled).toBe(false)
    expect(parrot?.label).toBe('parrot (running)')
    expect(parrot?.submenu?.find((s) => s.label === 'Save state')?.enabled).toBe(true)
  })

  it('says when no VM is running and offers Quit', () => {
    const items = trayMenu(base)
    expect(labels(items)).toEqual(['Open Virtual Machine Manager', 'No VMs running', 'Quit'])
  })

  it('disables Shut down for a VM with work running', () => {
    const items = trayMenu({ ...base, names: ['win11'], work: { win11: 'saving' } })
    const vm = items.find((i) => i.label?.startsWith('win11'))
    expect(vm?.label).toBe('win11 (saving profile)')
    expect(vm?.submenu?.map((s) => [s.label, s.enabled])).toEqual([
      ['Save state', false],
      ['Shut down', false],
      ['Force off', undefined]
    ])
  })

  it('offers Resume for a paused VM, disables Shut down and keeps Force off', () => {
    const resumed: string[] = []
    const items = trayMenu({ ...base, names: ['kali'], status: () => 'paused', resume: (n) => resumed.push(n) })
    const vm = items.find((i) => i.label?.startsWith('kali'))
    expect(vm?.label).toBe('kali (paused)')
    expect(vm?.submenu?.map((s) => [s.label, s.enabled])).toEqual([
      ['Resume', true],
      ['Save state', false],
      ['Shut down', false],
      ['Force off', undefined]
    ])
    vm?.submenu?.[0].click?.()
    expect(resumed).toEqual(['kali'])
  })

  it('has no Resume for a running VM', () => {
    const items = trayMenu({ ...base, names: ['kali'] })
    const vm = items.find((i) => i.label?.startsWith('kali'))
    expect(vm?.submenu?.map((s) => s.label)).toEqual(['Save state', 'Shut down', 'Force off'])
  })

  it('disables Resume while the paused VM has work running', () => {
    const items = trayMenu({ ...base, names: ['kali'], status: () => 'paused', work: { kali: 'compacting' } })
    const vm = items.find((i) => i.label?.startsWith('kali'))
    expect(vm?.submenu?.[0]).toMatchObject({ label: 'Resume', enabled: false })
  })

  it('replaces Quit with the two ways out of the work wait', () => {
    const items = trayMenu({ ...base, waitingForWork: true })
    expect(labels(items)).toEqual(['Quits when the work is done', 'Quit now', "Don't quit", 'Open Virtual Machine Manager', 'No VMs running'])
  })

  it('says it is shutting down and still offers Quit', () => {
    const items = trayMenu({ ...base, names: ['win11'], shuttingDown: true })
    expect(labels(items)).toEqual(['Shutting down, quits when the VMs are off', 'Open Virtual Machine Manager', 'win11 (running)', 'Quit'])
  })
})

describe('trayActions', () => {
  function tray(o: { status: string; work?: Record<string, VmWork>; hibernating?: boolean; window?: boolean }) {
    const runner = new FakeRunner()
    runner.running.add('win11')
    runner.statuses['win11'] = o.status
    const log: string[] = []
    const actions = trayActions({
      runner,
      vmWork: () => o.work ?? {},
      isHibernating: () => o.hibernating ?? false,
      show: () => log.push('show'),
      balloon: (b) => log.push(`balloon:${b.title}: ${b.content}`),
      saveInWindow: (n) => {
        if (o.window === false) return false
        log.push(`save:${n}`)
        return true
      }
    })
    return { runner, log, actions }
  }

  it('shuts down a running VM and resumes a paused one', async () => {
    const a = tray({ status: 'running' })
    await a.actions.shutDown('win11')
    expect(a.runner.calls).toEqual(['shutdown:win11'])
    const b = tray({ status: 'paused' })
    await b.actions.resume('win11')
    expect(b.runner.calls).toEqual(['resume:win11'])
    expect([...a.log, ...b.log]).toEqual([])
  })

  it('does nothing for a VM that has started work since the menu was built', async () => {
    for (const status of ['running', 'paused']) {
      const t = tray({ status, work: { win11: 'saving' } })
      await t.actions.shutDown('win11')
      await t.actions.resume('win11')
      t.actions.saveState('win11')
      expect(t.runner.calls).toEqual([])
      expect(t.log).toEqual([])
    }
  })

  it('does not resume a VM that is no longer paused', async () => {
    const t = tray({ status: 'running' })
    await t.actions.resume('win11')
    expect(t.runner.calls).toEqual([])
  })

  it('does not shut down or save a paused VM', async () => {
    const t = tray({ status: 'paused' })
    await t.actions.shutDown('win11')
    t.actions.saveState('win11')
    expect(t.runner.calls).toEqual([])
    expect(t.log).toEqual([])
  })

  it('leaves Save state to the window', () => {
    const t = tray({ status: 'running' })
    t.actions.saveState('win11')
    expect(t.log).toEqual(['save:win11'])
  })

  it('does not save a VM that is already hibernating', () => {
    for (const window of [true, false]) {
      const t = tray({ status: 'running', hibernating: true, window })
      t.actions.saveState('win11')
      expect(t.log).toEqual([])
    }
  })

  it('opens the window and says so when there is none to save in', () => {
    const t = tray({ status: 'running', window: false })
    t.actions.saveState('win11')
    expect(t.log).toEqual(['show', "balloon:win11 wasn't saved: The window had to be opened first. Use Save state in the toolbar."])
  })

  it('says why a Shut down failed, also when it throws right away', async () => {
    const t = tray({ status: 'running' })
    t.runner.unreachable.add('win11')
    await t.actions.shutDown('win11')
    t.runner.shutdown = () => {
      throw new Error('no connection')
    }
    await t.actions.shutDown('win11')
    expect(t.log).toEqual(["balloon:Couldn't shut down win11: QMP is not connected", "balloon:Couldn't shut down win11: no connection"])
  })

  it('says why a Resume failed', async () => {
    const t = tray({ status: 'paused' })
    t.runner.resume = async () => {
      throw new Error('QMP is not connected')
    }
    await t.actions.resume('win11')
    expect(t.log).toEqual(["balloon:Couldn't resume win11: QMP is not connected"])
  })
})
