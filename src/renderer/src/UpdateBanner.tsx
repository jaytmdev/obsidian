import { CircleArrowUp } from 'lucide-react'
import type { ReactNode } from 'react'
import { t } from './i18n'
import { useAttempt } from './ui'

interface Props {
  version: string
  /** What keeps Obsidian from restarting now, if anything. */
  block: 'game' | 'job' | null
  /** Left out when the release said nothing about itself. */
  onNotes?: () => void
  onLater: () => void
}

/**
 * A new version of Obsidian has been downloaded. This sits in a row of its own above the page
 * and never floats over it, as a shop is drawn over the page and would cover it.
 */
export function UpdateBanner({ version, block, onNotes, onLater }: Props): ReactNode {
  const attempt = useAttempt()
  return (
    <section className="update-banner" aria-label={t('banner.label')}>
      <CircleArrowUp aria-hidden />
      <p className="grow">
        <strong>{t('banner.ready', { version })}</strong>
        {block && <span id="update-banner-wait" className="hint">{t(block === 'game' ? 'banner.waitGame' : 'banner.waitJob')}</span>}
      </p>
      <div className="row">
        {onNotes && <button className="btn small" onClick={onNotes}>{t('banner.notes')}</button>}
        <button className="btn small" onClick={onLater}>{t('banner.later')}</button>
        <button
          className="btn small primary"
          disabled={!!block}
          aria-describedby={block ? 'update-banner-wait' : undefined}
          onClick={() => void attempt(() => window.obsidian.installUpdate())}
        >
          {t('update.restart')}
        </button>
      </div>
    </section>
  )
}
