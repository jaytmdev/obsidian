import { useRef, useState, type ReactNode } from 'react'
import type { Game } from '../../shared/types'
import { t } from './i18n'
import { Art, Dialog, errorText } from './ui'

const KINDS = ['cover', 'hero', 'logo'] as const

/** Lets the user choose a game's images. Each change is saved at once. */
export function ArtworkDialog({ game, onClose }: { game: Game; onClose: () => void }): ReactNode {
  const busy = useRef(false) // Buttons that were switched off meanwhile would lose the focus.
  // Errors are shown here because a message on the page would be behind this dialog.
  const [error, setError] = useState('')

  const work = async (action: () => Promise<void>): Promise<void> => {
    if (busy.current) return
    busy.current = true
    setError('')
    try {
      await action()
    } catch (err) {
      setError(errorText(err))
    }
    busy.current = false
  }
  const choose = (kind: (typeof KINDS)[number]): Promise<void> =>
    work(async () => {
      const file = await window.obsidian.pick('image')
      if (file) await window.obsidian.patchGame(game.id, { [kind]: file })
    })

  return (
    <Dialog title={t('art.title')} className="artwork" onClose={onClose}>
      <h2>{t('art.title')}</h2>
      {KINDS.map((kind) => {
        const label = t(`art.${kind}`)
        return (
          <div key={kind} className="row art-row" role="group" aria-label={label}>
            <Art className={`art-preview of-${kind}`} src={game[kind]} title={t('art.none')} />
            <div className="field grow">
              {label}
              <span className="row wrap">
                <button className="btn" onClick={() => void choose(kind)}>{t('art.choose')}</button>
                {game.custom.includes(kind) && (
                  <button
                    className="btn"
                    onClick={(e) => {
                      const other = e.currentTarget.previousElementSibling
                      void work(async () => {
                        await window.obsidian.patchGame(game.id, { [kind]: '' })
                        if (other instanceof HTMLElement) other.focus() // The button that was pressed is about to go.
                      })
                    }}
                  >
                    {t('art.reset')}
                  </button>
                )}
              </span>
            </div>
          </div>
        )
      })}
      {error && <p className="notice" role="alert">{error}</p>}
      <div className="row end">
        <button className="btn" onClick={onClose}>{t('common.close')}</button>
      </div>
    </Dialog>
  )
}
