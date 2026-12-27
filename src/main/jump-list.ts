import { app, type JumpListItem } from 'electron'
import { formatTag, t } from '../shared/i18n'
import type { Game } from '../shared/types'
import { playArg } from './launch-args'
import { canBeStarted, iconFor, ownProgram } from './shortcut'
import { recentGames } from './tray'

/** Windows refuses the whole list when it has an entry the user has taken off it. */
export async function jumpItems(games: Game[], removed: Pick<JumpListItem, 'args'>[]): Promise<JumpListItem[]> {
  const gone = new Set(removed.map((item) => item.args))
  const items = await Promise.all(
    recentGames(games).map(async ({ id, title }): Promise<JumpListItem> => ({
      type: 'task',
      title,
      description: t('jump.play', { title }).slice(0, 255),
      program: ownProgram(),
      args: playArg(id),
      iconPath: await iconFor(games.find((g) => g.id === id)!),
      iconIndex: 0
    }))
  )
  return items.filter((item) => !gone.has(item.args))
}

/** The games last played, in the menu of Obsidian's button on the taskbar. */
export class JumpList {
  private shown = ''

  /** Cheap to call often: Windows is only asked when the list or the language has changed. */
  async update(games: Game[]): Promise<void> {
    if (!canBeStarted()) return
    const key = JSON.stringify([formatTag(), recentGames(games)])
    if (key === this.shown) return
    this.shown = key // Even if it fails, as trying again at every change would fail too.
    try {
      const items = await jumpItems(games, app.getJumpListSettings().removedItems)
      if (key !== this.shown) return // A newer list has been asked for meanwhile.
      const result = app.setJumpList(items.length ? [{ type: 'custom', name: t('jump.recent'), items }] : null)
      if (result !== 'ok') console.error(`Windows didn't take the taskbar menu: ${result}`)
    } catch (err) {
      console.error('Could not set the taskbar menu:', err)
    }
  }
}
