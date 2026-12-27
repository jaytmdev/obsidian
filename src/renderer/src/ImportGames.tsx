import { useState, type ReactNode } from 'react'
import type { ScanCandidate } from '../../shared/types'
import { t } from './i18n'
import { Dialog, errorText } from './ui'

interface Props {
  onClose: () => void
  onImported: (count: number) => void
}

export function ImportGames({ onClose, onImported }: Props): ReactNode {
  const [candidates, setCandidates] = useState<ScanCandidate[]>([])
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [titles, setTitles] = useState<Map<number, string>>(new Map())
  const [exes, setExes] = useState<Map<number, string>>(new Map())
  const [scanning, setScanning] = useState(false)
  const [importing, setImporting] = useState(false)
  const [scanned, setScanned] = useState(false)
  const [error, setError] = useState('')

  const pickAndScan = async (): Promise<void> => {
    setError('')
    try {
      const picked = await window.obsidian.pick('folder')
      if (!picked) return
      setScanning(true)
      setScanned(false)
      setCandidates([])
      setSelected(new Set())
      setTitles(new Map())
      setExes(new Map())
      try {
        const found = await window.obsidian.scanFolder(picked)
        setCandidates(found)
        setSelected(new Set(found.flatMap((c, i) => (c.alreadyIn ? [] : [i]))))
        setScanned(true)
      } finally {
        setScanning(false)
      }
    } catch (err) {
      setScanning(false)
      setError(errorText(err))
    }
  }

  /** Adding a program a second time does nothing. A folder that is part of a game may still hold another one. */
  const selectable = candidates.flatMap((c, i) => (c.alreadyIn === 'exe' ? [] : [i]))
  const allSelected = selected.size === selectable.length

  const toggleAll = (): void => {
    setSelected(allSelected ? new Set() : new Set(selectable))
  }

  const toggle = (i: number): void => {
    const next = new Set(selected)
    if (next.has(i)) next.delete(i)
    else next.add(i)
    setSelected(next)
  }

  const setTitle = (i: number, value: string): void => {
    const next = new Map(titles)
    next.set(i, value)
    setTitles(next)
  }

  const setExe = (i: number, value: string): void => {
    const next = new Map(exes)
    next.set(i, value)
    setExes(next)
  }

  const fileName = (path: string): string => path.split('\\').at(-1) ?? path

  const submit = async (): Promise<void> => {
    setImporting(true)
    setError('')
    try {
      const games = candidates
        .map((c, i) => ({ c, i }))
        .filter(({ i }) => selected.has(i))
        .map(({ c, i }) => ({
          title: titles.get(i) ?? c.title,
          exe: exes.get(i) ?? c.exe,
        }))
      onImported((await window.obsidian.importGames(games)).length)
    } catch (err) {
      setError(errorText(err))
      setImporting(false)
    }
  }

  return (
    <Dialog title={t('import.title')} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <h2>{t('import.title')}</h2>
        <p>{t('import.hint')}</p>

        {!scanned && !scanning && (
          <div className="row">
            <button type="button" className="btn primary" onClick={() => void pickAndScan()}>{t('import.chooseFolder')}</button>
          </div>
        )}

        {/* Always there, as screen readers only read out changes to something they already know. */}
        <p role="status">
          {scanning ? t('import.scanning')
          : !scanned ? ''
          : candidates.length ? t('import.found', { count: candidates.length })
          : t('import.none')}
        </p>

        {scanned && candidates.length === 0 && (
          <div className="row">
            <button type="button" className="btn" onClick={() => void pickAndScan()}>{t('import.chooseFolder')}</button>
          </div>
        )}

        {scanned && candidates.length > 0 && (
          <ul style={{ maxHeight: 400, overflowY: 'auto', listStyle: 'none', padding: 0, margin: 0 }}>
            {candidates.map((c, i) => (
              <li key={i} style={{ marginBottom: 8 }}>
                <label className="row" style={{ alignItems: 'center', gap: 8 }}>
                  <input type="checkbox" style={{ flex: 'none' }} checked={selected.has(i)} disabled={c.alreadyIn === 'exe'} aria-label={titles.get(i) ?? c.title} onChange={() => toggle(i)} />
                  <span style={{ flex: 1 }}>
                    <input
                      className="field"
                      style={{ width: '100%' }}
                      value={titles.get(i) ?? c.title}
                      required={selected.has(i)}
                      onChange={(e) => setTitle(i, e.target.value)}
                    />
                    {c.alreadyIn && <small style={{ display: 'block' }}><b>{t('import.alreadyIn')}</b></small>}
                    <small className="clip" style={{ display: 'block' }}>
                      {t('import.exe')}: {fileName(exes.get(i) ?? c.exe)}
                    </small>
                    {c.otherExes.length > 0 && (
                      <select
                        className="btn small"
                        value={exes.get(i) ?? c.exe}
                        onChange={(e) => setExe(i, e.target.value)}
                        aria-label={t('import.changeExe')}
                      >
                        <option value={c.exe}>{fileName(c.exe)}</option>
                        {c.otherExes.map((alt) => (
                          <option key={alt} value={alt}>{fileName(alt)}</option>
                        ))}
                      </select>
                    )}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}

        {error && <p className="notice" role="alert">{error}</p>}

        <div className="row end">
          {scanned && candidates.length > 0 && (
            <button type="button" className="btn" disabled={!selectable.length} onClick={toggleAll}>
              {allSelected && selectable.length ? t('import.deselectAll') : t('import.selectAll')}
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button>
          {scanned && candidates.length > 0 && (
            <button className="btn primary" disabled={importing || selected.size === 0}>
              {importing ? t('import.submitting') : t('import.submit')}
            </button>
          )}
        </div>
      </form>
    </Dialog>
  )
}
