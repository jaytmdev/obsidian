/** For the overlay, which shows what it is given and can ask for nothing. */
import { contextBridge, ipcRenderer } from 'electron'
import type { OverlayApi, OverlayPicture } from '../shared/performance'

const api: OverlayApi = {
  onPicture: (cb) => {
    const fn = (_: unknown, picture: OverlayPicture): void => cb(picture)
    ipcRenderer.on('overlay', fn)
    return () => ipcRenderer.off('overlay', fn)
  }
}

contextBridge.exposeInMainWorld('overlay', api)
