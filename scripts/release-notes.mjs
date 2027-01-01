/**
 * The release workflows' way to CHANGELOG.md. See docs/RELEASING.md.
 *
 *   node scripts/release-notes.mjs cut 1.2.3     moves what is under "Unreleased" to "## 1.2.3"
 *   node scripts/release-notes.mjs notes 1.2.3   prints what the changelog says about 1.2.3
 *
 * Node runs the TypeScript file itself, from 22.18 on. It needs nothing installed, so this works
 * in a job that never runs npm.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cutRelease, notesFor } from '../src/shared/changelog.ts'

const [action, version, file = join(import.meta.dirname, '..', 'CHANGELOG.md')] = process.argv.slice(2)
if (!['cut', 'notes'].includes(action) || !/^\d+\.\d+\.\d+[\w.+-]*$/.test(version ?? '')) {
  console.error('Usage: node scripts/release-notes.mjs <cut|notes> <version> [changelog file]')
  process.exit(2)
}

const changelog = readFileSync(file, 'utf8')
if (action === 'notes') process.stdout.write(notesFor(changelog, version).replace(/(?<=.)$/s, '\n'))
else {
  const cut = cutRelease(changelog, version)
  if (cut !== changelog) writeFileSync(file, cut)
  console.log(cut === changelog ? `Nothing to move to ${version}.` : `Moved the unreleased notes to ${version}.`)
}
