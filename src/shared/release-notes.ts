/**
 * Release notes as data. They are written outside Obsidian, so nothing here makes HTML: what arrives is cut
 * down to plain Markdown text, and the page draws the few forms it knows with elements of its own.
 */

/** Longer notes are cut off here. The page gets them with every change of state. */
export const NOTES_MAX = 6000
/** Far more than real notes hold. */
const BLOCKS_MAX = 300
const LINK_MAX = 2000

export interface NoteSpan {
  text: string
  bold?: true
  italic?: true
  code?: true
  /** An https address that safeLink let through. */
  href?: string
}

export type NoteBlock =
  | { kind: 'heading'; level: 1 | 2 | 3; spans: NoteSpan[] }
  | { kind: 'paragraph'; spans: NoteSpan[] }
  | { kind: 'list'; ordered: boolean; items: NoteSpan[][] }

/** The address as the browser would be given it, or null unless it is a plain https one. */
export function safeLink(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > LINK_MAX || !/^https:\/\/[^/?#]/i.test(raw)) return null
  // Nothing that could hide where it leads, or end the address early wherever it is shown.
  if (/[\s<>"'`\\\p{Cc}\p{Cf}]/u.test(raw)) return null
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' && url.hostname && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', amp: '&' }

function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,6}));/gi, (whole, dec?: string, hex?: string, name?: string) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? whole
    const code = dec ? Number(dec) : parseInt(hex!, 16)
    return code > 0x1f && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : ''
  })
}

/** Where something begins that is never text to read: a comment, or an element such as a script. */
const UNSEEN = /<!--|<(script|style|template|iframe|object|embed|svg|math|head|title|noscript|textarea|select)\b/gi

/** Takes those out, up to where each one ends. One that never ends takes the rest with it. */
function dropUnseen(html: string): string {
  let out = ''
  let from = 0
  UNSEEN.lastIndex = 0
  for (let found = UNSEEN.exec(html); found; found = UNSEEN.exec(html)) {
    out += html.slice(from, found.index)
    const close = found[1] ? new RegExp(`</${found[1]}\\s*>`, 'gi') : /-->/g
    close.lastIndex = UNSEEN.lastIndex
    if (!close.exec(html)) return out
    from = UNSEEN.lastIndex = close.lastIndex
  }
  return out + html.slice(from)
}

/**
 * GitHub hands electron-updater a release's notes as HTML. This keeps their words and their shape,
 * as Markdown, and drops every tag. It is no HTML parser and doesn't need to be: its result is only ever text.
 * Line breaks stay, so Markdown that merely has a tag in it keeps its shape too.
 */
function htmlToText(html: string): string {
  const attribute = (tag: string, name: string): string =>
    decodeEntities(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag)?.slice(1).find((v) => v !== undefined) ?? '')
  return decodeEntities(
    dropUnseen(html)
      .replace(/<(https:\/\/[^\s<>]+)>/gi, '$1') // Markdown's own way to write out an address.
      .replace(/<h([1-6])\b[^<>]*>/gi, (_, level: string) => `\n\n${'#'.repeat(Math.min(Number(level), 3))} `)
      .replace(/<li\b[^<>]*>/gi, '\n- ')
      .replace(/<br\b[^<>]*>/gi, '\n')
      .replace(/<\/?(?:p|div|ul|ol|h[1-6]|blockquote|pre|table|tr|hr|section|details|summary)\b[^<>]*>/gi, '\n\n')
      .replace(/<\/?(?:strong|b)\b[^<>]*>/gi, '**')
      .replace(/<\/?(?:em|i)\b[^<>]*>/gi, '*')
      .replace(/<\/?code\b[^<>]*>/gi, '`')
      .replace(/<a\b[^<>]*>([^<]*)<\/a\s*>/gi, (tag, label: string) => {
        const href = safeLink(attribute(tag, 'href'))
        return href && label.trim() && !/[[\]()]/.test(label) ? `[${label.trim()}](${href})` : label
      })
      .replace(/<[^<>]*>/g, '')
  )
}

/** What looks like a tag. Markdown notes rarely have one, and then it was never meant to show. */
const TAG = /<\/?[a-z][^<>]*>|<!--/i

const toMarkdown = (text: string): string => (TAG.test(text) ? htmlToText(text) : text)

/** Marks that turn the direction of text around, which can make an address read as another one. */
const TURNS = /[\u202a-\u202e\u2066-\u2069]/g

