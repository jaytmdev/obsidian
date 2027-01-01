import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ReleaseNotes } from '../src/renderer/src/ReleaseNotes'
import { cutRelease, notesFor, notesSince } from '../src/shared/changelog'
import { noteLinks, NOTES_MAX, parseNotes, plainNotes, safeLink, type NoteBlock, type NoteSpan } from '../src/shared/release-notes'

const spans = (text: string): NoteSpan[] => {
  const [block] = parseNotes(text)
  return block?.kind === 'paragraph' ? block.spans : []
}
const words = (blocks: NoteBlock[]): string =>
  blocks.flatMap((b) => (b.kind === 'list' ? b.items.flat() : b.spans)).map((s) => s.text).join('')
const draw = (text: string): string => renderToStaticMarkup(createElement(ReleaseNotes, { text, onLink: () => {} }))

describe('links in notes', () => {
  it('are https addresses and nothing else', () => {
    expect(safeLink('https://example.com/a?b=1#c')).toBe('https://example.com/a?b=1#c')
    expect(safeLink('HTTPS://Example.com')).toBe('https://example.com/')
    const refused = [
      'http://example.com', 'javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>alert(1)</script>', 'file:///C:/Windows/notepad.exe',
      'steam://run/1', 'ms-settings:privacy', '//example.com', '/releases', 'example.com', ' https://example.com', 'https://example.com/a b',
      'https://user:secret@example.com', 'https://user@example.com', 'https://', 'https:///nowhere', 'https://example.com/\u202egnp.exe',
      'https://example.com/"onmouseover="x', 'https://example.com/<b>', 'https://exa\u0000mple.com', 'https:\\\\example.com', `https://example.com/${'a'.repeat(3000)}`,
      '', null, undefined, 7, {}, ['https://example.com']
    ]
    expect(refused.filter((link) => safeLink(link) !== null)).toEqual([])
  })

  it('are listed once each, as they would be opened', () => {
    const notes = 'See [one](https://example.com/one), https://example.com/two. and [one again](https://example.com/one).\n\n- [bad](javascript:alert(1)) [worse](http://example.com)'
    expect(noteLinks(notes)).toEqual(['https://example.com/one', 'https://example.com/two'])
    expect(noteLinks('')).toEqual([])
  })
})

