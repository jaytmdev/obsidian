/** The one thing Obsidian reads from its command line, apart from its own start-up switch: a game to start. */
const PLAY = '--play='
const ID_MAX = 500

export const playArg = (id: string): string => PLAY + encodeURIComponent(id)

export const isPlayArg = (arg: string): boolean => arg.startsWith(PLAY)

/** The id of the game to start, or null unless exactly one is named and it can be read. */
export function readPlay(argv: readonly string[]): string | null {
  const [only, ...more] = argv.filter(isPlayArg)
  if (only === undefined || more.length) return null
  try {
    const id = decodeURIComponent(only.slice(PLAY.length))
    return id.length > 0 && id.length <= ID_MAX ? id : null
  } catch {
    return null
  }
}
