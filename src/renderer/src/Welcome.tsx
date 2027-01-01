import { useEffect, useRef, useState, type ReactNode } from 'react'
import { STORE_NAMES, type AppState, type Settings, type StoreId } from '../../shared/types'
import { rich, storeName, t } from './i18n'
import { LanguageChoice, ThemeChoice } from './Look'
import { Dialog, errorText } from './ui'

interface Props {
  state: AppState
  onClose: () => void
  onAccounts: () => void
  onImport: () => void
}

const TITLES = ['welcome.look', 'welcome.folders', 'welcome.found'] as const

/** Shown once, to a new user. Everything in it can be skipped and is in Settings too. */
export function Welcome({ state, onClose, onAccounts, onImport }: Props): ReactNode {
  const { settings } = state
  const [step, setStep] = useState(0)
  /** Shown in here, as a message on the page would be behind the dialog. */
  const [problem, setProblem] = useState('')
  const next = useRef<HTMLButtonElement>(null)
  const last = step === TITLES.length - 1
  // In a small window the buttons are below the fold, and a new step starts at its top.
  useEffect(() => void next.current?.closest('dialog')?.scrollTo(0, 0), [step])

  const set = (patch: Partial<Settings>): void => {
    setProblem('')
    window.obsidian.updateSettings(patch).catch((err: unknown) => setProblem(errorText(err)))
  }
  const pick = (key: 'installDir' | 'saveBackupDir'): void =>
    void window.obsidian.pick('folder').then((folder) => folder && set({ [key]: folder }), (err: unknown) => setProblem(errorText(err)))
  const back = (): void => {
    setStep(step - 1)
    if (step === 1) next.current?.focus() // The button that was pressed can't be used on the first step.
  }

  return (
    <Dialog title={t('welcome.title')} className="welcome" onClose={onClose}>
      <div>
        <h1>{t('welcome.title')}</h1>
        <p className="lede" aria-live="polite">{t(TITLES[step]!)}</p>
      </div>
      {step === 0 && (
        <>
          <LanguageChoice state={state} set={set} />
          <ThemeChoice theme={settings.theme} set={set} builtIn />
        </>
      )}
      {step === 1 && (
        <>
          <section className="part">
            <h2>{t('settings.installFolder')}</h2>
            <p>{rich('settings.installFolderHint', { folder: <code>{settings.installDir}</code> })}</p>
            <button className="btn" onClick={() => pick('installDir')}>{t('settings.changeFolder')}</button>
          </section>
          <section className="part">
            <h2>{t('settings.saveBackup')} <small>{t('common.optional')}</small></h2>
            <p>{settings.saveBackupDir ? rich('settings.saveBackupHint', { folder: <code>{settings.saveBackupDir}</code> }) : t('settings.noBackupFolder')}</p>
            <div className="row wrap">
              <button className="btn" onClick={() => pick('saveBackupDir')}>{t('settings.changeBackupFolder')}</button>
              {settings.saveBackupDir && <button className="btn" onClick={() => set({ saveBackupDir: '' })}>{t('settings.disableBackup')}</button>}
            </div>
          </section>
        </>
      )}
      {last && <Found state={state} onAccounts={onAccounts} onImport={onImport} />}
      {problem && <p className="notice" role="alert">{problem}</p>}
      <div className="row wrap end">
        <button className="btn welcome-skip" onClick={onClose}>{t('welcome.skip')}</button>
        <button className="btn" disabled={step === 0} onClick={back}>{t('welcome.back')}</button>
        <button ref={next} className="btn primary" onClick={() => (last ? onClose() : setStep(step + 1))}>{last ? t('welcome.finish') : t('welcome.next')}</button>
      </div>
    </Dialog>
  )
}

function Found({ state, onAccounts, onImport }: Pick<Props, 'state' | 'onAccounts' | 'onImport'>): ReactNode {
  const stores = (Object.keys(STORE_NAMES) as StoreId[])
    .map((id) => ({ id, count: state.games.filter((g) => g.store === id).length }))
    .filter((s) => s.count > 0)
  return (
    <>
      <div role="status">
        {state.games.length > 0 && <p>{t('welcome.foundCount', { count: state.games.length })}</p>}
        {state.scanning ? <p className="hint">{t('welcome.looking')}</p> : !state.games.length && <p>{t('welcome.nothing')}</p>}
      </div>
      {stores.length > 0 && (
        <dl className="facts">
          {stores.map(({ id, count }) => <div key={id}><dt>{storeName(id)}</dt><dd>{t('accounts.gameCount', { count })}</dd></div>)}
        </dl>
      )}
      <div className="row wrap">
        <button className="btn" onClick={onAccounts}>{t('welcome.accounts')}</button>
        <button className="btn" onClick={onImport}>{t('import.title')}</button>
      </div>
      <p className="hint">{rich('welcome.tips', { keys: <kbd>{t('common.quickLaunchKeys')}</kbd> })}</p>
    </>
  )
}
