import { useEffect, useState, type ReactNode } from 'react'
import type { InstalledMod, ModPreview, ModReport, ThunderstoreGame } from '../../shared/mods'
import type { Game } from '../../shared/types'
import { t } from './i18n'
import { ModInstallDialog } from './ModInstallDialog'
import { modFacts, needsReading, reportText } from './mods-view'
import { ThunderstoreDialog } from './ThunderstoreDialog'
import { Confirm, errorText, useAttempt, useNotice } from './ui'

/** One installed mod: a tick box that turns it on and off, what is known about it, and a way to remove it. */
export function ModRow(props: {
  mod: InstalledMod
  disabled: boolean
  /** A newer version its source has. */
  update?: string
  onUpdate?: () => void
  onToggle: (enabled: boolean) => void
  onRemove: () => void
}): ReactNode {
  const { mod, disabled, update, onUpdate, onToggle, onRemove } = props
  return (
    <li>
      <label className="check">
        <input type="checkbox" checked={mod.enabled} disabled={disabled} onChange={(e) => onToggle(e.target.checked)} />
        <span>
          {mod.name}
          <small>{modFacts(mod)}</small>
          {mod.replaced > 0 && <small>{t('mods.replaced', { count: mod.replaced })}</small>}
          {mod.changed > 0 && <small className="warn">{t('mods.changed', { count: mod.changed })}</small>}
          {mod.unfinished && <small className="warn">{t('mods.unfinished')}</small>}
        </span>
      </label>
      {mod.unfinished && <button className="btn small" disabled={disabled} onClick={() => onToggle(mod.enabled)}>{t('common.tryAgain')}</button>}
      {update && !mod.unfinished && (
        <button className="btn small" disabled={disabled} aria-label={`${t('mods.thunderstore.update', { version: update })}: ${mod.name}`} onClick={onUpdate}>
          {t('mods.thunderstore.update', { version: update })}
        </button>
      )}
      <button className="btn small" disabled={disabled} aria-label={t('mods.removeNamed', { name: mod.name })} onClick={onRemove}>{t('mods.remove')}</button>
    </li>
  )
}

interface Props {
  game: Game
  /** The game is open, or something is working on it. */
  locked: boolean
}

export function Mods({ game, locked }: Props): ReactNode {
  const attempt = useAttempt()
  const notice = useNotice()
  const [mods, setMods] = useState<InstalledMod[] | null>(null)
  const [problem, setProblem] = useState('')
  /** What the last change left for the user to know. It stays until the next one. */
  const [told, setTold] = useState('')
  /** Counts up to read the list again. */
  const [round, setRound] = useState(0)
  const [busy, setBusy] = useState(false)
  const [adding, setAdding] = useState<ModPreview | null>(null)
  const [removing, setRemoving] = useState<InstalledMod | null>(null)
  const [thunderstore, setThunderstore] = useState<ThunderstoreGame | null>(null)
  const [browsing, setBrowsing] = useState(false)
  const [updates, setUpdates] = useState<Record<string, string>>({})

  useEffect(() => {
    let current = true
    // Shown here rather than as a message, as nobody asked for anything yet.
    window.obsidian.listMods(game.id).then(
      (list) => {
        if (!current) return
        setMods(list.mods)
        setProblem('')
      },
      (err) => current && setProblem(errorText(err))
    )
    // Without a connection there is simply nothing newer to offer.
    window.obsidian.thunderstoreUpdates(game.id).then((found) => current && setUpdates(found), () => current && setUpdates({}))
    return () => { current = false }
  }, [game.id, game.installPath, round])
  useEffect(() => {
    let current = true
    window.obsidian.thunderstoreGame(game.id).then((found) => current && setThunderstore(found), () => current && setThunderstore(null))
    return () => { current = false }
  }, [game.id, game.installPath])

  const done = (text: string, report: ModReport): void => {
    const more = reportText(report)
    if (needsReading(report)) setTold(`${text} ${more}`)
    else notice(more ? `${text} ${more}` : text)
  }
  const work = async (action: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    setTold('')
    await attempt(action)
    setBusy(false)
    setRound((n) => n + 1)
  }
  const add = (): Promise<void> =>
    work(async () => {
      const preview = await window.obsidian.pickMod(game.id)
      if (preview) setAdding(preview)
    })
  const toggle = (mod: InstalledMod, enabled: boolean): Promise<void> =>
    work(async () => done(t(enabled ? 'mods.turnedOn' : 'mods.turnedOff', { name: mod.name }), await window.obsidian.enableMod(game.id, mod.id, enabled)))
  const update = (mod: InstalledMod): Promise<void> =>
    work(async () => {
      const { installed, ...report } = await window.obsidian.thunderstoreInstall(game.id, mod.ref ?? '')
      done(t('mods.installed', { name: installed.join(', ') }), report)
    })
  const remove = (mod: InstalledMod): Promise<void> =>
    work(async () => done(t('mods.removed', { name: mod.name }), await window.obsidian.removeMod(game.id, mod.id)))

  return (
    <section>
      <h2>{t('mods.title')}</h2>
      {problem
        ? <p className="warn">{problem}</p>
        : mods?.length === 0 && <p className="hint">{t('mods.none')}</p>}
      {!!mods?.length && (
        <ul className="mods">
          {mods.map((mod) => (
            <ModRow
              key={mod.id}
              mod={mod}
              disabled={busy || locked}
              update={updates[mod.id]}
              onUpdate={() => void update(mod)}
              onToggle={(enabled) => void toggle(mod, enabled)}
              onRemove={() => setRemoving(mod)}
            />
          ))}
        </ul>
      )}
      {told && <p className="warn" role="status">{told}</p>}
      {locked && !!mods?.length && <p className="hint">{t('mods.locked')}</p>}
      <div className="row wrap">
        <button className="btn" disabled={busy || locked || !!problem} onClick={() => void add()}>{t('mods.addFile')}</button>
        {thunderstore && !thunderstore.unsupported && (
          <button className="btn" disabled={busy || !!problem} onClick={() => setBrowsing(true)}>{t('mods.thunderstore.browse')}</button>
        )}
      </div>
      {thunderstore?.unsupported && <p className="hint">{t('mods.thunderstore.unsupported', { name: thunderstore.name })}</p>}
      <p className="hint">{t('mods.risk')}</p>
      {adding && (
        <ModInstallDialog
          game={game}
          preview={adding}
          locked={locked}
          onInstalled={(name, report) => {
            done(t('mods.installed', { name }), report)
            setRound((n) => n + 1)
          }}
          onClose={() => setAdding(null)}
        />
      )}
      {browsing && thunderstore && (
        <ThunderstoreDialog
          game={game}
          info={thunderstore}
          locked={locked}
          onInstalled={(names, report) => {
            done(t('mods.installed', { name: names.join(', ') }), report)
            setRound((n) => n + 1)
          }}
          onClose={() => setBrowsing(false)}
        />
      )}
      {removing && (
        <Confirm
          title={t('mods.removeTitle', { name: removing.name })}
          body={t('mods.removeBody', { title: game.title })}
          action={t('mods.remove')}
          onConfirm={() => void remove(removing)}
          onClose={() => setRemoving(null)}
        />
      )}
    </section>
  )
}
