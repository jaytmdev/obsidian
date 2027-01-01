/** How mods are put into words. Nothing here needs a page to be drawn. */
import type { InstalledMod, MinecraftLoader, ModPackage, ModPlan, ModReport, ModTarget } from '../../shared/mods'
import { t } from './i18n'
import { formatSmallSize } from './view'

/** Folders inside a game are written the way Windows shows them. */
export const shownPath = (path: string): string => path.replaceAll('/', '\\')

const SEPARATOR = ' · '
/** Enough to recognise them by. The full list is in the game's folder. */
const FILES_NAMED = 3

export function modFacts(mod: Pick<InstalledMod, 'version' | 'source' | 'files' | 'bytes'>): string {
  return [mod.version, t(`mods.source.${mod.source}`), t('mods.files', { count: mod.files }), formatSmallSize(mod.bytes)]
    .filter(Boolean).join(SEPARATOR)
}

/** What a change did to the game's own files, or '' when there is nothing worth telling. */
export function reportText(report: ModReport): string {
  const { backedUp, changed, kept } = report
  const named = changed.slice(0, FILES_NAMED).map(shownPath).join(', ') + (changed.length > FILES_NAMED ? '…' : '')
  return [
    backedUp > 0 && t('mods.backedUp', { count: backedUp }),
    changed.length > 0 && t('mods.leftAlone', { count: changed.length, files: named }),
    kept !== null && t('mods.keptIn', { folder: kept })
  ].filter(Boolean).join(' ')
}

/** A report the user has to be able to read in their own time, as files were left in a state they didn't ask for. */
export const needsReading = (report: ModReport): boolean => report.changed.length > 0 || report.kept !== null

export const targetLabel = (target: Pick<ModTarget, 'folder'>): string => (target.folder ? shownPath(target.folder) : t('mods.toGame'))

/** The line under a place, which says what choosing it means. */
export function targetNotes(target: ModTarget): string[] {
  return [
    target.why === 'layout' && t('mods.whyLayout'),
    target.why === 'known' && t('mods.whyKnown'),
    !!target.strip && t('mods.strip', { folder: shownPath(target.strip) }),
    t('mods.sample', { path: shownPath(target.sample) })
  ].filter((note): note is string => !!note)
}

export function packageFacts(found: Pick<ModPackage, 'owner' | 'version' | 'downloads' | 'bytes'>): string {
  return [
    t('mods.browse.by', { owner: found.owner }), found.version, t('mods.browse.downloads', { count: found.downloads }),
    found.bytes !== undefined && formatSmallSize(found.bytes)
  ].filter(Boolean).join(SEPARATOR)
}

/** What the button beside a package does, or null when there is nothing to do. Not every site's list says which version is newest. */
export function packageAction(found: Pick<ModPackage, 'version' | 'installed'>): 'install' | 'update' | null {
  if (found.installed === undefined) return 'install'
  return found.version === undefined || found.installed === found.version ? null : 'update'
}

/** The names of Minecraft's mod loaders, which are the same in every language. */
export const LOADER_NAMES: Record<MinecraftLoader, string> = { fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge', quilt: 'Quilt' }

/** One line for each package a plan brings, with what is left as it is said so. */
export function planLines(plan: ModPlan): string[] {
  return plan.steps.map((step) => [
    `${step.name} ${step.version}`, step.action === 'keep' ? t('mods.browse.keep') : formatSmallSize(step.bytes)
  ].join(SEPARATOR))
}
