import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string): Buffer => readFileSync(new URL(`../${path}`, import.meta.url))
const { build } = JSON.parse(read('package.json').toString('utf8'))
const include = read(build.nsis.include).toString('utf8')

describe('Windows installer assets and data retention', () => {
  it.each([
    [build.nsis.installerHeader, 150, 57],
    [build.nsis.installerSidebar, 164, 314],
    [build.nsis.uninstallerSidebar, 164, 314],
  ])('ships %s as a native uncompressed 24-bit wizard bitmap', (path, width, height) => {
    const bitmap = read(path)
    expect(bitmap.toString('ascii', 0, 2)).toBe('BM')
    expect(bitmap.readUInt32LE(2)).toBe(bitmap.length)
    expect(bitmap.readInt32LE(18)).toBe(width)
    expect(bitmap.readInt32LE(22)).toBe(height)
    expect(bitmap.readUInt16LE(28)).toBe(24)
    expect(bitmap.readUInt32LE(30)).toBe(0)
  })

  it('keeps the same updater identity and preserves a data directory on ordinary uninstall', () => {
    expect(build.appId).toBe('app.obsidian.launcher')
    expect(build.nsis.artifactName).toBe('Obsidian-Launcher-Setup-${version}.${ext}')
    expect(build.nsis).toMatchObject({
      oneClick: false,
      allowToChangeInstallationDirectory: true,
      deleteAppDataOnUninstall: false,
    })
    expect(include).toMatch(/!macro customWelcomePage\s+!insertmacro skipPageIfUpdated/)
    expect(include).toMatch(/!macro customUnInstall\s+\${ifNot} \${isUpdated}/)
    const fileDeletes = [...include.matchAll(/^\s+Delete (.+)$/gm)].map(([, file]) => file)
    expect(fileDeletes).toEqual(['"$INSTDIR\\${APP_EXECUTABLE_FILENAME}"'])
    expect(include).toContain('ReadRegStr $R1 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation')
    expect(include).toContain('${AndIf} $R1 == $INSTDIR')
    expect(include).toContain('${If} $R0 >= 20')
    expect(include).not.toMatch(/^\s*RMDir\b/im)
  })
})
