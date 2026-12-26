/** Games installed by the Xbox app or the Microsoft Store, PC Game Pass included. */
import { realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import type { ScannedGame } from '../../shared/types'
import { regQuery } from '../exec'
import { parseRegQuery } from '../parse'
import { cleanTitle, readText, xmlElements } from './local'

const PACKAGES =
  'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages'

export async function scanXbox(): Promise<ScannedGame[]> {
  const keys = parseRegQuery(await regQuery(PACKAGES, ['/s', '/v', 'PackageRootFolder']))
  const games = await Promise.all(
    Object.entries(keys).map(([key, v]) => readPackage(key.split('\\').at(-1)!, v['packagerootfolder']))
  )
  return games.filter((g): g is ScannedGame => g !== null)
}

async function readPackage(fullName: string, root: string | undefined): Promise<ScannedGame | null> {
  // "Name_Version_Architecture_Resource_PublisherId". The first and last identify the app.
  const parts = fullName.split('_')
  if (parts.length !== 5 || !root || !isAbsolute(root)) return null
  const family = `${parts[0]}_${parts[4]}`

  // Only games are built with this file, which is what sets them apart from other Store apps.
  const config = await readText(join(root, 'MicrosoftGame.config')).catch(() => null)
  if (config === null) return null
  const program = xmlElements(config, 'Executable').find((e) => e.attrs['IsDevOnly'] !== 'true')
  if (!program) return null // DLC has the file too, but nothing to run.
  const manifest = await readText(join(root, 'AppxManifest.xml')).catch(() => '')
  const app = xmlElements(manifest, 'Application')[0]?.attrs['Id'] ?? program.attrs['Id']
  if (!app || !/^[\w.-]+$/.test(app)) return null

  // The package folder can be a link to the real one, such as C:\XboxGames\Title\Content.
  const path = await realpath(root).catch(() => root)
  const visuals = xmlElements(config, 'ShellVisuals')[0]?.attrs ?? {}
  const names = [visuals['DefaultDisplayName'], xmlElements(manifest, 'DisplayName')[0]?.inner]
  const folder = basename(path).toLowerCase() === 'content' ? basename(dirname(path)) : parts[0]!
  const image = (name: string): string | undefined => {
    const file = visuals[name]
    return file && !file.includes('..') && !isAbsolute(file) ? join(path, file) : undefined
  }
  return {
    id: `xbox:${family}`,
    store: 'xbox',
    appId: family,
    // A name kept in the game's resource file can't be read from here.
    title: cleanTitle(names.find((n) => n && !n.startsWith('ms-resource:')) ?? folder),
    installed: true,
    installPath: path,
    launchUri: `shell:AppsFolder\\${family}!${app}`,
    installUri: `ms-windows-store://pdp/?PFN=${encodeURIComponent(family)}`,
    cover: image('Square480x480Logo'),
    hero: image('SplashScreenImage')
  }
}
