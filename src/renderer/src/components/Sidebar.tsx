import { forwardRef } from 'react'
import { Search } from 'lucide-react'
import type { VmConfig } from '@shared/config'
import type { VmStatus, VmUsage, VmWork } from '@shared/ipc'
import OsMark from './OsMark'
import { filterVms, statusLabel, workLabel } from '../util'

interface Props {
  vms: VmConfig[]
  states: Record<string, VmStatus>
  /** latest sample of each running VM */
  usage: Record<string, VmUsage>
  /** profile operations and disk work by VM name, shown instead of the status */
  work: Record<string, VmWork>
  selected: string | null
  draftName: string | null
  /** the filter text. Kept in App, since the arrow keys move through what it shows */
  query: string
  onQuery: (q: string) => void
  onSelect: (name: string) => void
}

// the ref is the filter box, for Ctrl+F
const Sidebar = forwardRef<HTMLInputElement, Props>(function Sidebar({ vms, states, usage, work, selected, draftName, query, onQuery, onSelect }, filterRef) {
  const q = query.trim()
  const shown = filterVms(vms, query)

  return (
    <aside className="sidebar">
      <div className="side-head">
        <span>Library</span>
        <span className="count">{vms.length}</span>
      </div>
      <div className="side-search">
        <Search size={14} aria-hidden />
        <input
          ref={filterRef}
          placeholder="Filter"
          aria-label="Filter virtual machines"
          aria-keyshortcuts="Control+F"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => {
            // Esc clears the filter, a second Esc leaves the box
            if (e.key === 'Escape' && query) {
              e.preventDefault()
              onQuery('')
            } else if (e.key === 'Escape') e.currentTarget.blur()
          }}
        />
      </div>
      <ul className="tree" role="listbox" aria-label="Virtual machines">
        {draftName && (
          <li>
            <div className="row active draft" role="option" aria-selected>
              <OsMark os="other" />
              <span className="row-name">{draftName}</span>
              <span className="row-state">new</span>
            </div>
          </li>
        )}
        {shown.map((v) => {
          const s = states[v.name] ?? 'off'
          const u = s === 'running' ? usage[v.name] : undefined
          const w = work[v.name]
          return (
            <li key={v.name}>
              <button
                role="option"
                aria-selected={selected === v.name}
                className={`row ${selected === v.name ? 'active' : ''}`}
                onClick={() => onSelect(v.name)}
              >
                <OsMark os={v.os} />
                <span className="row-name" title={v.name}>
                  {v.name}
                </span>
                {w ? (
                  // a session save turns the VM off and on again, without this it looks like a crash
                  <span className="row-state running">{workLabel[w]}</span>
                ) : u ? (
                  // a running VM shows its CPU use instead of the word Running, still green
                  <span className="row-state running" title={`${statusLabel[s]} · CPU ${u.cpuPercent.toFixed(0)}%`}>
                    <span className="sr-only">{statusLabel[s]}, CPU </span>
                    {u.cpuPercent.toFixed(0)}%
                  </span>
                ) : (
                  <span className={`row-state ${s}`}>{s === 'off' ? '' : statusLabel[s]}</span>
                )}
              </button>
            </li>
          )
        })}
        {q && shown.length === 0 && <li className="tree-empty">No matches</li>}
      </ul>
    </aside>
  )
})

export default Sidebar
