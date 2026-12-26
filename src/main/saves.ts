/** Backs up and restores save files for games without cloud saves. */
import { readdirSync, statSync } from 'node:fs'
import { copyFile, mkdir, readdir, rename, rm, stat, utimes } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const SAVE_SUBDIRS = ['saves', 'save', 'Saves', 'Save', 'savegame', 'savegames', 'SaveGame', 'SaveGames']

function saveRoots(): string[] {
  const home = homedir()
  return [
    join(home, 'Saved Games'),
    join(home, 'AppData', 'Roaming'),
    join(home, 'AppData', 'Local'),
    join(home, 'Documents', 'My Games'),
    join(home, 'Documents')
  ]
}

function titleVariations(title: string): string[] {
  const stripped = title.replace(/[^a-zA-Z0-9 ]/g, '')
  const compact = stripped.replace(/\s+/g, '')
  const seen = new Set<string>()
  const out: string[] = []
  for (const v of [title, stripped, compact]) {
    const lower = v.toLowerCase()
    if (!seen.has(lower) && v) {
      seen.add(lower)
      out.push(v)
    }
  }
  return out
}

function findInDir(parent: string, names: string[]): string | null {
  let entries: string[]
  try {
    entries = readdirSync(parent)
  } catch {
    return null
  }
  const lower = names.map((n) => n.toLowerCase())
  const match = entries.find((e) => lower.includes(e.toLowerCase()))
  if (!match) return null
  const full = join(parent, match)
  try {
    return statSync(full).isDirectory() ? full : null
  } catch {
    return null
  }
}

export function detectSavePath(title: string, installPath?: string): string | null {
  const variations = titleVariations(title)
  for (const root of saveRoots()) {
    const found = findInDir(root, variations)
    if (found) return found
  }
  if (installPath) {
    for (const sub of SAVE_SUBDIRS) {
      const full = join(installPath, sub)
      try {
        if (statSync(full).isDirectory()) return full
      } catch {
        // Not present.
      }
    }
  }
  return null
}

async function copyDir(src: string, dest: string): Promise<void> {
  await mkdir(dest, { recursive: true })
  const entries = await readdir(src, { withFileTypes: true })
  for (const entry of entries) {
    const from = join(src, entry.name)
    const to = join(dest, entry.name)
    if (entry.isDirectory()) {
      await copyDir(from, to)
    } else {
      await copyFile(from, to)
      const info = await stat(from)
      await utimes(to, info.atime, info.mtime)
    }
  }
}

export async function backupSaves(savePath: string, backupDir: string, gameId: string): Promise<void> {
  const dest = join(backupDir, gameId)
  const temp = `${dest}.saving-${Date.now()}`
  try {
    await copyDir(savePath, temp)
    await rm(dest, { recursive: true, force: true })
    await rename(temp, dest)
  } catch (err) {
    await rm(temp, { recursive: true, force: true }).catch(() => {})
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOSPC') throw new Error('The backup drive is full. Free some space and try again.')
    if (code === 'EACCES' || code === 'EPERM') throw new Error("Windows didn't let Obsidian copy the save files. Check your permissions.")
    throw err
  }
}

export async function restoreSaves(savePath: string, backupDir: string, gameId: string): Promise<void> {
  const src = join(backupDir, gameId)
  if (!await hasBackup(backupDir, gameId)) return
  try {
    await copyDir(src, savePath)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOSPC') throw new Error('The drive is full. Free some space and try again.')
    if (code === 'EACCES' || code === 'EPERM') throw new Error("Windows didn't let Obsidian restore the save files. Check your permissions.")
    throw err
  }
}

export async function hasBackup(backupDir: string, gameId: string): Promise<boolean> {
  if (!backupDir) return false
  try {
    const info = await stat(join(backupDir, gameId))
    return info.isDirectory()
  } catch {
    return false
  }
}
