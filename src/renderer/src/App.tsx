import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { VmConfig } from '@shared/config'
import { splitNoRoom, type HostInfo, type PowerAction, type SaveStateResult, type VmRuntimeState, type VmStatus, type VmUsage, type VmWork } from '@shared/ipc'
import Sidebar from './components/Sidebar'
import Toolbar from './components/Toolbar'
import VmDetail from './components/VmDetail'
import StatusBar from './components/StatusBar'
import Toasts, { useToasts } from './components/Toasts'
import GuestSetup from './components/GuestSetup'
import Modal from './components/Modal'
import CloneDialog from './components/CloneDialog'
import Wizard from './components/Wizard'
import Settings from './components/Settings'
import { SAVE_ANYWAY_NOTE, errText, hibernateEndToast, staleSaveAnyway, fileName, filterVms, isTyping, withSnapshot, workLabel } from './util'

const HISTORY = 60 // usage samples kept per VM, 2 s apart = two minutes

export default function App() {
  const [host, setHost] = useState<HostInfo | null>(null)
  const [vms, setVms] = useState<VmConfig[]>([])
  const [states, setStates] = useState<Record<string, VmStatus>>({})
  // VMs that can't be powered on because their disk isn't back in place, with the reason
  const [diskHolds, setDiskHolds] = useState<Record<string, string>>({})
  const [usage, setUsage] = useState<Record<string, VmUsage[]>>({})
  const [selected, setSelected] = useState<string | null>(null)
  // the new VM wizard. key makes a second dropped ISO start it over instead of keeping the old choices
  const [wizard, setWizard] = useState<{ iso?: string; key: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [unsaved, setUnsaved] = useState(false)
  // VMs that are hibernating: still running for a few seconds, but saving again would fail
  const [hibernating, setHibernating] = useState<Set<string>>(new Set())
  // profile saves, launches and deletes and disk work, also the ones started from another VM's tabs
  const [vmWork, setVmWork] = useState<Record<string, VmWork>>({})
  // for a profile launch or delete, which profile, so the Profiles tab can mark its row
  const [workTags, setWorkTags] = useState<Record<string, string>>({})
  const [setupFor, setSetupFor] = useState<{ vm: VmConfig; reason: string } | null>(null)
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0) // dragenter/dragleave fire for every child, count them
  const [droppedIso, setDroppedIso] = useState<string | null>(null)
  const [cloning, setCloning] = useState(false) // the clone dialog is open
  const [cloneHibernated, setCloneHibernated] = useState<string | null>(null) // the clone dialog's source, if it's hibernated
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [query, setQuery] = useState('') // the library filter
  const filterRef = useRef<HTMLInputElement>(null)
  const toasts = useToasts()

  const refresh = useCallback(async () => {
    const list = await window.vmm.list()
    setVms(list)
    setSelected((cur) => (cur && list.some((v) => v.name === cur) ? cur : list[0]?.name ?? null))
  }, [])

  useEffect(() => {
    window.vmm.host().then(setHost)
    refresh()
    // the last status seen per VM, to tell a real change from the same status sent again
    const seen = new Map<string, VmStatus>()
    window.vmm.states().then((all) => {
      for (const s of all) if (!seen.has(s.name)) seen.set(s.name, s.status)
      setStates(Object.fromEntries(all.map((s) => [s.name, s.status])))
    })
    const offState = window.vmm.onState((s: VmRuntimeState) => {
      const before = seen.get(s.name) ?? 'off'
      seen.set(s.name, s.status)
      // Save anyway was offered for the VM as it was. Turned off, paused or booted again since,
      // it would skip the space check for a save nobody looked at the numbers for
      if (before !== s.status) toasts.dropActionsFor(s.name)
      setStates((cur) => ({ ...cur, [s.name]: s.status }))
      if (s.status === 'off') setUsage(({ [s.name]: _gone, ...rest }) => rest)
      if (s.status === 'off') setHibernating((cur) => (cur.has(s.name) ? new Set([...cur].filter((n) => n !== s.name)) : cur))
    })
    // VMs a vm:work event has reported since. Those events are newer than the vmWork() answer
    const reported = new Set<string>()
    window.vmm.vmWork().then((w) => {
      setVmWork((cur) => withSnapshot(cur, w.work, reported))
      setWorkTags((cur) => withSnapshot(cur, w.tags, reported))
    })
    const offWork = window.vmm.onVmWork(({ name, work, tag }) => {
      reported.add(name)
      setVmWork(({ [name]: _done, ...rest }) => (work ? { ...rest, [name]: work } : rest))
      setWorkTags(({ [name]: _done, ...rest }) => (work && tag ? { ...rest, [name]: tag } : rest))
    })
    // an event is newer than the first answer, so once one came the answer is dropped
    let holdsEvent = false
    window.vmm.diskHolds().then(
      (h) => {
        if (!holdsEvent) setDiskHolds(h)
      },
      () => undefined
    )
    const offHolds = window.vmm.onDiskHolds((h) => {
      holdsEvent = true
      setDiskHolds(h)
    })
    const offCrash = window.vmm.onCrash((c) => toasts.push('error', `${c.name} failed to start`, c.message))
    // an ISO was added to or removed from the ISOs folder
    const offUsage = window.vmm.onUsage((u) =>
      setUsage((cur) => {
        // VMs missing from a sample have stopped, their history goes with them
        const next: Record<string, VmUsage[]> = {}
        for (const [name, sample] of Object.entries(u)) next[name] = [...(cur[name] ?? []), sample].slice(-HISTORY)
        return next
      })
    )
    const offHost = window.vmm.onHostChanged(() => window.vmm.host().then(setHost))
    // how a Save state that hibernates the guest ended. Turned off from outside first means the
    // guest throws the half-written save away, so that must not pass for a save
    const offHibernate = window.vmm.onHibernateEnd(({ name, how }) => {
      // timeout: still running, hibernating failed inside the guest. Save state works again
      if (how === 'timeout') setHibernating((cur) => (cur.has(name) ? new Set([...cur].filter((n) => n !== name)) : cur))
      const t = hibernateEndToast(name, how)
      toasts.push(t.kind, t.title, t.body)
    })
    // each auto-start VM that fails shows up as soon as it's tried, not after the others started
    const offAutostart = window.vmm.onAutostartIssue((i) => {
      if (i.error) toasts.push('error', `${i.name} didn't start with the app`, i.error)
      else if (i.warning) toasts.push('error', `${i.name} resumed, but`, i.warning)
    })
    // only now, with the listeners above in place, so a VM that fails at once still shows up
    window.vmm.autostart().catch((e) => toasts.push('error', 'Auto-start failed', errText(e)))
    // a linked clone startup had to put right: the copy the user asked for isn't there
    window.vmm
      .startupNotes()
      .then((notes) => {
        // they show while the window is still opening, so they wait to be read
        for (const n of notes) {
          const file = n.path
          const action = file
            ? { label: 'Show in folder', run: () => window.vmm.showInFolder(file).catch((e) => toasts.push('error', 'Could not open the folder', errText(e))) }
            : undefined
          toasts.push(n.kind, n.title, n.body, { sticky: true, action })
        }
      })
      .catch(() => undefined) // only notes, the app works without them
    return () => {
      offState()
      offWork()
      offCrash()
      offHolds()
      offHost()
      offAutostart()
      offHibernate()
      offUsage()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const current = useMemo(() => vms.find((v) => v.name === selected) ?? null, [vms, selected])
  const status: VmStatus = current ? states[current.name] ?? 'off' : 'off'
  const work = current && vmWork[current.name] ? workLabel[vmWork[current.name]] : null
  // a VM whose QEMU is up holds its forwarded ports, the port forward editor names it
  const others = useMemo(() => vms.filter((v) => v !== current).map((v) => ({ ...v, status: states[v.name] ?? 'off' })), [vms, current, states])
  const latestUsage = useMemo(() => Object.fromEntries(Object.entries(usage).map(([n, h]) => [n, h[h.length - 1]])), [usage])

  const guard = async (fn: () => Promise<unknown>, failTitle: string) => {
    setBusy(true)
    try {
      await fn()
    } catch (e) {
      toasts.push('error', failTitle, errText(e))
    } finally {
      setBusy(false)
    }
  }

  const openWizard = (iso?: string) => setWizard({ iso, key: Date.now() })
  const onNew = () => openWizard()

  const onCreate = async (cfg: VmConfig) => {
    try {
      const saved = await window.vmm.save(cfg)
      setWizard(null)
      await refresh()
      setSelected(saved.name)
      toasts.push('ok', `Created ${saved.name}`, cfg.iso ? 'Power it on to start the installer.' : undefined)
    } catch (e) {
      // the wizard stays open so nothing that was picked is lost
      toasts.push('error', 'Could not create the VM', errText(e))
    }
  }

  // ---- drop an .iso on the window ----
  const hasFiles = (e: React.DragEvent) => e.dataTransfer.types.includes('Files')
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault() // otherwise Electron navigates to the file
    dragDepth.current = 0
    setDragging(false)
    const files = [...e.dataTransfer.files]
    const iso = files.find((f) => f.name.toLowerCase().endsWith('.iso'))
    if (!iso) {
      if (files.length) toasts.push('info', 'Only .iso files can be dropped here')
      return
    }
    setDroppedIso(window.vmm.pathForFile(iso))
  }
  const importIso = (path: string, mode: 'copy' | 'reference') => {
    setDroppedIso(null)
    guard(async () => {
      // only once a copy is really under way: a refused copy (no room) or an ISO that's
      // already in the folder comes back at once, and shouldn't look like it started copying
      const slow = mode === 'copy' ? setTimeout(() => toasts.push('info', `Copying ${fileName(path)}`, 'Big ISOs take a minute.'), 400) : undefined
      const final = await window.vmm.importIso(path, mode).finally(() => clearTimeout(slow))
      setHost(await window.vmm.host())
      // the wizard starts with this ISO picked and the type guessed from its file name
      openWizard(final)
    }, 'Could not add the ISO')
  }

  const onSave = (cfg: VmConfig, previousName?: string) =>
    guard(async () => {
      const saved = await window.vmm.save(cfg, previousName)
      await refresh()
      setSelected(saved.name)
      toasts.push('ok', `Saved ${saved.name}`)
    }, 'Could not save')

  const onDelete = (name: string) => {
    if (!confirm(`Remove "${name}" from the library?\n\nThe disk file is kept, you can delete it from the data folder yourself.`)) return
    guard(async () => {
      await window.vmm.remove(name)
      await refresh()
    }, 'Could not remove VM')
  }

  const onClone = async () => {
    if (!current) return
    if (unsaved) {
      toasts.push('info', 'Unsaved hardware changes', 'Save or revert them on the Hardware tab first. The clone is made from the saved settings.')
      return
    }
    // read before the dialog opens, a note that pops in afterwards moves the Clone button.
    // Only for that note, so a failed read just leaves it out. Kept with the VM's name in
    // case the selection changes while it's read
    const source = current.name
    const info = await window.vmm.hibernated(source).catch(() => null)
    setCloneHibernated(info ? source : null)
    setCloning(true)
  }

  const cloneTo = async (name: string, linked: boolean) => {
    if (!current) return
    setBusy(true) // keeps Power on and the rest of the toolbar off until the copy is done
    try {
      const copy = await window.vmm.clone(current.name, name, linked)
      setCloning(false)
      await refresh()
      setSelected(copy.name)
      toasts.push('ok', `Cloned to ${copy.name}`)
    } finally {
      setBusy(false) // a failure is shown by the dialog, which stays open
    }
  }

  const onStart = () => {
    if (!current) return
    if (unsaved) {
      toasts.push('info', 'Unsaved hardware changes', 'Save or revert them on the Hardware tab first, otherwise the VM would boot with the old settings.')
      return
    }
    const name = current.name
    guard(async () => {
      // a save state is only worth keeping to come back to, so Power on resumes it
      const resume = await window.vmm.hasSaveState(name).catch(() => false)
      const r = await window.vmm.start(name, { resume })
      if (r.warning) toasts.push('error', `${name} resumed, but`, r.warning)
      else if (r.resumed) toasts.push('ok', `Resumed ${name}`, 'The save state was used up. Save again to keep a new one.')
    }, `Could not start ${name}`)
  }

  // ---- keyboard shortcuts ----
  // the listener is added once and reads the latest values from here
  // a profile operation or disk work refuses Power on, Resume and Delete just like busy
  const held = busy || work !== null
  const keys = useRef({ current, status, busy: held, vms, query, onStart, onDelete, onNew })
  keys.current = { current, status, busy: held, vms, query, onStart, onDelete, onNew }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // dialogs have their own keys (Esc, Enter in forms), and nothing behind them should react
      if (e.defaultPrevented || document.querySelector('[role="dialog"]')) return
      const k = keys.current
      const ctrl = e.ctrlKey && !e.altKey && !e.metaKey
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
      if (ctrl && !e.shiftKey && key === 'n') {
        e.preventDefault()
        k.onNew()
      } else if (ctrl && key === 'Enter') {
        e.preventDefault()
        if (!k.current || k.busy) return
        if (k.status === 'off') k.onStart()
        else if (k.status === 'paused') window.vmm.power(k.current.name, 'resume').catch((err) => toasts.push('error', 'Could not resume', errText(err)))
      } else if (ctrl && !e.shiftKey && key === 'f') {
        e.preventDefault()
        filterRef.current?.focus()
        filterRef.current?.select()
      } else if ((key === 'ArrowDown' || key === 'ArrowUp') && !e.ctrlKey && !e.altKey) {
        // only from the library. Elsewhere the arrows scroll the tab or belong to sliders and lists
        const t = e.target as HTMLElement | null
        if (!t?.closest('.sidebar') || (isTyping(t) && t !== filterRef.current)) return
        const list = filterVms(k.vms, k.query)
        if (!list.length) return
        e.preventDefault()
        const i = list.findIndex((v) => v.name === k.current?.name)
        const next = i < 0 ? 0 : key === 'ArrowDown' ? Math.min(list.length - 1, i + 1) : Math.max(0, i - 1)
        // rendered right away, so the row to focus is the new one. Focus stays on it for the next arrow and Delete
        flushSync(() => setSelected(list[next].name))
        document.querySelector<HTMLElement>('.sidebar .row.active')?.focus()
      } else if (key === 'Delete' && !e.ctrlKey && !isTyping(e.target) && k.current && k.status === 'off' && !k.busy) {
        e.preventDefault()
        k.onDelete(k.current.name)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const onSaveState = () => {
    if (!current) return
    saveVm(current)
  }

  // anyway: the free space check refused this save and the user chose to save regardless.
  // fromTray: the window may be hidden, so it's shown when the save needs an answer
  const saveVm = (vm: VmConfig, anyway = false, fromTray = false) => {
    const name = vm.name
    const needsWindow = () => fromTray && window.vmm.showWindow().catch(() => undefined)
    guard(async () => {
      let r: SaveStateResult
      try {
        r = await window.vmm.saveState(name, anyway)
      } catch (e) {
        needsWindow()
        const room = splitNoRoom(errText(e))
        if (room === null) throw e
        // the check is a guess and can be too strict, so the user gets the last word
        toasts.push('error', `Could not save ${name}`, `${room}\n\n${SAVE_ANYWAY_NOTE}`, {
          action: { label: 'Save anyway', closes: true, run: () => saveVm(vm, true), vm: name, stale: staleSaveAnyway(name, room) }
        })
        return
      }
      if (r.method === 'needs-setup') {
        needsWindow()
        setSetupFor({ vm, reason: r.reason })
      } else if (r.method === 'hibernate') {
        setHibernating((cur) => new Set(cur).add(name))
        toasts.push('ok', `Saving ${name}`, 'The guest is saving what is open to its disk and will turn off by itself. Power on brings it back.')
      } else {
        toasts.push('ok', `Saved ${name}`, 'Saved and turned off. Power on resumes from here.')
      }
    }, `Could not save ${name}`)
  }

  // Save state from the tray menu runs the toolbar's flow. The listener is added once and reads
  // the latest list and saveVm from here
  const trayRefs = useRef({ vms, saveVm })
  trayRefs.current = { vms, saveVm }
  useEffect(
    () =>
      window.vmm.onTraySaveState((name) => {
        const vm = trayRefs.current.vms.find((v) => v.name === name)
        if (vm) trayRefs.current.saveVm(vm, false, true)
      }),
    []
  )

  // same choice the main process makes: the VM's own setting, or what the host has for auto
  const vmAccel = current?.accel === 'auto' ? host?.accel : current?.accel
  const saveHint =
    vmAccel === 'tcg'
      ? 'Saves memory and disk, then turns the VM off. Power on resumes it.'
      : 'Asks the guest to hibernate: it saves what is open to its own disk and turns off. Needs qemu-guest-agent in the guest.'
  const onPower = (a: PowerAction) => current && guard(() => window.vmm.power(current.name, a), 'Power action failed')

  return (
    <div
      className="app"
      onDragEnter={(e) => {
        if (!hasFiles(e)) return
        dragDepth.current++
        setDragging(true)
      }}
      onDragOver={(e) => hasFiles(e) && e.preventDefault()}
      onDragLeave={(e) => {
        if (!hasFiles(e)) return
        dragDepth.current = Math.max(0, dragDepth.current - 1)
        if (dragDepth.current === 0) setDragging(false)
      }}
      onDrop={onDrop}
    >
      <header className="titlebar">
        <img className="app-icon" src="./icon.svg" alt="" />
        <span>Virtual Machine Manager</span>
      </header>
      <Toolbar
        vm={current}
        status={status}
        busy={busy}
        diskHold={current ? diskHolds[current.name] ?? null : null}
        onNew={onNew}
        onStart={onStart}
        onPower={onPower}
        onSaveState={onSaveState}
        onClone={onClone}
        onSettings={() => setSettingsOpen(true)}
        saving={Boolean(current && hibernating.has(current.name))}
        saveHint={saveHint}
        work={work}
      />
      <div className="layout">
        <Sidebar
          vms={vms}
          states={states}
          usage={latestUsage}
          work={vmWork}
          selected={selected}
          query={query}
          onQuery={setQuery}
          ref={filterRef}
          onSelect={setSelected}
        />
        {current ? (
          <VmDetail
            key={current.name}
            vm={current}
            status={status}
            work={current ? vmWork[current.name] ?? null : null}
            workTag={current ? workTags[current.name] ?? null : null}
            host={host}
            usage={usage[current.name] ?? []}
            diskHold={diskHolds[current.name] ?? null}
            onSave={onSave}
            onDelete={onDelete}
            onDirtyChange={setUnsaved}
            toast={toasts.push}
            onNeedsSetup={(reason) => setSetupFor({ vm: current, reason })}
            onDiskChanged={refresh}
            others={others}
          />
        ) : (
          <main className="empty">
            <p className="empty-title">No virtual machines</p>
            <p>Create one from an installer ISO. You can also drop an .iso file here.</p>
            <button className="btn primary" onClick={onNew}>
              New virtual machine
            </button>
          </main>
        )}
      </div>
      <StatusBar host={host} running={Object.values(states).filter((s) => s !== 'off').length} />
      <Toasts items={toasts.items} dismiss={toasts.dismiss} />
      {wizard && <Wizard key={wizard.key} host={host} taken={vms.map((v) => v.name)} initialIso={wizard.iso} onCreate={onCreate} onClose={() => setWizard(null)} />}
      {cloning && current && <CloneDialog source={current.name} taken={vms.map((v) => v.name)} hibernated={cloneHibernated === current.name} onClone={cloneTo} onClose={() => setCloning(false)} />}
      {settingsOpen && <Settings inUse={host?.dataRoot} onClose={() => setSettingsOpen(false)} onSaved={() => window.vmm.host().then(setHost)} />}
      {setupFor && <GuestSetup vm={setupFor.vm} reason={setupFor.reason} onClose={() => setSetupFor(null)} />}
      {dragging && (
        <div className="drop-overlay" aria-hidden>
          <span>Drop an .iso to make a VM from it</span>
        </div>
      )}
      {droppedIso && (
        <Modal
          title="Add ISO"
          onClose={() => setDroppedIso(null)}
          footer={
            <>
              <span className="spacer" />
              <button className="btn" onClick={() => importIso(droppedIso, 'reference')}>
                Use it where it is
              </button>
              <button className="btn primary" onClick={() => importIso(droppedIso, 'copy')}>
                Copy to ISOs folder
              </button>
            </>
          }
        >
          <p className="mono">{droppedIso}</p>
          <p className="muted">Copying keeps the VM working if the original file is moved or deleted. The new VM wizard opens next with this ISO picked.</p>
        </Modal>
      )}
    </div>
  )
}
