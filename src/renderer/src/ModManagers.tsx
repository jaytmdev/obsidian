import { useEffect, useId, useState, type ReactNode } from 'react'
import type { ModManagers as Found } from '../../shared/mods'
import { t } from './i18n'
import { useAttempt } from './ui'

/** The managers of a game, each with a way to the page of its makers. */
export function ManagerList({ found, onOpen }: { found: Found; onOpen: (id: string) => void }): ReactNode {
  const title = useId()
  return (
    <>
      <h3 id={title}>{t('mods.managers.title')}</h3>
      <p className="hint">{t('mods.managers.hint')}</p>
      <ul className="mods managers" aria-labelledby={title}>
        {found.managers.map((m) => (
          <li key={m.id}>
            <span>
              {m.name}
              <small>{t('mods.managers.by', { maker: m.maker })}{m.openSource && ` · ${t('mods.managers.openSource')}`}</small>
              <small>{t(`mods.managers.${m.kind}`)}</small>
            </span>
            <button className="btn small" aria-label={`${t('mods.managers.open')}: ${m.name}`} onClick={() => onOpen(m.id)}>{t('mods.managers.open')}</button>
          </li>
        ))}
      </ul>
      {found.offline && <p className="warn">{t('mods.managers.offline')}</p>}
      <p className="hint">{t('mods.managers.oneOnly')}</p>
    </>
  )
}

/** Nothing at all for a game without one. */
export function ModManagers({ gameId, unsupported }: { gameId: string; unsupported: boolean }): ReactNode {
  const attempt = useAttempt()
  const [found, setFound] = useState<Found | null>(null)
  useEffect(() => {
    let current = true
    window.obsidian.modManagers(gameId, unsupported).then((list) => current && setFound(list), () => {})
    return () => { current = false }
  }, [gameId, unsupported])
  if (!found?.managers.length) return null
  return <ManagerList found={found} onOpen={(id) => void attempt(() => window.obsidian.openModManager(gameId, id))} />
}
