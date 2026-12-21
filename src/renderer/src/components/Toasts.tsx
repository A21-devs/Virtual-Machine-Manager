import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, Copy, X } from 'lucide-react'
import { dropVmActions } from '../util'

export type ToastKind = 'ok' | 'error' | 'info'
/** a button on the toast, for example Show in folder for a message about a file */
export interface ToastAction {
  label: string
  run: () => void
  /** close the toast after running, for an action that must not run twice (Save anyway) */
  closes?: boolean
  /**
   * the VM this action was offered for, in the power state it had then. Once that VM's state
   * changes the button is taken off (see dropVmActions)
   */
  vm?: string
  /** the message shown instead once the button is taken off, so the missing button is explained */
  stale?: string
}
export interface Toast {
  id: number
  kind: ToastKind
  title: string
  body?: string
  action?: ToastAction
}
/**
 * sticky: stays until clicked even when it isn't an error, for something the user must not miss.
 * action: a button that runs without closing the toast, so the message stays to be read, unless
 * the action says it closes it.
 */
export type PushToast = (kind: ToastKind, title: string, body?: string, opts?: { sticky?: boolean; action?: ToastAction }) => void

let nextId = 1

export function useToasts() {
  const [items, setItems] = useState<Toast[]>([])
  const dismiss = useCallback((id: number) => setItems((cur) => cur.filter((t) => t.id !== id)), [])
  /** the VM's power state changed, actions offered for the old one no longer apply */
  const dropActionsFor = useCallback((vm: string) => setItems((cur) => dropVmActions(cur, vm)), [])
  const push = useCallback<PushToast>(
    (kind, title, body, opts) => {
      const id = nextId++
      setItems((cur) => [...cur, { id, kind, title, body, action: opts?.action }])
      // errors stay until closed, they usually have something worth reading
      if (kind !== 'error' && !opts?.sticky) setTimeout(() => dismiss(id), 3500)
    },
    [dismiss]
  )
  return { items, push, dismiss, dropActionsFor }
}

/**
 * Closes a toast from one of its buttons. The focused button goes away with the toast, so focus
 * moves to the next toast's Close button (the previous one for the last toast) instead of falling
 * back to the top of the window. A mouse click on the card itself doesn't move focus.
 */
function closeFrom(button: HTMLElement, close: () => void): void {
  const all = Array.from(button.closest('.toasts')?.querySelectorAll<HTMLElement>('.toast-close') ?? [])
  const own = button.closest('.toast')?.querySelector<HTMLElement>('.toast-close')
  const i = own ? all.indexOf(own) : -1
  const next = i < 0 ? undefined : (all[i + 1] ?? all[i - 1])
  close()
  if (button === document.activeElement || own === document.activeElement) next?.focus()
}

/**
 * Where F6 goes: the action (Save anyway, Show in folder) of the newest toast that has one, since
 * that's what someone reaching for a toast from the keyboard wants. An ok toast that came after it
 * and closes itself in a few seconds must not take its place. Without any action, the newest
 * toast's Close.
 */
export function f6Target(container: HTMLElement): HTMLElement | null {
  // both regions keep push order, newest first is highest id first
  const cards = Array.from(container.querySelectorAll<HTMLElement>('.toast')).sort((a, b) => Number(b.dataset.id) - Number(a.dataset.id))
  for (const card of cards) {
    const action = card.querySelector<HTMLElement>('.toast-action')
    if (action) return action
  }
  return cards[0]?.querySelector<HTMLElement>('.toast-close') ?? null
}

/**
 * The text selection inside this toast as a comparable key, or null when nothing in it is
 * selected. A click inside the body never closes the toast (#275), but a drag that starts in the
 * body and lets go on the title or the padding still ends in a click on the card; that click
 * must not close the toast and lose the selection before it can be copied (#266).
 *
 * Only the body allows selecting text, and a mousedown on the rest of the card (user-select:
 * none) leaves an existing selection alone. So "is something selected" can't decide it: the card
 * compares the selection at mousedown with the one at click, and stays open only when the press
 * itself changed it.
 */
export function selectionIn(el: HTMLElement): string | null {
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null
  const inside = (sel.anchorNode !== null && el.contains(sel.anchorNode)) || (sel.focusNode !== null && el.contains(sel.focusNode))
  return inside ? `${sel.anchorOffset}:${sel.focusOffset}:${sel.toString()}` : null
}

/** what Copy puts on the clipboard: the title, then the body, the way it would be pasted into an issue */
export function toastText(t: Pick<Toast, 'title' | 'body'>): string {
  return t.body ? `${t.title}\n\n${t.body}` : t.title
}

/**
 * The body only takes a tab stop when it has more text than fits (max-height in styles.css), so
 * it can be scrolled with the arrow keys and selected with Ctrl+A. A short body stays out of the
 * tab order (#276).
 */
function useOverflows(text: string | undefined) {
  const ref = useRef<HTMLPreElement>(null)
  const [overflows, setOverflows] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    setOverflows(el !== null && el.scrollHeight > el.clientHeight)
  }, [text])
  return [ref, overflows] as const
}

