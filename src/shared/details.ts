/** Limits on what the user can say about a game, shared by the page and the main process. No Node here. */
export const DEVELOPER_MAX = 200
export const DESCRIPTION_MAX = 5_000
export const NOTES_MAX = 10_000
export const GENRES_MAX = 20
export const GENRE_MAX = 60
export const COLLECTION_MAX = 40

const DAY_MS = 86_400_000
const FIRST_DAY = Date.UTC(1950, 0, 1)
const LAST_DAY = Date.UTC(2100, 11, 31)

/** A release date: a whole day in UTC, so that no time zone can shift it. */
export const isDay = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) % DAY_MS === 0 && (value as number) >= FIRST_DAY && (value as number) <= LAST_DAY

/** The texts without spaces around them, empty ones and repeats. The first spelling of each stays. */
export function cleanGenres(genres: string[]): string[] {
  const found = new Map<string, string>()
  for (const genre of genres.map((g) => g.trim())) {
    const key = genre.toLowerCase()
    if (key && !found.has(key)) found.set(key, genre)
  }
  return [...found.values()]
}
