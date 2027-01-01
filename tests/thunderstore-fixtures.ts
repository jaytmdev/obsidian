/** What Thunderstore answers, in the shape its list of games and its lists of packages have. */

/** The rules BepInEx games have in Thunderstore's list of games. */
export const bepinexRules = [
  { route: 'BepInEx/plugins', isDefaultLocation: true, defaultFileExtensions: ['.dll'], trackingMethod: 'subdir', subRoutes: [] },
  { route: 'BepInEx/core', isDefaultLocation: false, defaultFileExtensions: [], trackingMethod: 'subdir', subRoutes: [] },
  { route: 'BepInEx/patchers', isDefaultLocation: false, defaultFileExtensions: [], trackingMethod: 'subdir', subRoutes: [] },
  { route: 'BepInEx/monomod', isDefaultLocation: false, defaultFileExtensions: ['.mm.dll'], trackingMethod: 'subdir', subRoutes: [] },
  { route: 'BepInEx/config', isDefaultLocation: false, defaultFileExtensions: [], trackingMethod: 'none', subRoutes: [] }
]
export const profile = (extra: object = {}): object => ({
  meta: { displayName: 'Lethal Company', iconUrl: 'x.png' }, internalFolderName: 'LethalCompany', dataFolderName: 'Lethal Company_Data',
  settingsIdentifier: 'LethalCompany', packageIndex: 'https://thunderstore.io/c/lethal-company/api/v1/package/', exeNames: ['Lethal Company.exe'],
  gameInstanceType: 'game', packageLoader: 'bepinex', installRules: bepinexRules, relativeFileExclusions: ['LICENSE'],
  distributions: [{ platform: 'steam', identifier: '1966720' }], ...extra
})
export const schema = {
  schemaVersion: '0.1.0',
  games: {
    'lethal-company': {
      uuid: 'a', label: 'lethal-company', meta: { displayName: 'Lethal Company', iconUrl: 'x.png' },
      distributions: [{ platform: 'steam', identifier: '1966720' }], r2modman: [profile({ gameInstanceType: 'server', exeNames: [] }), profile()]
    },
    valheim: {
      uuid: 'b', label: 'valheim', meta: { displayName: 'Valheim', iconUrl: null },
      distributions: [{ platform: 'steam', identifier: '892970' }, { platform: 'xbox-game-pass', identifier: 'IronGate.Valheim' }],
      r2modman: [profile({ packageIndex: 'https://thunderstore.io/c/valheim/api/v1/package/', distributions: [] })]
    },
    bonelab: { label: 'bonelab', meta: { displayName: 'BONELAB' }, distributions: [], r2modman: [profile({
      packageIndex: 'https://thunderstore.io/c/bonelab/api/v1/package/', packageLoader: 'melonloader', distributions: [],
      installRules: [{ route: 'Mods', isDefaultLocation: true, defaultFileExtensions: ['.dll'], trackingMethod: 'state', subRoutes: [] },
        { route: 'UserData', defaultFileExtensions: [], trackingMethod: 'subdir-no-flatten', subRoutes: [{ route: 'Textures', trackingMethod: 'state' }] }]
    })] },
    scheduled: { label: 'scheduled', meta: { displayName: 'Scheduled' }, distributions: [{ platform: 'steam', identifier: '3164500' }], r2modman: [profile({
      packageIndex: 'https://thunderstore.io/c/scheduled/api/v1/package-listing-index/', packageLoader: 'recursive-melonloader', installRules: [], relativeFileExclusions: null, distributions: []
    })] },
    titanfall2: { label: 'northstar', meta: { displayName: 'Titanfall 2' }, distributions: [{ platform: 'steam', identifier: '1237970' }], r2modman: [profile({
      packageIndex: 'https://thunderstore.io/c/northstar/api/v1/package/', packageLoader: 'northstar'
    })] },
    odd: { label: 'odd', meta: { displayName: 'Odd Game' }, distributions: [], r2modman: [profile({
      packageIndex: null, installRules: [{ route: 'Mods', trackingMethod: 'package-zip' }]
    })] },
    escape: { label: 'escape', meta: { displayName: 'Escape' }, distributions: [], r2modman: [profile({
      packageIndex: null, installRules: [{ route: '../outside', trackingMethod: 'subdir' }]
    })] },
    unsupported: { label: 'unsupported', meta: { displayName: 'No Manager' }, distributions: [{ platform: 'steam', identifier: '1' }], r2modman: null },
    'BAD SLUG': { label: 'x', meta: { displayName: 'Bad' }, r2modman: [profile({ packageIndex: 'https://elsewhere.test/list' })] },
    broken: 5
  },
  modloaderPackages: [
    { packageId: 'BepInEx-BepInExPack', rootFolder: 'BepInExPack', loader: 'bepinex' },
    { packageId: 'LavaGang-MelonLoader', rootFolder: '', loader: 'melonloader' },
    { packageId: 'Evil-Pack', rootFolder: '../..', loader: 'bepinex' }, { packageId: 'not an id', rootFolder: '' }, null
  ]
}

export const version = (owner: string, name: string, number: string, needs: string[] = [], extra: object = {}): object => ({
  name, full_name: `${owner}-${name}-${number}`, description: `About ${name}`, icon: `https://gcdn.thunderstore.io/live/repository/icons/${owner}-${name}-${number}.png`,
  version_number: number, dependencies: needs, download_url: `https://thunderstore.io/package/download/${owner}/${name}/${number}/`,
  downloads: 100, date_created: '2024-01-01T00:00:00Z', website_url: '', is_active: true, uuid4: 'u', file_size: 1234, ...extra
})
export const listed = (owner: string, name: string, versions: object[], extra: object = {}): object => ({
  name, full_name: `${owner}-${name}`, owner, package_url: `https://thunderstore.io/c/lethal-company/p/${owner}/${name}/`, donation_link: null,
  date_created: '2024-01-01T00:00:00Z', date_updated: '2024-06-01T00:00:00Z', uuid4: 'u', rating_score: 5, is_pinned: false, is_deprecated: false,
  has_nsfw_content: false, categories: ['Mods'], versions, ...extra
})
