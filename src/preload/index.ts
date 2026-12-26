import { contextBridge, ipcRenderer } from 'electron'
import type { ObsidianApi } from '../shared/types'

const call =
  (channel: string) =>
  (...args: unknown[]): Promise<never> =>
    ipcRenderer.invoke(channel, ...args) as Promise<never>

function listen<T>(channel: string) {
  return (cb: (payload: T) => void): (() => void) => {
    const fn = (_: unknown, payload: T): void => cb(payload)
    ipcRenderer.on(channel, fn)
    return () => ipcRenderer.off(channel, fn)
  }
}

const api: ObsidianApi = {
  getState: call('getState'),
  getTasks: call('getTasks'),
  onState: listen('state'),
  onTasks: listen('tasks'),
  onNotice: listen('notice'),
  refresh: call('refresh'),
  launch: call('launch'),
  patchGame: call('patchGame'),
  openFolder: call('openFolder'),
  openStorePage: call('openStorePage'),
  addManual: call('addManual'),
  removeManual: call('removeManual'),
  uninstallViaStore: call('uninstallViaStore'),
  installSize: call('installSize'),
  freeSpace: call('freeSpace'),
  enqueue: call('enqueue'),
  pauseTask: call('pauseTask'),
  resumeTask: call('resumeTask'),
  dismissTask: call('dismissTask'),
  pick: call('pick'),
  updateSettings: call('updateSettings'),
  openHelperDownload: call('openHelperDownload'),
  installHelper: call('installHelper'),
  installViaStore: call('installViaStore'),
  checkForUpdate: call('checkForUpdate'),
  installUpdate: call('installUpdate'),
  openShop: call('openShop'),
  moveShop: call('moveShop'),
  shopNavigate: call('shopNavigate'),
  closeShop: call('closeShop'),
  beginLogin: call('beginLogin'),
  finishLogin: call('finishLogin'),
  logout: call('logout'),
  storeSignIn: call('storeSignIn'),
  storeSignOut: call('storeSignOut'),
  scanFolder: call('scanFolder'),
  importGames: call('importGames'),
  backupSaves: call('backupSaves'),
  restoreSaves: call('restoreSaves'),
  detectSavePath: call('detectSavePath'),
  windowControl: call('windowControl'),
  isMaximized: call('isMaximized'),
  onMaximizedChange: listen('maximized-change')
}

contextBridge.exposeInMainWorld('obsidian', api)
