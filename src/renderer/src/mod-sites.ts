/** The mod sites Obsidian can install from, in the form the window for browsing them takes. */
import type { MinecraftSetup, ThunderstoreGame } from '../../shared/mods'
import type { ModSite } from './BrowseMods'
import { t } from './i18n'
import { LOADER_NAMES } from './mods-view'

export const modrinthSite = (gameId: string, setup: MinecraftSetup): ModSite => ({
  title: t('mods.modrinth.title', { loader: setup.loader ? LOADER_NAMES[setup.loader] : '', version: setup.gameVersion ?? '' }),
  loading: t('mods.modrinth.loading'),
  planBody: t('mods.modrinth.planBody'),
  search: ({ query, page, sort }) => window.obsidian.modrinthSearch(gameId, query, page, sort),
  plan: (id) => window.obsidian.modrinthPlan(gameId, id),
  install: (id) => window.obsidian.modrinthInstall(gameId, id)
})

export const thunderstoreSite = (gameId: string, { name }: Pick<ThunderstoreGame, 'name'>): ModSite => ({
  title: t('mods.thunderstore.title', { name }),
  loading: t('mods.thunderstore.loading'),
  planBody: t('mods.thunderstore.planBody'),
  search: ({ query, page, refresh, sort, category }) => window.obsidian.thunderstoreSearch(gameId, query, page, refresh, sort, category),
  plan: (id) => window.obsidian.thunderstorePlan(gameId, id),
  install: (id) => window.obsidian.thunderstoreInstall(gameId, id)
})

/** Whether everything has been chosen that Minecraft's mods need. */
export const isReady = (setup: MinecraftSetup): boolean => !!setup.folder && !!setup.loader && !!setup.gameVersion
