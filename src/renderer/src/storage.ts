import type { Game } from '../../shared/types'

export const inactive = (g: Game, now: number): boolean =>
  !g.lastPlayed || now - g.lastPlayed > 180 * 86_400_000

export function driveOf(g: Game): string {
  for (const path of [g.installPath, g.exe]) {
    const match = path?.match(/^([a-z]:)[\\/]/i)
    if (match) return match[1]!.toUpperCase()
  }
  return ''
}

// Keep the drive charts independent of the table's filters.
export function storageRows(games: Game[], drive: string, staleOnly: boolean, now: number): Game[] {
  return games.filter(g => g.installed && !g.missing &&
    (!drive || driveOf(g) === drive) && (!staleOnly || inactive(g, now)))
}

export function storageSummary(games: Game[]) {
  let bytes = 0
  let unknown = 0
  let measured = 0
  for (const g of games) {
    if (!g.installed || g.missing) continue
    if (g.sizeBytes && g.sizeBytes > 0 && Number.isFinite(g.sizeBytes)) {
      bytes += g.sizeBytes
      measured++
    } else unknown++
  }
  return { bytes, unknown, measured }
}
