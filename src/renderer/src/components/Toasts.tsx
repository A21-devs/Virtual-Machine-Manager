import { useCallback, useState } from 'react'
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

export default function Toasts({ items, dismiss }: { items: Toast[]; dismiss: (id: number) => void }) {
  return (
    <div className="toasts">
      {items.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} onClick={() => dismiss(t.id)}>
          <strong>{t.title}</strong>
          {t.body && <pre>{t.body}</pre>}
          {t.action && (
            <button
              className="btn small toast-action"
              onClick={(e) => {
                // a click anywhere else on the toast closes it
                e.stopPropagation()
                t.action?.run()
                if (t.action?.closes) dismiss(t.id)
              }}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  )
}
