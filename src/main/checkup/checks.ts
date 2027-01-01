/** What the check-up makes of what it was told. Pure functions, so all of it is tested without Windows. */
import type { Check, CheckItem, CheckState, CheckText, WindowsPage } from '../../shared/checkup'
import type { HelperId, StoreId, UpdateStatus } from '../../shared/types'
import { STORE_NAMES } from '../../shared/types'
import type { GraphicsCard, Switch, WindowsFacts } from './windows-facts'

const GB = 1024 ** 3
/** Below this even an update of a game may not fit, and Windows itself begins to have trouble. */
export const FULL_BELOW = 5 * GB
export const LOW_BELOW = 25 * GB
/** What is sold as 8 GB shows as a little less, as the PC keeps some for itself. */
export const MEMORY_LOW_BELOW = 7 * GB
export const DRIVER_OLD_AFTER_MS = 365 * 24 * 60 * 60_000
/** Enough to go by. The text says how many there are. */
const NAMED = 8

interface Named {
  id: string
  title: string
}

export interface ObsidianFacts {
  version: string
  update: UpdateStatus
  /** Whether the stores have been looked at since Obsidian started. */
  scanned: boolean
  scanErrors: Partial<Record<StoreId, string>>
  /** Stores that want the user to sign in again. */
  expired: StoreId[]
  tools: { id: HelperId; ready: boolean; needed: boolean; newer?: string }[]
  missing: Named[]
  failedJobs: { id: string; title: string; error: string }[]
  /** Drives with games, and the one new games go to. `free` is null when it isn't there. */
  drives: { root: string; free: number | null; total: number; forInstalls: boolean }[]
  /** Null when none was chosen. */
  backup: { reachable: boolean } | null
  /** Games whose save folder is known, and those of them that have no backup. */
  withSaves: number
  withoutBackup: Named[]
}

const check = (id: Check['id'], state: CheckState, say: CheckText, more: Omit<Check, 'id' | 'state' | 'say'> = {}): Check => ({ id, state, say, ...more })
const names = (list: Named[]): string[] => list.slice(0, NAMED).map((g) => g.title)

function appCheck({ update, version }: ObsidianFacts): Check {
  const open: Pick<Check, 'action'> = { action: { kind: 'setting', setting: 'updates' } }
  switch (update.state) {
    case 'ready': return check('app', 'note', 'checkup.say.appReady', { values: { version: update.version }, ...open })
    case 'downloading': return check('app', 'note', 'checkup.say.appLoading', { values: { version: update.version }, ...open })
    case 'failed': return check('app', 'note', 'checkup.say.appFailed', { values: { version, error: update.error }, ...open })
    case 'current': return check('app', 'ok', 'checkup.say.appCurrent', { values: { version } })
    case 'unavailable': return check('app', 'ok', 'checkup.say.appAlone', { values: { version } })
    default: return check('app', 'ok', 'checkup.say.appUnknown', { values: { version } })
  }
}

function toolsCheck({ tools }: ObsidianFacts): Check {
  const action: Check['action'] = { kind: 'page', page: 'accounts' }
  const missing = tools.filter((tool) => tool.needed && !tool.ready)
  if (missing.length) return check('tools', 'problem', 'checkup.say.toolsMissing', { items: missing.map((tool) => tool.id), action })
  const old = tools.filter((tool) => tool.ready && tool.newer)
  if (old.length) return check('tools', 'note', 'checkup.say.toolsOld', { items: old.map((tool) => `${tool.id} ${tool.newer}`), action })
  const ready = tools.filter((tool) => tool.ready)
  return check('tools', 'ok', ready.length ? 'checkup.say.toolsOk' : 'checkup.say.toolsNone', { items: ready.map((tool) => tool.id) })
}

