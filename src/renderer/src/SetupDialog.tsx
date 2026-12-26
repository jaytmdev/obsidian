import type { ReactNode } from 'react'
import type { Game } from '../../shared/types'
import { t } from './i18n'
import { Dialog } from './ui'

export function SetupDialog(props: {
  game: Game
  onRun: () => void
  onPlay: () => void
  onClose: () => void
}): ReactNode {
  const { game, onRun, onPlay, onClose } = props
  const then = (action: () => void) => () => {
    onClose()
    action()
  }
  const title = t('setup.title', { title: game.title })
  return (
    <Dialog title={title} onClose={onClose}>
      <h2>{title}</h2>
      <p>{game.setupPending ? t('setup.first') : t('setup.again')}</p>
      <ul className="steps">{game.setupSteps?.map((s) => <li key={s}>{s}</li>)}</ul>
      <p className="hint">{t('setup.explain')}</p>
      <div className="row end wrap">
        <button className="btn" onClick={onClose}>{t('common.cancel')}</button>
        {game.setupPending && <button className="btn" onClick={then(onPlay)}>{t('setup.skip')}</button>}
        <button className="btn primary" autoFocus onClick={then(onRun)}>{t('setup.run')}</button>
      </div>
    </Dialog>
  )
}
