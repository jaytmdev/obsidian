/** Rules shared by every ordinary website Obsidian shows: no permissions, no downloads, nothing unencrypted. */
import { type Session, session, type WebContents, type WebPreferences } from 'electron'

export const webPreferences = (partition: string): WebPreferences => ({
  partition,
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webviewTag: false
})

function refusePermissions(ses: Session): void {
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
  ses.setDevicePermissionHandler(() => false)
}

/** For Obsidian's own window, which only loads pictures from the web. Their hosts can't leave cookies. */
export function lockOwnSession(ses: Session): void {
  refusePermissions(ses)
  ses.on('will-download', (event) => event.preventDefault())
  ses.webRequest.onHeadersReceived({ urls: ['https://*/*'] }, ({ responseHeaders = {} }, callback) =>
    callback({
      responseHeaders: Object.fromEntries(Object.entries(responseHeaders).filter(([name]) => name.toLowerCase() !== 'set-cookie'))
    })
  )
}

/** Sets the rules. Call it once for each session, before anything loads in it. */
export function lockSession(partition: string, onDownload: () => void = () => {}, cache = true): Session {
  const ses = session.fromPartition(partition, { cache })
  refusePermissions(ses)
  // Covers everything a page loads, including programs listening on this PC.
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'ws://*/*'] }, (_details, callback) =>
    callback({ cancel: true })
  )
  ses.on('will-download', (event) => {
    event.preventDefault()
    onDownload()
  })
  return ses
}

/**
 * Left alone, Electron would hand over the first certificate on this PC. Its types leave out
 * that calling back with nothing means sending none.
 */
export function refuseCertificates(contents: WebContents): void {
  contents.on('select-client-certificate', (event, _url, _list, callback) => {
    event.preventDefault()
    ;(callback as () => void)()
  })
}
