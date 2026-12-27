import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { AppState, Game, InstallOptions, InstallSize } from '../../shared/types'
import { formatTag, rich, storeName, t } from './i18n'
import { Dialog, errorText, useAttempt } from './ui'
import { checkSpace, formatSize } from './view'

/** Reads a store's language code, which may be written en_US. Null when it isn't a code at all. */
function locale(code: string): Intl.Locale | null {
  try {
    return new Intl.Locale(code.replaceAll('_', '-')).maximize()
  } catch {
    return null
  }
}

/** A language's name as the interface language writes it, or the code when it has no name. */
export function languageName(code: string, shownIn: string): string {
  try {
    return new Intl.DisplayNames([shownIn, 'en'], { type: 'language', languageDisplay: 'standard' }).of(code.replaceAll('_', '-')) ?? code
  } catch {
    return code
  }
}

/** The offered language closest to the wanted one, then English, then whatever comes first. */
export function defaultLanguage(offered: string[], wanted: string): string | undefined {
  for (const goal of [wanted, 'en-US']) {
    const want = locale(goal)
    if (!want) continue
    // Script comes before region: Traditional and Simplified Chinese are not interchangeable.
    const found =
      offered.find((l) => locale(l)?.baseName === want.baseName) ??
      offered.find((l) => locale(l)?.language === want.language && locale(l)?.script === want.script) ??
      offered.find((l) => locale(l)?.language === want.language)
    if (found) return found
  }
  return offered[0]
}

/** What to send with the install. Undefined when the store offered nothing to choose. */
export function installOptions(size: InstallSize, language: string | undefined, dlcs: string[]): InstallOptions | undefined {
  const options: InstallOptions = {}
  if (size.languages?.length && language) options.language = language
  if (size.dlcs?.length) options.dlcs = dlcs
  return Object.keys(options).length ? options : undefined
}

/** GOG also says how big each DLC is. */
interface SizedDlc {
  id: string
  downloadBytes?: number
  diskBytes?: number
}

/** The game's size plus that of the chosen DLC. Inexact when the store left out some DLC sizes. */
export function totalSize(size: InstallSize, chosen: string[]): { downloadBytes?: number; diskBytes?: number; exact: boolean } {
  const picked = ((size.dlcs ?? []) as SizedDlc[]).filter((d) => chosen.includes(d.id))
  const add = (key: 'downloadBytes' | 'diskBytes'): number | undefined =>
    size[key] === undefined ? undefined : picked.reduce((sum, d) => sum + (d[key] ?? 0), size[key])
  return {
    downloadBytes: add('downloadBytes'),
    diskBytes: add('diskBytes'),
    exact: picked.every((d) => d.downloadBytes !== undefined && d.diskBytes !== undefined)
  }
}

/** The folder that holds a game's folder. A drive keeps its slash, as "D:" alone means something else. */
export function parentFolder(path: string): string {
  const parent = path.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '')
  return /^[a-z]:$/i.test(parent) ? `${parent}\\` : parent
}