describe('notes as they arrive', () => {
  it('stay as they are when they are plain Markdown', () => {
    const notes = '## Added\r\n\r\n- One **thing**\r\n- Another\r\n\r\n\r\n\r\nDone.  \r\n'
    expect(plainNotes(notes)).toBe('## Added\n\n- One **thing**\n- Another\n\nDone.')
    expect(plainNotes('a < b and b > c, 1 << 3')).toBe('a < b and b > c, 1 << 3')
  })

  it('are nothing unless they are text with something in it', () => {
    for (const nothing of [undefined, null, 0, 7, true, {}, { note: 'x' }, '', ' \n\t ', [], [null], [{ version: '1.0.0', note: null }], [{ version: '1.0.0', note: '  ' }], '<p> </p>', '<!-- only this -->']) {
      expect(plainNotes(nothing), JSON.stringify(nothing)).toBeUndefined()
    }
  })

  it('turn the HTML of a GitHub release into Markdown with no tag left', () => {
    const html = [
      '<h2>What&#39;s Changed</h2>', '<ul>',
      '<li>Faster <strong>scans</strong> by <a class="user-mention" data-hovercard-type="user" href="https://github.com/someone">@someone</a> in <a href="https://github.com/o/r/pull/12">#12</a></li>',
      '<li>Fix <code>save_path</code> &amp; <em>more</em><br>on two lines</li>', '</ul>',
      '<p><strong>Full Changelog</strong>: <a href="https://github.com/o/r/compare/v1.0.0...v1.1.0"><tt>v1.0.0...v1.1.0</tt></a></p>'
    ].join('\n')
    expect(plainNotes(html)).toBe([
      "## What's Changed", '',
      '- Faster **scans** by [@someone](https://github.com/someone) in [#12](https://github.com/o/r/pull/12)', '',
      '- Fix `save_path` & *more*', 'on two lines', '',
      '**Full Changelog**: v1.0.0...v1.1.0'
    ].join('\n'))
    // Two list items with an empty line between them are still one list.
    expect(parseNotes(plainNotes(html)!).map((b) => b.kind)).toEqual(['heading', 'list', 'paragraph'])
  })

  it('drop scripts, styles, comments and handlers, and leave only words', () => {
    const hostile = [
      '<p>Hello</p><script>alert(1)</script><SCRIPT SRC="https://evil.example/x.js"></SCRIPT>',
      '<style>body{display:none}</style><!-- <script>alert(2)</script> -->',
      '<img src=x onerror="alert(3)"><svg onload=alert(4)><circle/></svg>',
      '<a href="javascript:alert(5)">click</a> <a href="http://insecure.example">plain</a> <a href=https://unquoted.example>bare</a>',
      '<iframe src="https://evil.example"></iframe><object data="x"></object><p onclick="alert(6)">World</p>',
      '<scr<script>ipt>alert(7)</script>'
    ].join('\n')
    const text = plainNotes(hostile)!
    expect(text).not.toMatch(/<[^<>]*>/)
    expect(text).not.toMatch(/alert|evil\.example|onerror|onclick|display:none/)
    expect(text.replace(/\s+/g, ' ')).toBe('Hello click plain bare World <scr')
    expect(noteLinks(text)).toEqual([])
  })

  it('let nothing through that is never closed', () => {
    expect(plainNotes('Before <script>alert(1) and the rest')).toBe('Before')
    expect(plainNotes('Before <!-- and the rest <b>bold</b>')).toBe('Before')
    expect(plainNotes('<b>Kept</b> <script')).toBe('**Kept**')
    expect(plainNotes('<b>Kept</b> <scr')).toBe('**Kept** <scr') // No tag, so it is text.
  })

  it('show an escaped tag as the text it was written as', () => {
    const text = plainNotes('<p>Type &lt;script&gt;alert(1)&lt;/script&gt; &amp;amp; see &#x26; &#38; &#0; &bogus;</p>')!
    expect(text).toBe('Type <script>alert(1)</script> &amp; see & &  &bogus;')
    expect(draw(text)).toBe('<div class="release-notes"><p><span>Type &lt;script&gt;alert(1)&lt;/script&gt; &amp;amp; see &amp; &amp;  &amp;bogus;</span></p></div>')
  })

  it('keep the shape of Markdown that has a tag or two in it', () => {
    expect(plainNotes('## New\n\n- Press <kbd>Ctrl</kbd>+<kbd>K</kbd>\n- Second<br>line\n\n<details><summary>More</summary>\n\nHidden text\n\n</details>'))
      .toBe('## New\n\n- Press Ctrl+K\n- Second\nline\n\nMore\n\nHidden text')
    expect(plainNotes('See <https://example.com/guide> and <javascript:alert(1)>.')).toBe('See https://example.com/guide and .')
  })

  it('give each version of a full changelog its own heading', () => {
    const list = [{ version: '1.2.0', note: '<ul><li>Two</li></ul>' }, { version: '1.1.0<script>', note: '- One' }, { version: 5, note: 'No number' }, { version: '1.0.0', note: '' }, 'text', null]
    expect(plainNotes(list)).toBe('## 1.2.0\n\n- Two\n\n## 1.1.0script\n\n- One\n\nNo number')
  })

  it('take out marks that turn text around, and characters that do nothing but harm', () => {
    expect(plainNotes('safe\u202etxt.exe\u2066 \u0007bell\u0000 \ud800 end\u200d')).toBe('safetxt.exe bell \ufffd end\u200d')
  })

  it('are cut off at the end of a line when they are too long', () => {
    const line = `- ${'word '.repeat(20).trim()}`
    const long = plainNotes(Array.from({ length: 400 }, () => line).join('\n'))!
    expect(long.length).toBeLessThanOrEqual(NOTES_MAX + 3)
    expect(long.endsWith(`${line}\n\n…`)).toBe(true)
    const unbroken = plainNotes('x'.repeat(NOTES_MAX * 3))!
    expect(unbroken).toBe(`${'x'.repeat(NOTES_MAX)}\n\n…`)
  })

  it('are done with input of any size in no time', () => {
    const huge = [
      '<script>'.repeat(200_000), '<!--'.repeat(300_000), '<'.repeat(1_000_000), '<a href="'.repeat(150_000), '<h1 '.repeat(250_000),
      '&#'.repeat(500_000), '*'.repeat(1_000_000), '[a]('.repeat(250_000), '`'.repeat(999_999), '['.repeat(1_000_000), '\n'.repeat(1_000_000),
      `<p>${'<b>x</b> '.repeat(200_000)}</p>`, '- item\n'.repeat(200_000), '_a '.repeat(300_000), 'https://'.repeat(150_000), '[a](('.repeat(200_000)
    ]
    const started = performance.now()
    for (const text of huge) {
      const notes = plainNotes(text) ?? ''
      expect(notes.length).toBeLessThanOrEqual(NOTES_MAX + 3)
      expect(parseNotes(notes).length).toBeLessThanOrEqual(300)
      expect(parseNotes(text).length).toBeLessThanOrEqual(300) // Even when it is handed what was never cut.
      noteLinks(text)
    }
    expect(performance.now() - started).toBeLessThan(3000)
  })
})