function tidy(text: string): string {
  const lines = text
    .toWellFormed()
    .replace(/\r\n?/g, '\n')
    .replace(/[^\P{Cc}\n\t]/gu, '')
    .replace(TURNS, '')
    .split('\n')
    .map((line) => line.trimEnd())
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** Before anything looks at it, so that nothing works on more than a page could ever show. */
function first(text: string): string {
  if (text.length <= NOTES_MAX * 4) return text
  const kept = text.slice(0, NOTES_MAX * 4)
  const tag = kept.lastIndexOf('<')
  return tag > kept.lastIndexOf('>') ? kept.slice(0, tag) : kept // Not half a tag, which would show as text.
}

/**
 * The notes of a release as plain Markdown text, or undefined when there are none to show.
 * electron-updater gives a text, HTML, or one entry for each version; anything else is nothing.
 */
export function plainNotes(raw: unknown): string | undefined {
  let text: string
  if (typeof raw === 'string') text = toMarkdown(first(raw))
  else if (Array.isArray(raw)) {
    text = raw
      .slice(0, 50)
      .flatMap((entry: unknown) => {
        const { version, note } = (entry ?? {}) as { version?: unknown; note?: unknown }
        if (typeof note !== 'string' || !note.trim()) return []
        const name = typeof version === 'string' ? version.replace(/[^\w.+-]/g, '').slice(0, 40) : ''
        return [name ? `## ${name}\n\n${toMarkdown(first(note))}` : toMarkdown(first(note))]
      })
      .join('\n\n')
  } else return undefined
  const whole = tidy(text)
  if (whole.length <= NOTES_MAX) return whole || undefined
  const kept = whole.slice(0, NOTES_MAX)
  // At the end of a line when there is one not far back, so that no word or link is left in half.
  const end = kept.lastIndexOf('\n')
  return `${(end > NOTES_MAX / 2 ? kept.slice(0, end) : kept).trimEnd()}\n\n…`
}

/** Every address the notes link to, as the page would ask to open them. */
export function noteLinks(text: string): string[] {
  const spans = parseNotes(text).flatMap((block) => (block.kind === 'list' ? block.items.flat() : block.spans))
  return [...new Set(spans.flatMap((span) => (span.href ? [span.href] : [])))]
}

type Style = Pick<NoteSpan, 'bold' | 'italic'>

const isWord = (char: string | undefined): boolean => !!char && /[\p{L}\p{N}]/u.test(char)

/** Where the address of a link ends: at the bracket that closes it, which isn't one of its own. -1 when none does. */
function addressEnd(text: string, from: number): number {
  let inside = 0
  for (let i = from; i < text.length && i - from <= LINK_MAX; i++) {
    if (text[i] === '(') inside++
    else if (text[i] === ')' && inside-- === 0) return i
  }
  return -1
}

/** The bold, italic, code and links inside one line. Whatever it doesn't know stays as it is written. */
function inline(text: string, style: Style = {}, depth = 0): NoteSpan[] {
  const spans: NoteSpan[] = []
  let plain = ''
  /** Marks that have no second half further on. Looking again for each one would take too long in a long text. */
  const unclosed = new Set<string>()
  const closing = (mark: string, from: number): number => {
    if (unclosed.has(mark)) return -1
    const at = text.indexOf(mark, from)
    if (at < 0) unclosed.add(mark)
    return at
  }
  const add = (span: NoteSpan): void => {
    if (plain) spans.push({ text: plain, ...style })
    plain = ''
    spans.push(span)
  }
  let i = 0
  while (i < text.length) {
    const char = text[i]!
    if (char === '\\' && /[\\`*_[\]()#+\-.!>]/.test(text[i + 1] ?? '')) {
      plain += text[i + 1]
      i += 2
      continue
    }
    if (char === '`') {
      const end = closing('`', i + 1)
      if (end > i + 1) {
        add({ text: text.slice(i + 1, end), ...style, code: true })
        i = end + 1
        continue
      }
    }
    if ((char === '*' || char === '_') && depth < 3) {
      const mark = text[i + 1] === char ? char + char : char
      // An underscore inside a word is part of a name, such as save_path.
      const opens = !/\s/.test(text[i + mark.length] ?? ' ') && (char === '*' || !isWord(text[i - 1]))
      const end = opens ? closing(mark, i + mark.length + 1) : -1
      if (end > 0 && !/\s/.test(text[end - 1]!) && (char === '*' || !isWord(text[end + mark.length]))) {
        const inner = inline(text.slice(i + mark.length, end), { ...style, ...(mark.length === 2 ? { bold: true } : { italic: true }) }, depth + 1)
        if (plain) spans.push({ text: plain, ...style })
        plain = ''
        spans.push(...inner)
        i = end + mark.length
        continue
      }
      plain += mark
      i += mark.length
      continue
    }
    if (char === '[' || (char === '!' && text[i + 1] === '[')) {
      const start = char === '!' ? i + 1 : i
      const mid = closing('](', start + 1)
      const end = mid < 0 ? -1 : addressEnd(text, mid + 2)
      const label = end < 0 ? '' : text.slice(start + 1, mid)
      if (label && !label.includes('[')) {
        // A picture, or a link to anywhere but an https address, is only its words. A title after the address is left out.
        const href = char === '!' ? null : safeLink(text.slice(mid + 2, end).trim().split(/\s/)[0])
        if (href) add({ text: label.replace(/[*_`]/g, ''), ...style, href })
        else plain += label
        i = end + 1
        continue
      }
    }
    if (char === 'h' && !isWord(text[i - 1]) && text.startsWith('https://', i)) {
      const written = /^https:\/\/[^\s<>()[\]"'`]+/.exec(text.slice(i, i + LINK_MAX))?.[0].replace(/[.,;:!?*_]+$/, '') ?? ''
      const href = safeLink(written)
      if (href) {
        add({ text: written, ...style, href })
        i += written.length
        continue
      }
    }
    plain += char
    i++
  }
  if (plain) spans.push({ text: plain, ...style })
  return spans
}

const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/
const BULLET = /^\s*[-*+](?:\s+(.*))?$/
const NUMBERED = /^\s*\d{1,9}[.)](?:\s+(.*))?$/
const FENCE = /^\s*(?:```|~~~)/

/**
 * Notes as headings, paragraphs and lists. Anything else Markdown can do is left as the text it is,
 * and nothing in the result is ever HTML.
 */
export function parseNotes(text: string): NoteBlock[] {
  const blocks: NoteBlock[] = []
  /** Lines of the paragraph or list item that is being read. */
  let open: string[] | null = null
  let list: { ordered: boolean; items: string[][] } | null = null
  /** An empty line came after the last item. Another item carries the list on; anything else ends it. */
  let gap = false
  const close = (): void => {
    if (list) {
      const items = list.items.map((lines) => inline(lines.filter(Boolean).join(' '))).filter((spans) => spans.length)
      if (items.length) blocks.push({ kind: 'list', ordered: list.ordered, items })
    } else if (open) blocks.push({ kind: 'paragraph', spans: inline(open.join(' ')) })
    open = null
    list = null
    gap = false
  }
  let fenced = false
  for (const raw of text.slice(0, NOTES_MAX * 2).split(/\r\n?|\n/)) {
    if (blocks.length >= BLOCKS_MAX) break
    if (FENCE.test(raw)) {
      close()
      fenced = !fenced
      continue
    }
    if (fenced) {
      if (raw.trim()) blocks.push({ kind: 'paragraph', spans: [{ text: raw, code: true }] })
      continue
    }
    const line = raw.replace(/^\s{0,3}>\s?/, '') // A quote reads the same without its mark.
    if (!line.trim()) {
      if (!list) close()
      else {
        gap = true
        if (open?.join('')) open = null // An item that is still empty has its text on a later line.
      }
      continue
    }
    if (RULE.test(line)) {
      close()
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      close()
      if (heading[2]) blocks.push({ kind: 'heading', level: Math.min(heading[1]!.length, 3) as 1 | 2 | 3, spans: inline(heading[2]) })
      continue
    }
    const bullet = BULLET.exec(line)
    const item = bullet ?? NUMBERED.exec(line)
    if (item) {
      if (!list || list.ordered !== !bullet) {
        close()
        list = { ordered: !bullet, items: [] }
      }
      gap = false
      open = [(item[1] ?? '').replace(/^\[[ x]\]\s+/i, '')] // A task's box says nothing in notes.
      list.items.push(open)
      continue
    }
    if (list && gap && !open) close()
    gap = false
    // A line that goes on from the one before it.
    if (open) open.push(line.trim())
    else open = [line.trim()]
  }
  close()
  return blocks.slice(0, BLOCKS_MAX)
}