/** Installs a game or, when it is already installed, adds DLC to it. */
export function InstallDialog(
  { game, state, copies = [], onClose }: { game: Game; state: AppState; copies?: Game[]; onClose: () => void }
): ReactNode {
  const attempt = useAttempt()
  const { settings } = state
  const adding = game.installed
  const [folder, setFolder] = useState(settings.installDir)
  const [remember, setRemember] = useState(false)
  const [size, setSize] = useState<InstallSize | null>(null)
  const [error, setError] = useState('')
  const [tries, setTries] = useState(0)
  /** Undefined while looking, null when the drive can't be read. */
  const [free, setFree] = useState<number | null>()
  /** Null until the user picks something, so the defaults can follow what the store offers. */
  const [language, setLanguage] = useState<string | null>(null)
  const [dlcs, setDlcs] = useState<string[] | null>(null)

  useEffect(() => {
    let current = true
    setSize(null)
    setError('')
    window.obsidian.installSize(game.id).then(
      (s) => current && setSize(s),
      (err) => current && setError(errorText(err))
    )
    return () => {
      current = false
    }
  }, [game.id, tries])

  useEffect(() => {
    if (adding) return
    let current = true
    setFree(undefined)
    window.obsidian.freeSpace(folder).then(
      (f) => current && setFree(f),
      () => current && setFree(null)
    )
    return () => {
      current = false
    }
  }, [folder, adding])

  /** The language to suggest for the game. It may be one that Obsidian itself isn't available in. */
  const wanted = settings.language === 'system' ? state.systemLanguage : settings.language
  const shownIn = formatTag()
  const store = storeName(game.store)
  const there = copies.filter((g) => g.installed)
  const installedOn = [...new Set(there.map((g) => storeName(g.store)))].join(', ')
  const languages = useMemo(
    () =>
      (size?.languages ?? [])
        .map((code) => ({ code, name: languageName(code, shownIn) }))
        .sort((a, b) => a.name.localeCompare(b.name, shownIn)),
    [size, shownIn]
  )
  const chosenLanguage = language ?? defaultLanguage(size?.languages ?? [], wanted)
  const offeredDlcs = size?.dlcs ?? []
  const chosenDlcs = dlcs ?? (adding ? [] : offeredDlcs.map((d) => d.id))
  const toggleDlc = (id: string): void =>
    setDlcs(chosenDlcs.includes(id) ? chosenDlcs.filter((d) => d !== id) : [...chosenDlcs, id])

  // Amazon gives only the download size, which is the least the game can take up.
  const total = size && totalSize(size, chosenDlcs)
  // A store that says zero doesn't know.
  const needed = (total?.diskBytes ?? total?.downloadBytes) || undefined
  const space = adding ? 'unknown' : checkSpace(needed, free)

  const locate = async (): Promise<void> => {
    const found = await window.obsidian.pick('folder')
    if (!found) return
    onClose()
    await attempt(() => window.obsidian.enqueue(game.id, 'import', found))
  }

  const install = async (): Promise<void> => {
    if (!size) return
    onClose()
    // DLC goes where the game already is, and leaves its language alone.
    const target = adding ? parentFolder(game.installPath ?? '') : folder
    const options = adding ? { dlcs: chosenDlcs } : installOptions(size, chosenLanguage, chosenDlcs)
    const queued = await attempt(() => window.obsidian.enqueue(game.id, 'install', target, options))
    if (queued && remember && !adding) await attempt(() => window.obsidian.updateSettings({ installDir: folder }))
  }

  const title = t(adding ? 'install.dlcTitle' : 'install.title', { title: game.title })
  const failure = error && (
    <div className="notice" role="alert">
      <p>{error}</p>
      <button className="btn small" onClick={() => setTries(tries + 1)}>{t('common.tryAgain')}</button>
    </div>
  )
  const dlcList = offeredDlcs.length > 0 && (
    <div className="field" role="group" aria-label={t('install.dlc')}>
      {t('install.dlcOwned')}
      <ul className="steps">
        {offeredDlcs.map((d) => (
          <li key={d.id}>
            <label className="check">
              <input type="checkbox" checked={chosenDlcs.includes(d.id)} onChange={() => toggleDlc(d.id)} /> {d.title}
            </label>
          </li>
        ))}
      </ul>
    </div>
  )

  if (adding) {
    return (
      <Dialog title={title} className="install" onClose={onClose}>
        <h2>{title}</h2>
        {failure}
        {!error && !size && <p className="hint" role="status">{t('common.asking', { store })}</p>}
        {size && !offeredDlcs.length && <p>{t('install.noDlc', { store })}</p>}
        {dlcList}
        {offeredDlcs.length > 0 && <p className="hint">{t('install.dlcStays')}</p>}
        <div className="row end">
          <button className="btn" onClick={onClose}>{size && !offeredDlcs.length ? t('common.close') : t('common.cancel')}</button>
          {offeredDlcs.length > 0 && (
            <button className="btn primary" disabled={!chosenDlcs.length} onClick={() => void install()}>{t('install.dlcSubmit')}</button>
          )}
        </div>
      </Dialog>
    )
  }

  return (
    <Dialog title={title} className="install" onClose={onClose}>
      <h2>{title}</h2>
      {installedOn && <p className="hint">{there.some((g) => g.store === 'manual') ? t('copies.installed') : t('copies.installedOn', { store: installedOn })}</p>}
      {failure ||
        (!size ? (
          <dl className="facts" role="status"><div><dt>{t('install.size')}</dt><dd>{t('common.asking', { store })}</dd></div></dl>
        ) : (
          <dl className="facts">
            <div><dt>{t('install.download')}</dt><dd>{formatSize(total?.downloadBytes || undefined)}</dd></div>
            <div><dt>{t('install.needed')}</dt><dd>{!size.diskBytes && needed ? t('install.atLeast', { size: formatSize(needed) }) : formatSize(needed)}</dd></div>
            <div>
              <dt>{t('install.free')}</dt>
              <dd className={space === 'short' ? 'bad' : ''}>{free === undefined ? '…' : formatSize(free ?? undefined)}</dd>
            </div>
          </dl>
        ))}

      {/* Buttons rather than a list box, which a gamepad can't open. */}
      {languages.length > 1 && (
        <div className="field" role="group" aria-label={t('install.language')}>
          {t('install.language')}
          <div className="chips">
            {languages.map((l) => (
              <button key={l.code} className="chip" aria-pressed={l.code === chosenLanguage} onClick={() => setLanguage(l.code)}>{l.name}</button>
            ))}
          </div>
        </div>
      )}
      {dlcList}
      {total && !total.exact && <p className="hint">{t('install.dlcSizeUnknown', { store })}</p>}

      <div className="row folder">
        <span className="clip" title={folder}>{folder}</span>
        <button className="btn small" aria-label={t('install.changeFolder')} onClick={() => void window.obsidian.pick('folder').then((f) => f && setFolder(f))}>{t('install.change')}</button>
      </div>
      {folder !== settings.installDir && (
        <label className="check">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> {t('install.remember')}
        </label>
      )}

      {free === null && <p className="notice" role="alert">{t('install.driveMissing')}</p>}
      {space === 'short' && (
        <p className="notice" role="alert">{t('install.short', { size: formatSize(needed! - free!) })}</p>
      )}
      {space === 'tight' && <p className="hint">{t('install.tight', { size: formatSize(free! - needed!) })}</p>}

      <p className="hint">
        {rich('install.existing', { link: <button className="link inline" onClick={() => void locate()}>{t('install.existingLink')}</button> })}
      </p>
      <div className="row end">
        <button className="btn" onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn primary" disabled={!size || free === null} onClick={() => void install()}>
          {space === 'short' ? t('install.submitAnyway') : t('install.submit')}
        </button>
      </div>
    </Dialog>
  )
}
