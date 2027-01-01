import { useState, type ReactNode } from 'react'
import { canSyncSaves, optionSupport, parseEnv } from '../../shared/launch-support'
import type { Game, GameOptions as Options } from '../../shared/types'
import { storeName, t } from './i18n'
import { Dialog, errorText } from './ui'

/** Says what is wrong with the variables now, rather than when the game next starts. */
export function envProblem(text: string): string | null {
  try {
    parseEnv(text)
    return null
  } catch (err) {
    return errorText(err)
  }
}

/**
 * Drops empty choices, so an untouched game stores nothing. Choices that no longer apply go too:
 * Obsidian refuses to start a game with those set, and this dialog doesn't show them.
 */
export function cleanOptions(draft: Options, support: { env: boolean; runAsAdmin: boolean }): Options {
  const out: Options = {}
  if (support.env && draft.env?.trim()) out.env = draft.env.trim()
  if (draft.before) out.before = draft.before
  if (draft.after) out.after = draft.after
  if (support.runAsAdmin && draft.runAsAdmin) out.runAsAdmin = true
  if (draft.gameExe) out.gameExe = draft.gameExe // Chosen on the game's page.
  if (draft.autoSync) out.autoSync = true
  if (draft.autoBackupSaves) out.autoBackupSaves = true
  return out
}

/** Launch options can't be passed through a store's link. */
export const takesArgs = (game: Game): boolean => !!game.helper || !game.launchUri

export function GameOptions({ game, canBackUp, onClose }: { game: Game; canBackUp: boolean; onClose: () => void }): ReactNode {
  const [args, setArgs] = useState(game.args)
  const [draft, setDraft] = useState<Options>(game.options)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const support = optionSupport(game)
  const title = t('options.title', { title: game.title })
  const change = (part: Options): void => setDraft((d) => ({ ...d, ...part }))

  // Errors are shown here because a message on the page would be behind this dialog.
  const save = async (): Promise<void> => {
    const problem = support.env ? envProblem(draft.env ?? '') : null
    if (problem) return setError(problem)
    setSaving(true)
    try {
      await window.obsidian.patchGame(game.id, { args: args.trim(), options: cleanOptions(draft, support) })
      onClose()
    } catch (err) {
      setError(errorText(err))
      setSaving(false)
    }
  }

  const choose = async (step: 'before' | 'after'): Promise<void> => {
    try {
      const file = await window.obsidian.pick('program')
      if (file) change({ [step]: file })
    } catch (err) {
      setError(errorText(err))
    }
  }

  const program = (step: 'before' | 'after', label: string, hint: string): ReactNode => (
    <div className="field" role="group" aria-label={label}>
      {label}
      <div className="row chosen">
        <span className="clip grow" title={draft[step]}>{draft[step] || t('options.noProgram')}</span>
        <button type="button" className="btn small" aria-label={t('options.chooseFor', { what: label })} onClick={() => void choose(step)}>{t('options.choose')}</button>
        {draft[step] && (
          <button type="button" className="btn small" aria-label={t('options.clearFor', { what: label })} onClick={() => change({ [step]: undefined })}>{t('options.clear')}</button>
        )}
      </div>
      <small>{hint}</small>
    </div>
  )

  return (
    <Dialog title={title} className="options" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <h2>{title}</h2>
        {takesArgs(game) ? (
          <label className="field">
            {t('options.args')}
            <input value={args} placeholder={t('options.argsExample')} spellCheck={false} onChange={(e) => setArgs(e.target.value)} />
          </label>
        ) : (
          <p className="hint">{t('options.noArgs', { store: storeName(game.store) })}</p>
        )}
        {support.env ? (
          <label className="field">
            {t('options.env')}
            <textarea
              rows={3}
              value={draft.env ?? ''}
              placeholder={t('options.envExample')}
              spellCheck={false}
              aria-describedby="env-hint"
              onChange={(e) => change({ env: e.target.value })}
            />
            <small id="env-hint">{t('options.envHint')}</small>
          </label>
        ) : (
          <p className="hint">
            {t('options.noEnv')}{draft.env && ` ${t('options.envRemoved')}`}
          </p>
        )}
        {program('before', t('options.before'), t('options.beforeHint'))}
        {program('after', t('options.after'), t('options.afterHint'))}
        {support.runAsAdmin ? (
          <label className="check">
            <input type="checkbox" checked={!!draft.runAsAdmin} onChange={(e) => change({ runAsAdmin: e.target.checked })} />
            {t('options.admin')}
          </label>
        ) : (
          <p className="hint">
            {t('options.noAdmin')}{draft.runAsAdmin && ` ${t('options.adminRemoved')}`}
          </p>
        )}
        {canSyncSaves(game) && (
          <label className="check">
            <input type="checkbox" checked={!!draft.autoSync} onChange={(e) => change({ autoSync: e.target.checked })} />
            {t('options.autoSync')}
          </label>
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={!!draft.autoBackupSaves}
            disabled={!canBackUp && !draft.autoBackupSaves}
            aria-describedby={canBackUp ? undefined : 'backup-hint'}
            onChange={(e) => change({ autoBackupSaves: e.target.checked })}
          />
          {t('options.autoBackup')}
        </label>
        {!canBackUp && <p id="backup-hint" className="hint">{t('options.autoBackupNeeds')}</p>}
        {error && <p className="notice" role="alert">{error}</p>}
        <div className="row end">
          <button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button>
          <button className="btn primary" disabled={saving}>{saving ? t('options.saving') : t('options.save')}</button>
        </div>
      </form>
    </Dialog>
  )
}
