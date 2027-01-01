import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { FILTER_TEXT_MAX } from '../../shared/library-view'
import type { LogEntry } from '../../shared/types'
import {
  atEnd, clear, clock, copyText, DRAWN_STEP, EMPTY_LOG, filterEntries, LEVEL_CHOICES, LEVEL_WORDS, newest, receive, setPaused,
  type ConsoleFilter, type LevelChoice
} from './console-view'
import { copy } from './ErrorBoundary'
import { formatDateTime, t } from './i18n'
import { Icon } from './Icon'
import { PageHeader } from './kit'
import { Confirm, useAttempt, useNotice } from './ui'

const LEVEL_TEXTS = { all: 'console.all', warn: 'console.warnings', error: 'console.errors' } as const satisfies Record<LevelChoice, string>

/** One line of the log. A line never changes, so a new batch only draws what it brought. */
const Line = memo(function Line({ entry }: { entry: LogEntry }): ReactNode {
  return (
    <div className="console-line" data-level={entry.level}>
      <time dateTime={new Date(entry.time).toISOString()} title={formatDateTime(entry.time)}>{clock(entry.time)}</time>
      {/* The word the log file uses, so a line reads the same here, in the file and in a copy. */}
      <b>{LEVEL_WORDS[entry.level]}</b>
      <span>{entry.text}</span>
    </div>
  )
})

/**
 * What Obsidian has been doing, line by line, newest at the bottom. The page itself scrolls, so the
 * keys and the gamepad's right stick move through it as they do everywhere else.
 */
export function ConsolePage({ onBack }: { onBack: () => void }): ReactNode {
  const attempt = useAttempt()
  const notice = useNotice()
  const [log, setLog] = useState(EMPTY_LOG)
  const [filter, setFilter] = useState<ConsoleFilter>({ level: 'all', text: '' })
  const [drawnMax, setDrawnMax] = useState(DRAWN_STEP)
  /** What a problem report holds is said before it is made. */
  const [reporting, setReporting] = useState<'asking' | 'saving' | null>(null)
  const lines = useRef<HTMLDivElement>(null)
  /** Whether new lines keep the end in view. Not once the user has scrolled up to read. */
  const following = useRef(true)

  useEffect(() => {
    let gone = false
    // Lines that come before the answer wait for it. Taken first, they would make everything older look as if it had been shown.
    let early: LogEntry[] | null = []
    const off = window.obsidian.onLog((entries) => {
      if (early) early.push(...entries)
      else setLog((l) => receive(l, entries))
    })
    void attempt(async () => {
      try {
        const kept = await window.obsidian.getLog()
        if (!gone) setLog((l) => receive(l, kept))
      } finally {
        const waited = early ?? []
        early = null
        if (!gone) setLog((l) => receive(l, waited))
      }
    })
    return () => {
      gone = true
      off()
    }
  }, [attempt])

  const matching = useMemo(() => filterEntries(log.shown, filter), [log.shown, filter])
  const { drawn, older } = useMemo(() => newest(matching, drawnMax), [matching, drawnMax])

  useEffect(() => {
    const page = lines.current?.closest('main')
    if (!page) return
    const onScroll = (): void => {
      following.current = atEnd(page)
    }
    page.addEventListener('scroll', onScroll, { passive: true })
    return () => page.removeEventListener('scroll', onScroll)
  }, [])
  // Before the new lines are painted, so the end never slips out of view and back.
  useLayoutEffect(() => {
    const page = lines.current?.closest('main')
    if (page && following.current) page.scrollTop = page.scrollHeight
  }, [drawn])

  const saveReport = async (): Promise<void> => {
    setReporting('saving')
    await attempt(async () => {
      if (await window.obsidian.saveProblemReport()) notice(t('report.saved'))
    })
    setReporting(null)
  }
  const copyShown = (): void => {
    copy(copyText(drawn))
    notice(t('console.copied', { count: drawn.length }))
  }
  const emptyText = !log.shown.length ? t('console.empty') : !matching.length ? t('console.noMatch') : null

  return (
    <div className="page console">
      <PageHeader title={t('console.title')} about={t('console.hint')} />
      <div className="console-bar">
        <button className="btn" autoFocus onClick={onBack}><Icon name="back" /> {t('shop.back')}</button>
        <div className="chips" role="group" aria-label={t('console.levels')}>
          {LEVEL_CHOICES.map((level) => (
            <button key={level} className="chip" aria-pressed={filter.level === level} onClick={() => setFilter({ ...filter, level })}>{t(LEVEL_TEXTS[level])}</button>
          ))}
        </div>
        <label className="search">
          <Icon name="search" />
          <input
            type="search"
            placeholder={t('console.filter')}
            aria-label={t('console.filter')}
            maxLength={FILTER_TEXT_MAX}
            value={filter.text}
            onChange={(e) => setFilter({ ...filter, text: e.target.value })}
            onKeyDown={(e) => {
              // The first Escape only empties the box. The next one leaves the console.
              if (e.key !== 'Escape' || !filter.text) return
              e.preventDefault()
              e.stopPropagation()
              setFilter({ ...filter, text: '' })
            }}
          />
        </label>
        <button className="btn" onClick={() => setLog((l) => setPaused(l, !l.paused))}>
          {!log.paused ? t('task.pause') : log.held.length ? t('console.resumeNew', { count: log.held.length }) : t('task.resume')}
        </button>
        <button className="btn" disabled={!log.shown.length && !log.held.length} onClick={() => { setLog(clear); setDrawnMax(DRAWN_STEP) }}>{t('console.clear')}</button>
        <button className="btn" disabled={!drawn.length} onClick={copyShown}>{t('console.copy')}</button>
        <button className="btn" onClick={() => void attempt(() => window.obsidian.openLogs())}>{t('settings.openLogs')}</button>
        <button className="btn" disabled={reporting === 'saving'} onClick={() => setReporting('asking')}>{t(reporting === 'saving' ? 'report.saving' : 'report.save')}</button>
        <small>{t('console.count', { count: matching.length })}</small>
      </div>
      {older > 0 && (
        <div className="row wrap">
          <p className="hint">{t('console.older', { count: older })}</p>
          <button className="btn small" onClick={() => setDrawnMax((max) => max + DRAWN_STEP)}>{t('console.showOlder')}</button>
        </div>
      )}
      {/* Not read out as it grows: lines come at any moment, and would talk over whatever else is going on. */}
      <div ref={lines} className="console-log" role="log" aria-live="off" aria-label={t('console.title')}>
        {drawn.map((entry) => <Line key={entry.id} entry={entry} />)}
      </div>
      {emptyText && <p className="hint">{emptyText}</p>}
      {reporting === 'asking' && (
        <Confirm title={t('report.title')} body={t('report.body')} action={t('report.choose')} safe onConfirm={() => void saveReport()} onClose={() => setReporting((r) => (r === 'asking' ? null : r))} />
      )}
    </div>
  )
}