function CopyButton({ t }: { t: Toast }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (state === 'idle') return
    const timer = setTimeout(() => setState('idle'), 1500)
    return () => clearTimeout(timer)
  }, [state])
  const label = state === 'copied' ? 'Copied' : state === 'failed' ? "Couldn't copy" : 'Copy error text'
  return (
    <button
      type="button"
      className="icon-btn toast-copy"
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation()
        navigator.clipboard.writeText(toastText(t)).then(
          () => setState('copied'),
          () => setState('failed')
        )
      }}
    >
      {state === 'copied' ? <Check size={14} /> : <Copy size={14} />}
    </button>
  )
}

function ToastItem({ t, dismiss }: { t: Toast; dismiss: (id: number) => void }) {
  // the selection when the mouse went down on the card, see selectionIn
  const atPress = useRef<string | null>(null)
  const [bodyRef, overflows] = useOverflows(t.body)
  return (
    <div
      className={`toast ${t.kind}`}
      data-id={t.id}
      onMouseDown={(e) => {
        atPress.current = selectionIn(e.currentTarget)
      }}
      onClick={(e) => {
        // the body is the part meant for selecting text. A double or triple click there starts
        // with a plain click while nothing is selected yet, so it can't close the toast (#275)
        if (e.target instanceof Element && e.target.closest('.toast-body')) return
        const now = selectionIn(e.currentTarget)
        if (now !== null && now !== atPress.current) return
        dismiss(t.id)
      }}
    >
      <div className="toast-head">
        <strong>{t.title}</strong>
        {t.kind === 'error' && <CopyButton t={t} />}
        {/* clicking the toast outside its body closes it too, this is the way to do it from the keyboard */}
        <button
          type="button"
          className="icon-btn toast-close"
          aria-label={`Close: ${t.title}`}
          onClick={(e) => {
            e.stopPropagation()
            closeFrom(e.currentTarget, () => dismiss(t.id))
          }}
        >
          <X size={14} />
        </button>
      </div>
      {t.body && (
        // a plain <pre> is generic and can't carry a name, a group can (and isn't a landmark like region)
        <pre
          ref={bodyRef}
          className="toast-body"
          tabIndex={overflows ? 0 : undefined}
          role={overflows ? 'group' : undefined}
          aria-label={overflows ? 'Details' : undefined}
        >
          {t.body}
        </pre>
      )}
      {t.action && (
        <button
          type="button"
          className="btn small toast-action"
          aria-keyshortcuts="F6"
          onClick={(e) => {
            // a click anywhere else on the toast closes it
            e.stopPropagation()
            t.action?.run()
            if (t.action?.closes) closeFrom(e.currentTarget, () => dismiss(t.id))
          }}
        >
          {t.action.label}
        </button>
      )}
    </div>
  )
}

/**
 * Two live regions that stay mounted even when empty, so a screen reader announces a toast when
 * it is added (a region that mounts already filled is often not read). Errors go in an alert
 * region, which interrupts, the rest in a polite status region. aria-atomic is off on both so a
 * new toast is read by itself, not together with the ones already up.
 */
export default function Toasts({ items, dismiss }: { items: Toast[]; dismiss: (id: number) => void }) {
  const errors = items.filter((t) => t.kind === 'error')
  const others = items.filter((t) => t.kind !== 'error')
  const box = useRef<HTMLDivElement>(null)
  // where focus was when F6 took it into the toasts, to go back to (#267)
  const returnTo = useRef<HTMLElement | null>(null)

  /**
   * F6 jumps to the newest toast's action or Close button, and from inside the toasts back to
   * where focus was. Toasts are last in the tab order, after every field of the detail pane, so
   * without this Save anyway was a long way off from the keyboard. Focus is never pulled into a
   * toast by itself, someone may be typing.
   */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'F6' || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.defaultPrevented) return
      // a dialog keeps focus inside itself
      if (document.querySelector('[role="dialog"]')) return
      const el = box.current
      if (!el) return
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
      if (active && el.contains(active)) {
        e.preventDefault()
        const back = returnTo.current
        returnTo.current = null
        if (back?.isConnected) back.focus()
        else active.blur()
        return
      }
      const target = f6Target(el)
      if (!target) return
      e.preventDefault()
      returnTo.current = active && active !== document.body ? active : null
      target.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // the toast focus was in closed (Close, Save anyway, its timer) and there was no other toast to
  // move to, so focus fell back to the page: put it back where F6 took it from
  useEffect(() => {
    const back = returnTo.current
    if (!back) return
    const active = document.activeElement
    if (box.current?.contains(active)) return
    returnTo.current = null
    if ((active === null || active === document.body) && back.isConnected) back.focus()
  }, [items])

  return (
    <div className="toasts" ref={box}>
      <div className="toast-region" role="status" aria-live="polite" aria-atomic="false" aria-label="Notifications">
        {others.map((t) => (
          <ToastItem key={t.id} t={t} dismiss={dismiss} />
        ))}
      </div>
      <div className="toast-region" role="alert" aria-live="assertive" aria-atomic="false" aria-label="Errors">
        {errors.map((t) => (
          <ToastItem key={t.id} t={t} dismiss={dismiss} />
        ))}
      </div>
    </div>
  )
}
