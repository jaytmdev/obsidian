import { useEffect, useRef, useState, type ReactNode } from 'react'
import { STORE_NAMES, type ShopId, type ViewBounds } from '../../shared/types'
import { Icon } from './Icon'
import { t } from './i18n'
import { errorText, useAttempt } from './ui'
import { shopBounds } from './view'

const SHOPS: ShopId[] = ['epic', 'gog', 'amazon', 'steam']

interface Props {
  shop: ShopId
  onShop: (shop: ShopId) => void
  /** Something is open over the page. The shop would hide it, so it steps aside. */
  covered: boolean
}

/**
 * The shop itself is a separate web page that the main process draws on top of this one,
 * so this only keeps an area free for it and says where that area is.
 */
export function ShopPage({ shop, onShop, covered }: Props): ReactNode {
  const attempt = useAttempt()
  const area = useRef<HTMLDivElement>(null)
  const [error, setError] = useState('')
  const [tries, setTries] = useState(0)

  useEffect(() => {
    const el = area.current
    if (covered || !el) return
    let current = true
    let opened = false
    let sent: ViewBounds | null = null
    setError('')

    const place = (): void => {
      const bounds = shopBounds(el.getBoundingClientRect())
      if (!bounds || (sent && (Object.keys(bounds) as (keyof ViewBounds)[]).every((k) => bounds[k] === sent![k]))) return
      sent = bounds
      if (opened) return void window.obsidian.moveShop(bounds).catch(() => {}) // The next change of size tries again.
      opened = true
      window.obsidian.openShop(shop, bounds).catch((err: unknown) => {
        if (!current) return
        setError(errorText(err))
        void window.obsidian.closeShop().catch(() => {}) // Or it would cover the message.
      })
    }
    const observer = new ResizeObserver(place) // Also calls back once at the start.
    observer.observe(el)
    // A change of text size or full screen can leave the same figures here that now mean another place in the window.
    const again = (): void => {
      sent = null
      place()
    }
    window.addEventListener('resize', again)
    return () => {
      current = false
      observer.disconnect()
      window.removeEventListener('resize', again)
      if (opened) void window.obsidian.closeShop().catch(() => {})
    }
  }, [shop, covered, tries])

  const button = (action: 'back' | 'forward' | 'reload' | 'home', icon: ReactNode, label: string): ReactNode => (
    <button className="btn icon" aria-label={label} title={label} disabled={!!error} onClick={() => void attempt(() => window.obsidian.shopNavigate(action))}>
      {icon}
    </button>
  )

  return (
    <div className="shop">
      <header>
        <h1>{t('shop.title')}</h1>
        <div className="chips" role="tablist" aria-label={t('shop.store')}>
          {SHOPS.map((s) => (
            <button key={s} id={`shop-${s}`} className="chip" role="tab" aria-selected={s === shop} aria-controls="shop-area" onClick={() => onShop(s)}>
              {STORE_NAMES[s]}
            </button>
          ))}
        </div>
        <div className="row" role="group" aria-label={t('shop.page')}>
          {button('back', <Icon name="back" />, t('shop.back'))}
          {button('forward', <Icon name="forward" />, t('shop.forward'))}
          {button('reload', <Icon name="refresh" />, t('shop.reload'))}
          {button('home', <Icon name="home" />, t('shop.home'))}
        </div>
      </header>
      <p className="hint">{t('shop.separate')}</p>
      <div ref={area} id="shop-area" className="shop-area" role="tabpanel" aria-labelledby={`shop-${shop}`}>
        {error ? (
          <div role="alert">
            <p>{t('shop.failed', { store: STORE_NAMES[shop], error })}</p>
            <button className="btn" onClick={() => setTries(tries + 1)}>{t('common.tryAgain')}</button>
          </div>
        ) : (
          <p>{covered ? t('shop.covered') : t('shop.opening', { store: STORE_NAMES[shop] })}</p>
        )}
      </div>
    </div>
  )
}