function spaceCheck({ drives }: ObsidianFacts): Check {
  const gone = drives.find((d) => d.forInstalls && d.free === null)
  if (gone) return check('space', 'problem', 'checkup.say.spaceGone', { values: { name: gone.root }, action: { kind: 'setting', setting: 'installFolder' } })
  const known = drives.flatMap((d) => (d.free === null ? [] : [{ drive: d.root, free: d.free, total: d.total }]))
  const below = (limit: number): CheckItem[] => known.filter((d) => d.free < limit)
  const action: Check['action'] = { kind: 'page', page: 'storage' }
  if (below(FULL_BELOW).length) return check('space', 'problem', 'checkup.say.spaceFull', { items: below(FULL_BELOW), action })
  if (below(LOW_BELOW).length) return check('space', 'note', 'checkup.say.spaceLow', { items: below(LOW_BELOW), action })
  return check('space', 'ok', 'checkup.say.spaceOk', { items: known })
}

export function obsidianChecks(facts: ObsidianFacts): Check[] {
  const { scanErrors, expired, missing, failedJobs, backup, withSaves, withoutBackup } = facts
  // A store that only wants a new sign-in has a check of its own.
  const unread = (Object.entries(scanErrors) as [StoreId, string][]).filter(([store]) => !expired.includes(store))
  const accounts: Check['action'] = { kind: 'page', page: 'accounts' }
  const backupSetting: Check['action'] = { kind: 'setting', setting: 'saveBackup' }
  const list = [
    appCheck(facts),
    unread.length ? check('scan', 'problem', 'checkup.say.scanFailed', { items: unread.map(([store, error]) => `${STORE_NAMES[store]}: ${error}`), action: accounts })
      : facts.scanned ? check('scan', 'ok', 'checkup.say.scanOk') : check('scan', 'note', 'checkup.say.scanWaiting'),
    expired.length ? check('signIn', 'problem', 'checkup.say.signInExpired', { items: expired.map((store) => STORE_NAMES[store]), action: accounts })
      : check('signIn', 'ok', 'checkup.say.signInOk'),
    toolsCheck(facts),
    missing.length
      ? check('programs', 'problem', 'checkup.say.programsMissing', { values: { count: missing.length }, items: names(missing), action: { kind: 'game', gameId: missing[0]!.id } })
      : check('programs', 'ok', 'checkup.say.programsOk'),
    failedJobs.length
      ? check('jobs', 'problem', 'checkup.say.jobsFailed', {
        values: { count: failedJobs.length }, items: failedJobs.slice(0, NAMED).map((job) => `${job.title}: ${job.error}`), action: { kind: 'page', page: 'downloads' }
      })
      : check('jobs', 'ok', 'checkup.say.jobsOk'),
    spaceCheck(facts),
    !backup ? check('backupFolder', 'note', 'checkup.say.backupNone', { action: backupSetting })
      : backup.reachable ? check('backupFolder', 'ok', 'checkup.say.backupOk')
      : check('backupFolder', 'problem', 'checkup.say.backupGone', { action: backupSetting })
  ]
  // Without a folder that can be read, nobody knows which games have a backup.
  if (!backup?.reachable) return list
  return [...list, withoutBackup.length
    ? check('backups', 'note', 'checkup.say.backupsMissing', { values: { count: withoutBackup.length }, items: names(withoutBackup), action: { kind: 'game', gameId: withoutBackup[0]!.id } })
    : check('backups', 'ok', withSaves ? 'checkup.say.backupsOk' : 'checkup.say.backupsUnused')]
}

/** What Windows uses when a card has no driver of its own. */
const isBasic = (card: GraphicsCard): boolean => /^microsoft basic (display|render)/i.test(card.name)

/** The small graphics chip inside a processor. Games use the real card next to it, so its driver hardly matters. */
const isBuiltIn = (card: GraphicsCard): boolean =>
  /^(amd )?radeon(\(tm\))?( rx)?( vega( \d+)?)?( \w+)? graphics$|^intel\b(?!.*\barc\b.*\b[ab]\d{3}).*graphics/i.test(card.name)

