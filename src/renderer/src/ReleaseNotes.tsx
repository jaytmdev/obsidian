import { useMemo, useState, type ReactNode } from 'react'
import { parseNotes, type NoteSpan } from '../../shared/release-notes'
import { t } from './i18n'
import { Dialog, errorText } from './ui'

/**
 * Release notes, drawn from what the parser made of them. Their text is only ever text here:
 * nothing is handed to the browser as HTML, and a link is a button that asks Obsidian to open it.
 */
export function ReleaseNotes({ text, onLink }: { text: string; onLink: (href: string) => void }): ReactNode {
  const blocks = useMemo(() => parseNotes(text), [text])
  const span = ({ text: words, bold, italic, code, href }: NoteSpan, key: number): ReactNode => {
    let drawn: ReactNode = words
    if (code) drawn = <code>{drawn}</code>
    if (italic) drawn = <em>{drawn}</em>
    if (bold) drawn = <strong>{drawn}</strong>
    // A button, so that the arrow keys and a gamepad reach it like everything else.
    if (href) return <button key={key} className="link inline" title={href} onClick={() => onLink(href)}>{drawn}</button>
    return <span key={key}>{drawn}</span>
  }
  return (
    <div className="release-notes">
      {blocks.map((block, i) => {
        if (block.kind === 'list') {
          const items = block.items.map((item, n) => <li key={n}>{item.map(span)}</li>)
          return block.ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>
        }
        if (block.kind === 'paragraph') return <p key={i}>{block.spans.map(span)}</p>
        // The dialog's own title is the heading above these.
        return block.level === 3 ? <h4 key={i}>{block.spans.map(span)}</h4> : <h3 key={i}>{block.spans.map(span)}</h3>
      })}
    </div>
  )
}

/** What is new in a version: the one that is ready to install, or the one that is running. */
export function WhatsNew({ version, notes, onClose }: { version: string; notes: string; onClose: () => void }): ReactNode {
  /** Shown in here, as a message on the page would be behind the dialog. */
  const [problem, setProblem] = useState('')
  const open = (href: string): void => {
    setProblem('')
    window.obsidian.openNotesLink(href).catch((err: unknown) => setProblem(errorText(err)))
  }
  return (
    <Dialog title={t('banner.notesTitle', { version })} className="whats-new" onClose={onClose}>
      {/* The button comes first, as opening the dialog scrolls to what gets the focus. */}
      <div className="row">
        <h2 className="grow">{t('banner.notesTitle', { version })}</h2>
        <button className="btn" autoFocus onClick={onClose}>{t('common.close')}</button>
      </div>
      <ReleaseNotes text={notes} onLink={open} />
      {problem && <p role="alert" className="bad">{problem}</p>}
    </Dialog>
  )
}
