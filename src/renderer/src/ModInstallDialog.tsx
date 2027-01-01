import { useState, type ReactNode } from 'react'
import type { ModPreview, ModReport, ModTarget } from '../../shared/mods'
import type { Game } from '../../shared/types'
import { t } from './i18n'
import { shownPath, targetLabel, targetNotes } from './mods-view'
import { Dialog, errorText } from './ui'
import { formatSmallSize } from './view'

const sameTarget = (a: ModTarget, b: ModTarget): boolean => a.folder === b.folder && a.strip === b.strip

/** The places a mod's files can go. The first is the one Obsidian thinks most likely. */
export function TargetList(props: { targets: ModTarget[]; chosen: number; onChoose: (index: number) => void }): ReactNode {
  return (
    <div className="backups" role="radiogroup" aria-label={t('mods.where')}>
      {props.targets.map((target, i) => (
        <label key={`${target.folder}\n${target.strip}`} className="check">
          <input type="radio" name="mod-target" checked={props.chosen === i} onChange={() => props.onChoose(i)} />
          <span>
            {targetLabel(target)}
            {targetNotes(target).map((note) => <small key={note}>{note}</small>)}
            {target.replaces > 0 && <small className="warn">{t('mods.replaces', { count: target.replaces })}</small>}
          </span>
        </label>
      ))}
    </div>
  )
}

interface Props {
  game: Game
  preview: ModPreview
  /** The game is open, or something is working on it. */
  locked: boolean
  onInstalled: (name: string, report: ModReport) => void
  onClose: () => void
}

/** Asks what a mod is called and where its files go, before anything is copied. */
export function ModInstallDialog({ game, preview, locked, onInstalled, onClose }: Props): ReactNode {
  const [name, setName] = useState(preview.name)
  const [targets, setTargets] = useState(preview.targets)
  const [chosen, setChosen] = useState(0)
  const [busy, setBusy] = useState(false)
  // Errors are shown here because a message on the page would be behind this dialog.
  const [error, setError] = useState('')
  const target = targets[chosen]

  const work = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (err) {
      setError(errorText(err))
    }
    setBusy(false)
  }
  const chooseFolder = (): Promise<void> =>
    work(async () => {
      const folder = await window.obsidian.pick('folder')
      if (!folder) return
      const added = await window.obsidian.modTarget(game.id, preview.file, folder)
      const at = targets.findIndex((other) => sameTarget(other, added))
      if (at < 0) setTargets([...targets, added])
      setChosen(at < 0 ? targets.length : at)
    })
  const install = (): Promise<void> =>
    work(async () => {
      if (!target) return
      const report = await window.obsidian.installMod(game.id, preview.file, { name: name.trim(), folder: target.folder, strip: target.strip })
      onInstalled(name.trim(), report)
      onClose()
    })

  const title = t('mods.addTitle', { title: game.title })
  return (
    <Dialog title={title} onClose={() => !busy && onClose()}>
      <h2>{title}</h2>
      <label className="field">
        {t('mods.name')}
        <input value={name} maxLength={120} spellCheck={false} onChange={(e) => setName(e.target.value)} />
      </label>
      <p className="hint">
        {[preview.version, t('mods.files', { count: preview.files }), formatSmallSize(preview.bytes)].filter(Boolean).join(' · ')}
      </p>
      <div className="field" role="group" aria-label={t('mods.where')}>
        {t('mods.where')}
        <small>{t('mods.whereHint', { folder: shownPath(game.installPath ?? '') })}</small>
      </div>
      <TargetList targets={targets} chosen={chosen} onChoose={setChosen} />
      <div className="row wrap">
        <button className="btn" disabled={busy} onClick={() => void chooseFolder()}>{t('mods.chooseFolder')}</button>
      </div>
      <p className="hint">{t('mods.risk')}</p>
      {error && <p className="notice" role="alert">{error}</p>}
      <div className="row end">
        <button className="btn" disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn primary" disabled={busy || locked || !target || !name.trim()} onClick={() => void install()}>{t('mods.install')}</button>
      </div>
    </Dialog>
  )
}