describe('notes as they are drawn', () => {
  it('know headings, paragraphs and both kinds of list', () => {
    const blocks = parseNotes('# Title\n\nFirst line\nsecond line.\n\n### Small ###\n* a\n* b\n  goes on\n\n1. one\n2) two\n\n- [x] done\n- [ ] open\n\n####### seven')
    expect(blocks).toEqual([
      { kind: 'heading', level: 1, spans: [{ text: 'Title' }] },
      { kind: 'paragraph', spans: [{ text: 'First line second line.' }] },
      { kind: 'heading', level: 3, spans: [{ text: 'Small' }] },
      { kind: 'list', ordered: false, items: [[{ text: 'a' }], [{ text: 'b goes on' }]] },
      { kind: 'list', ordered: true, items: [[{ text: 'one' }], [{ text: 'two' }]] },
      { kind: 'list', ordered: false, items: [[{ text: 'done' }], [{ text: 'open' }]] },
      { kind: 'paragraph', spans: [{ text: '####### seven' }] }
    ])
  })

  it('know bold, italic, code and links, also inside each other', () => {
    expect(spans('A **bold** and *italic* and __both *of* them__ with `code **kept**` and [a **link**](https://example.com/x_y).')).toEqual([
      { text: 'A ' }, { text: 'bold', bold: true }, { text: ' and ' }, { text: 'italic', italic: true }, { text: ' and ' },
      { text: 'both ', bold: true }, { text: 'of', bold: true, italic: true }, { text: ' them', bold: true }, { text: ' with ' },
      { text: 'code **kept**', code: true }, { text: ' and ' }, { text: 'a link', href: 'https://example.com/x_y' }, { text: '.' }
    ])
    expect(spans('**[bold link](https://example.com/)** https://example.com/a_b, done')).toEqual([
      { text: 'bold link', bold: true, href: 'https://example.com/' }, { text: ' ' }, { text: 'https://example.com/a_b', href: 'https://example.com/a_b' }, { text: ', done' }
    ])
  })

  it('leave alone what only looks like it', () => {
    const plain = (text: string): string => spans(text).map((s) => (Object.keys(s).length === 1 ? s.text : '!')).join('')
    expect(plain('save_path and other_name, 2 * 3 * 4, a*b, **open, `open, [open, [a](open, \\*not\\* \\[this\\]')).toBe(
      'save_path and other_name, 2 * 3 * 4, a*b, **open, `open, [open, [a](open, *not* [this]')
    expect(plain('xhttps://example.com http://example.com https:// www.example.com')).toBe('xhttps://example.com http://example.com https:// www.example.com')
  })

  it('make words of a picture and of a link that leads anywhere but to an https address', () => {
    const text = 'Look: ![a screenshot](https://example.com/a.png) [click](javascript:alert(1)) [old](http://example.com) [mail](mailto:a@example.com) [file](file:///C:/x.exe) [title](https://example.com/ok "A title")'
    expect(spans(text)).toEqual([{ text: 'Look: a screenshot click old mail file ' }, { text: 'title', href: 'https://example.com/ok' }])
  })

  it('take rules and fences for what they are, and the rest for text', () => {
    const blocks = parseNotes('Before\n\n---\n***\n> quoted **words**\n\n```js\nconst a = `**x**`\n\n<b>raw</b>\n```\n| a | b |\n|---|---|\nAfter\n===')
    expect(blocks).toEqual([
      { kind: 'paragraph', spans: [{ text: 'Before' }] },
      { kind: 'paragraph', spans: [{ text: 'quoted ' }, { text: 'words', bold: true }] },
      { kind: 'paragraph', spans: [{ text: 'const a = `**x**`', code: true }] },
      { kind: 'paragraph', spans: [{ text: '<b>raw</b>', code: true }] },
      { kind: 'paragraph', spans: [{ text: '| a | b | |---|---| After ===' }] }
    ])
  })

  it('put an item back together when its text is a paragraph of its own', () => {
    expect(parseNotes(plainNotes('<ul><li><p>First</p></li><li><p>Second</p></li></ul><p>After</p>')!)).toEqual([
      { kind: 'list', ordered: false, items: [[{ text: 'First' }], [{ text: 'Second' }]] },
      { kind: 'paragraph', spans: [{ text: 'After' }] }
    ])
    expect(parseNotes('-\n-\n*\n+ ')).toEqual([])
  })

  it('never become HTML, whatever they hold', () => {
    const hostile = [
      '# <img src=x onerror=alert(1)>', '', '- <script>alert(2)</script>', '- [x](javascript:alert(3))', '- [<b>y</b>](https://example.com/"onclick="alert(4))',
      '', '**<iframe src="https://evil.example">**', '`</code><script>alert(5)</script>`', '[z](https://example.com/?q=<script>)', '&lt;script&gt;alert(6)&lt;/script&gt;'
    ].join('\n')
    const html = draw(hostile)
    // Every tag in it is one this page wrote itself.
    expect([...new Set([...html.matchAll(/<\/?([a-z0-9]+)/g)].map((m) => m[1]))].sort()).toEqual(['button', 'code', 'div', 'h3', 'li', 'p', 'span', 'strong', 'ul'])
    // The one address that is written out in full is a link, to just that address. Nothing else is an attribute.
    expect([...html.matchAll(/<[a-z0-9]+((?:\s[^<>]*)?)>/g)].map((m) => m[1]).filter(Boolean).sort()).toEqual(
      [' class="link inline" title="https://evil.example/"', ' class="release-notes"'])
    expect(noteLinks(hostile)).toEqual(['https://evil.example/'])
    expect(words(parseNotes(hostile))).toContain('<script>alert(2)</script>')
  })

  it('draw a link as a button that says where it leads', () => {
    expect(draw('1. Read [the **guide**](https://example.com/guide)\n\n### More\n\n*Thanks*')).toBe(
      '<div class="release-notes"><ol><li><span>Read </span><button class="link inline" title="https://example.com/guide">the guide</button></li></ol>' +
      '<h4><span>More</span></h4><p><span><em>Thanks</em></span></p></div>')
  })
})

