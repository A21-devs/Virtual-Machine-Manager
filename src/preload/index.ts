import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { VmmApi } from '@shared/ipc'

const listen = <T>(channel: string, cb: (payload: T) => void) => {
  const handler = (_e: unknown, payload: T) => cb(payload)
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.off(channel, handler)
  }
}

// the renderer only ever talks to the main process through this object
const api: VmmApi = {
  host: () => ipcRenderer.invoke('host'),
  list: () => ipcRenderer.invoke('list'),
  newConfig: (name) => ipcRenderer.invoke('newConfig', name),
  pickFile: (current, kind) => ipcRenderer.invoke('pickFile', current, kind),
  pickFolder: (current) => ipcRenderer.invoke('pickFolder', current),
  settings: () => ipcRenderer.invoke('settings'),
  saveSettings: (s) => ipcRenderer.invoke('saveSettings', s),
  checkQemu: (path) => ipcRenderer.invoke('checkQemu', path),
  relaunch: () => ipcRenderer.invoke('relaunch'),
  diskInfo: (name) => ipcRenderer.invoke('diskInfo', name),
  resizeDisk: (name, sizeGB) => ipcRenderer.invoke('resizeDisk', name, sizeGB),
  compactDisk: (name) => ipcRenderer.invoke('compactDisk', name),
  save: (cfg, previousName) => ipcRenderer.invoke('save', cfg, previousName),
  remove: (name) => ipcRenderer.invoke('remove', name),
  start: (name, opts) => ipcRenderer.invoke('start', name, opts),
  autostart: () => ipcRenderer.invoke('autostart'),
  startupNotes: () => ipcRenderer.invoke('startupNotes'),
  power: (name, action) => ipcRenderer.invoke('power', name, action),
  states: () => ipcRenderer.invoke('states'),
  vmWork: () => ipcRenderer.invoke('vmWork'),
  diskHolds: () => ipcRenderer.invoke('diskHolds'),
  saveState: (name, anyway) => ipcRenderer.invoke('saveState', name, anyway === true),
  hasSaveState: (name) => ipcRenderer.invoke('hasSaveState', name),
  hibernated: (name) => ipcRenderer.invoke('hibernated', name),
  discardSaveState: (name) => ipcRenderer.invoke('discardSaveState', name),
  guestSetupCommand: () => ipcRenderer.invoke('guestSetupCommand'),
  profiles: (name) => ipcRenderer.invoke('profiles', name),
  takeProfile: (name, label, note, anyway) => ipcRenderer.invoke('takeProfile', name, label, note, anyway === true),
  launchProfile: (name, tag, force) => ipcRenderer.invoke('launchProfile', name, tag, force),
  deleteProfile: (name, tag) => ipcRenderer.invoke('deleteProfile', name, tag),
  editProfile: (name, tag, label, note) => ipcRenderer.invoke('editProfile', name, tag, label, note),
  profileShot: (name, tag) => ipcRenderer.invoke('profileShot', name, tag),
  preview: (name) => ipcRenderer.invoke('preview', name),
  portState: (port, proto) => ipcRenderer.invoke('portState', port, proto),
  pathForFile: (file) => webUtils.getPathForFile(file),
  importIso: (path, mode) => ipcRenderer.invoke('importIso', path, mode),
  clone: (name, newName, linked) => ipcRenderer.invoke('clone', name, newName, linked),
  cloneInfo: (name) => ipcRenderer.invoke('cloneInfo', name),
  openDataFolder: () => ipcRenderer.invoke('openDataFolder'),
  showInFolder: (path) => ipcRenderer.invoke('showInFolder', path),
  showWindow: () => ipcRenderer.invoke('showWindow'),
  openLog: (name) => ipcRenderer.invoke('openLog', name),
  readLog: (name) => ipcRenderer.invoke('readLog', name),
  onState: (cb) => listen('vm:state', cb),
  onCrash: (cb) => listen('vm:crash', cb),
  onAutostartIssue: (cb) => listen('vm:autostart-issue', cb),
  onHibernateEnd: (cb) => listen('vm:hibernate-end', cb),
  onVmWork: (cb) => listen('vm:work', cb),
  onDiskHolds: (cb) => listen('vm:holds', cb),
  onUsage: (cb) => listen('vm:usage', cb),
  onHostChanged: (cb) => listen('host:changed', () => cb()),
  onTraySaveState: (cb) => listen('tray:save-state', cb)
}

contextBridge.exposeInMainWorld('vmm', api)