function graphicsChecks(cards: GraphicsCard[] | undefined, now: number): Check[] {
  const action: Check['action'] = { kind: 'windows', page: 'drivers' }
  if (!cards?.length) return [check('graphics', 'note', 'checkup.say.graphicsUnknown')]
  const items = cards.map((card) => card.name)
  if (cards.every(isBasic)) return [check('graphics', 'problem', 'checkup.say.graphicsBasic', { items, action })]
  const usable = cards.filter((card) => !isBasic(card) && card.version)
  const own = usable.filter((card) => !isBuiltIn(card))
  const drivers = own.length ? own : usable
  const old = drivers.filter((card) => card.driverAt !== null && now - card.driverAt > DRIVER_OLD_AFTER_MS)
  const shown = (list: GraphicsCard[]): CheckItem[] => list.map((card) => ({ driver: card.name, version: card.version, at: card.driverAt }))
  return [
    check('graphics', 'ok', 'checkup.say.graphicsOk', { items }),
    old.length ? check('driver', 'note', 'checkup.say.driverOld', { items: shown(old), action })
      : drivers.some((card) => card.driverAt !== null) ? check('driver', 'ok', 'checkup.say.driverOk', { items: shown(drivers) })
      : check('driver', 'note', 'checkup.say.driverUnknown', { items: shown(drivers), action })
  ]
}

const SCHEDULING = { on: 'checkup.say.schedulingOn', off: 'checkup.say.schedulingOff', default: 'checkup.say.schedulingDefault' } as const satisfies Record<Switch, CheckText>
/** On is what Windows does by itself. */
const GAME_MODE = { on: 'checkup.say.gameModeOn', off: 'checkup.say.gameModeOff', default: 'checkup.say.gameModeOn' } as const satisfies Record<Switch, CheckText>
const PLANS = {
  balanced: 'checkup.say.planBalanced', high: 'checkup.say.planHigh', ultimate: 'checkup.say.planUltimate', saver: 'checkup.say.planSaver', own: 'checkup.say.planOwn'
} as const satisfies Record<NonNullable<WindowsFacts['powerPlan']>, CheckText>

export function windowsChecks({ cards, memory, pagefile, gpuScheduling, gameMode, powerPlan }: WindowsFacts, now = Date.now()): Check[] {
  const open = (page: WindowsPage): Pick<Check, 'action'> => ({ action: { kind: 'windows', page } })
  return [
    ...graphicsChecks(cards, now),
    memory === undefined ? check('memory', 'note', 'checkup.say.unknown')
      : check('memory', memory < MEMORY_LOW_BELOW ? 'note' : 'ok', memory < MEMORY_LOW_BELOW ? 'checkup.say.memoryLow' : 'checkup.say.memoryOk', { values: { size: memory } }),
    pagefile === undefined ? check('pagefile', 'note', 'checkup.say.unknown')
      : pagefile === null ? check('pagefile', 'note', 'checkup.say.pagefileNone', open('system'))
      : pagefile.automatic ? check('pagefile', 'ok', 'checkup.say.pagefileAutomatic')
      : check('pagefile', 'ok', 'checkup.say.pagefileFixed', { values: { size: pagefile.bytes } }),
    // These two are only told. Either way can be right, depending on the PC and the game.
    gpuScheduling === undefined ? check('gpuScheduling', 'note', 'checkup.say.unknown', open('graphics'))
      : check('gpuScheduling', 'ok', SCHEDULING[gpuScheduling], open('graphics')),
    gameMode === undefined ? check('gameMode', 'note', 'checkup.say.unknown', open('gameMode'))
      : check('gameMode', 'ok', GAME_MODE[gameMode], open('gameMode')),
    powerPlan === undefined ? check('powerPlan', 'note', 'checkup.say.unknown', open('power'))
      : check('powerPlan', powerPlan === 'saver' ? 'note' : 'ok', PLANS[powerPlan], open('power'))
  ]
}