describe('the changelog', () => {
  const log = [
    '# Changelog', '', 'About this file.', '', '## Unreleased', '', '- Coming **soon**.', '  On two lines.', '', '### Fixed', '', '- A bug.', '',
    '## [1.2.0] - 2026-03-01', '', '- Banner.', '', '## v1.1.5', '', '', '## 1.1.4', '### Fixed', '- Old fix.', '', '## 1.1.4-beta.1', '', '- A trial.', '',
    '# Older', '', '## 1.0.0', '- First.'
  ].join('\n')

  it('says what is new in one version', () => {
    expect(notesFor(log, '1.2.0')).toBe('- Banner.')
    expect(notesFor(log, '1.1.4')).toBe('### Fixed\n- Old fix.')
    expect(notesFor(log, '1.1.4-beta.1')).toBe('- A trial.')
    expect(notesFor(log, '1.0.0')).toBe('- First.')
    for (const none of ['1.1.5', '1.1', '9.9.9', 'Unreleased', '']) expect(notesFor(log, none), none).toBe('')
    expect(notesFor(log.replaceAll('\n', '\r\n'), '1.1.4')).toBe('### Fixed\n- Old fix.')
    expect(notesFor('', '1.0.0')).toBe('')
  })

  it('says what someone missed who skipped versions', () => {
    expect(notesSince(log, '1.2.0', '1.2.0')).toBe('- Banner.')
    expect(notesSince(log, '1.2.0', '1.1.5')).toBe('- Banner.')
    expect(notesSince(log, '1.2.0', '1.1.4')).toBe('- Banner.')
    expect(notesSince(log, '1.2.0', '1.1.3')).toBe('## 1.2.0\n\n- Banner.\n\n## 1.1.4\n\n### Fixed\n- Old fix.\n\n## 1.1.4-beta.1\n\n- A trial.')
    expect(notesSince(log, '1.2.0', '0.9.0')).toBe('## 1.2.0\n\n- Banner.\n\n## 1.1.4\n\n### Fixed\n- Old fix.\n\n## 1.1.4-beta.1\n\n- A trial.\n\n## 1.0.0\n\n- First.')
    // Unknown, so only the new version. Going back to an older one is the same.
    expect(notesSince(log, '1.2.0', '')).toBe('- Banner.')
    expect(notesSince(log, '1.2.0', 'nonsense')).toBe('- Banner.')
    expect(notesSince(log, '1.1.4', '1.2.0')).toBe('### Fixed\n- Old fix.')
    // A version without notes of its own still tells of those before it.
    expect(notesSince(log, '1.1.5', '1.1.3')).toBe('## 1.1.4\n\n### Fixed\n- Old fix.\n\n## 1.1.4-beta.1\n\n- A trial.')
    expect(notesSince(log, '1.1.5', '1.1.4')).toBe('')
    expect(notesSince(log, '9.9.9', '9.9.8')).toBe('')
  })

  it('moves what is unreleased under the new version, once', () => {
    const cut = cutRelease(log, '1.2.1')
    expect(cut.split('\n').slice(4, 17)).toEqual(['## Unreleased', '', '## 1.2.1', '', '- Coming **soon**.', '  On two lines.', '', '### Fixed', '', '- A bug.', '', '## [1.2.0] - 2026-03-01', ''])
    expect(notesFor(cut, '1.2.1')).toBe('- Coming **soon**.\n  On two lines.\n\n### Fixed\n\n- A bug.')
    expect(notesFor(cut, '1.2.0')).toBe('- Banner.')
    expect(cut.split('\n').slice(0, 4)).toEqual(log.split('\n').slice(0, 4))
    expect(cutRelease(cut, '1.2.2')).toBe(cut) // Nothing is waiting now.
    expect(cutRelease(log, '1.2.0')).toBe(log) // It has its notes already.
    expect(cutRelease('# Changelog\n\n## 1.0.0\n\n- First.\n', '1.0.1')).toBe('# Changelog\n\n## 1.0.0\n\n- First.\n')
    const windows = cutRelease('## Unreleased\r\n\r\n- One.\r\n- Two.\r\n', '2.0.0')
    expect(windows).toBe('## Unreleased\r\n\r\n## 2.0.0\r\n\r\n- One.\r\n- Two.\r\n')
  })

  it('has a place for what is coming, and notes that Obsidian can draw', () => {
    const real = readFileSync(join(import.meta.dirname, '..', 'CHANGELOG.md'), 'utf8')
    expect(real).toMatch(/^## Unreleased$/m)
    const cut = cutRelease(real, '999.0.0')
    const notes = plainNotes(notesFor(cut, '999.0.0'))
    // Once a release has moved everything, there is nothing until the next change is written down.
    if (cut === real) return
    expect(notes).toBe(notesFor(cut, '999.0.0')) // Nothing in it that Obsidian would take out or cut off.
    expect(parseNotes(notes!).length).toBeGreaterThan(0)
  })
})

describe('the script the release workflows run', () => {
  const script = join(import.meta.dirname, '..', 'scripts', 'release-notes.mjs')
  const run = (...args: string[]): string => execFileSync(process.execPath, [script, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

  it('moves the notes and prints them, and leaves a file alone when there is nothing to do', () => {
    const dir = mkdtempSync(join(tmpdir(), 'obsidian-notes-'))
    try {
      const file = join(dir, 'CHANGELOG.md')
      writeFileSync(file, '# Changelog\n\n## Unreleased\n\n- New thing.\n\n## 1.0.0\n\n- First.\n')
      expect(run('notes', '1.0.1', file)).toBe('')
      expect(run('cut', '1.0.1', file)).toMatch(/Moved/)
      expect(readFileSync(file, 'utf8')).toBe('# Changelog\n\n## Unreleased\n\n## 1.0.1\n\n- New thing.\n\n## 1.0.0\n\n- First.\n')
      expect(run('notes', '1.0.1', file)).toBe('- New thing.\n')
      expect(run('cut', '1.0.2', file)).toMatch(/Nothing to move/)
      expect(readFileSync(file, 'utf8')).toContain('## Unreleased\n\n## 1.0.1')
      for (const bad of [['publish', '1.0.0', file], ['cut', 'latest', file], ['notes', '1.0.0; rm -rf', file], []]) {
        expect(() => run(...bad)).toThrow(/Usage/)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
