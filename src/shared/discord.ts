/** What the page and the main process both have to know about Discord. */

/**
 * Obsidian's own application at Discord, which is whose name Discord puts above the game.
 * To give every copy of Obsidian one, make an application in the Discord Developer Portal, upload a
 * Rich Presence art asset named `obsidian`, and put its Application ID between the quotes.
 * While this is empty, Settings asks each user for an id of their own.
 */
export const DISCORD_APP_ID: string = ''

/** The name of the art asset Discord shows when a game has no cover it can load. */
export const DISCORD_ASSET = 'obsidian'

/** Discord's ids are numbers of 17 to 20 digits. Empty means none. */
export const isDiscordAppId = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:\d{17,20})?$/.test(value)
