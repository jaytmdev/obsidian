/**
 * Opens the built app with throwaway data, uses it like a person would, and saves
 * screenshots to .smoke/. It never starts a store game: launching is tested with a
 * copy of ping.exe added as a manual game.
 */
import assert from 'node:assert/strict'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { flipFuses, FuseV1Options, FuseVersion, getCurrentFuseWire } from '@electron/fuses'
import electronPath from 'electron'
import { _electron } from 'playwright-core'

const out = join(import.meta.dirname, '..', '.smoke')
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
const dataDir = join(out, 'data')
const fakeGame = join(out, 'smokegame.exe')
copyFileSync('C:\\Windows\\System32\\PING.EXE', fakeGame)

// The released app refuses to be driven by a test. So its safety switches are checked as they are, and
// then the test runs on a copy where only that one is different.
const packaged = process.argv.includes('--packaged')
const release = join(import.meta.dirname, '..', 'release', 'win-unpacked')
const copy = join(import.meta.dirname, '..', 'release-smoke')
const exe = 'Obsidian Launcher.exe'
if (packaged) {
  const wire = await getCurrentFuseWire(join(release, exe))
  const switches = {
    RunAsNode: false, EnableCookieEncryption: true, EnableNodeOptionsEnvironmentVariable: false, EnableNodeCliInspectArguments: false,
    EnableEmbeddedAsarIntegrityValidation: true, OnlyLoadAppFromAsar: true, GrantFileProtocolExtraPrivileges: false
  }
  for (const [name, on] of Object.entries(switches)) assert.equal(String.fromCharCode(wire[FuseV1Options[name]]), on ? '1' : '0', name)
  rmSync(copy, { recursive: true, force: true })
  cpSync(release, copy, { recursive: true })
  await flipFuses(join(copy, exe), { version: FuseVersion.V1, [FuseV1Options.EnableNodeCliInspectArguments]: true })
}

// One Epic game to install. node.exe plays the part of legendary: asked for "info <game>", it
// runs info.js from the data folder. Asked to install, it fails, as nothing here can.
mkdirSync(join(dataDir, 'legendary', 'metadata'), { recursive: true })
writeFileSync(join(dataDir, 'obsidian.json'), JSON.stringify({ settings: { language: 'en', helperPaths: { legendary: process.execPath } } }))
writeFileSync(
  join(dataDir, 'legendary', 'metadata', 'SmokeEpic.json'),
  JSON.stringify({ app_name: 'SmokeEpic', metadata: { title: 'Epic Smoke', categories: [{ path: 'games' }] } })
)
const fakeInfo = (gigabytes) =>
  writeFileSync(
    join(dataDir, 'info.js'),
    `console.log(JSON.stringify({ manifest: { download_size: ${gigabytes * 0.6 * 1024 ** 3}, disk_size: ${gigabytes * 1024 ** 3} } }))`
  )
fakeInfo(12)

// One installed GOG game that still needs its setup.
const gogGame = join(out, 'gog-game')
mkdirSync(gogGame)
mkdirSync(join(dataDir, 'gogdl'), { recursive: true })
writeFileSync(
  join(dataDir, 'gogdl', 'installed.json'),
  JSON.stringify({
    1: {
      title: 'Gog Smoke', path: gogGame, sizeBytes: 5e9, buildId: 'b1',
      setup: { steps: ['Visual C++ Redist 2005', 'DirectX 9.0c', "The game's own setup"], pending: true }
    }
  })
)

// One game installed by the Epic app and owned on the account, so Obsidian can take it over.
const epicGame = join(out, 'epic-game')
const epicManifests = join(out, 'programdata', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests')
mkdirSync(epicGame)
mkdirSync(epicManifests, { recursive: true })
writeFileSync(
  join(epicManifests, 'a.item'),
  JSON.stringify({ AppName: 'Adopt', DisplayName: 'Adopt Smoke', InstallLocation: epicGame, InstallSize: 3e9, AppCategories: ['games'] })
)
writeFileSync(
  join(dataDir, 'legendary', 'metadata', 'Adopt.json'),
  JSON.stringify({ app_name: 'Adopt', metadata: { title: 'Adopt Smoke', categories: [{ path: 'games' }] } })
)

// Scripts to run around the hand-added game.
const stepBefore = join(out, 'step before & co.cmd')
const stepAfter = join(out, 'step after.cmd')
writeFileSync(stepBefore, '@echo ran> "%~dp0before.txt"\r\n')
writeFileSync(stepAfter, '@echo ran> "%~dp0after.txt"\r\n')

const launch = () =>
  _electron.launch({
    executablePath: packaged ? join(copy, exe) : electronPath,
    args: packaged ? [] : [join(import.meta.dirname, '..')],
    env: { ...process.env, OBSIDIAN_DATA_DIR: dataDir, ProgramData: join(out, 'programdata') }
  })
let app = await launch()
try {
  const page = await app.firstWindow()
  const problems = []
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()))
  page.on('pageerror', (e) => problems.push(String(e)))
  const shot = (name) => page.screenshot({ path: join(out, `${name}.png`) })
  const nav = (name) => page.locator('.side').getByRole('button', { name }).click()
  const state = () => page.evaluate(() => window.obsidian.getState())

  const deadline = Date.now() + 30_000
  while ((await state()).scanning) {
    assert.ok(Date.now() < deadline, 'the first scan should finish')
    await page.waitForTimeout(100)
  }
  const count = (await state()).games.length
  console.log(`games found: ${count}`)
  await page.waitForTimeout(800)
  await shot('library')

  // Add a game by hand, then organise it.
  await nav('Add a game')
  await page.locator('dialog').getByLabel('Program').fill(fakeGame)
  await page.locator('dialog').getByLabel('Name').fill('Smoke Game')
  await page.locator('dialog').getByLabel('Launch options').fill('-n 5 127.0.0.1')
  await shot('add')
  // A typed path needs a yes in a Windows dialog. The first answer is no.
  await app.evaluate(({ dialog }) => {
    globalThis.answers = [1, 0]
    dialog.showMessageBox = async () => ({ response: globalThis.answers.shift() })
  })
  await page.getByRole('button', { name: 'Add game', exact: true }).click()
  await page.locator('dialog').getByText("The program wasn't added.").waitFor()
  await page.getByRole('button', { name: 'Add game', exact: true }).click()
  await page.getByRole('heading', { name: 'Smoke Game' }).waitFor()
  await page.waitForTimeout(400)
  await shot('docs-detail')
  await page.getByRole('button', { name: 'Favourite', exact: true }).click()
  await page.getByLabel('New collection').fill('Testing')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await page.locator('.side').getByRole('button', { name: 'Testing' }).waitFor()

  // Launch options: a mistake is refused, good ones are saved.
  await page.getByRole('button', { name: 'Launch options' }).click()
  const options = page.locator('dialog')
  await options.getByLabel(/Environment variables/).fill('NOT VALID')
  await options.getByRole('button', { name: 'Save', exact: true }).click()
  await options.getByRole('alert').first().waitFor()
  await shot('options')
  await page.keyboard.press('Escape')
  await options.waitFor({ state: 'detached' })
  await app.evaluate(({ dialog }, files) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [files.shift()] })
  }, [stepBefore, stepAfter])
  const unpicked = await page.evaluate(async (before) => {
    const game = (await window.obsidian.getState()).games.find((g) => g.title === 'Smoke Game')
    return window.obsidian.patchGame(game.id, { options: { before } }).then(() => '', (e) => e.message)
  }, stepBefore)
  assert.match(unpicked, /Choose that file/)
  await page.evaluate(
    async ([before, after]) => {
      for (const file of [before, after]) if ((await window.obsidian.pick('program')) !== file) throw new Error('not picked')
      const game = (await window.obsidian.getState()).games.find((g) => g.title === 'Smoke Game')
      await window.obsidian.patchGame(game.id, { options: { env: 'OBSIDIAN_SMOKE=1', before, after } })
    },
    [stepBefore, stepAfter]
  )

  // Launch it and check that the session starts and ends by itself.
  await page.evaluate(() => window.obsidian.updateSettings({ minimizeOnLaunch: false }))
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await page.getByRole('button', { name: 'Playing' }).waitFor({ timeout: 25_000 })
  await shot('playing')
  assert.ok(existsSync(join(out, 'before.txt')), 'the step before should have run')
  assert.ok(!existsSync(join(out, 'after.txt')), 'the step after should wait for the game to close')

  // The page can reach its own files and nothing else on the PC, and has no permissions.
  assert.deepEqual(problems, [])
  assert.equal(await page.evaluate(() => location.origin), 'obsidian-app://ui')
  const reach = await page.evaluate(async (file) => {
    const load = (url) => fetch(url).then((r) => r.status, () => 'refused')
    const granted = await Promise.all(['geolocation', 'notifications', 'clipboard-read', 'camera'].map((name) => navigator.permissions.query({ name }).then((p) => p.state)))
    return { disk: await load(file), outside: await load('/..%5C..%5C..%5Cpackage.json'), granted }
  }, 'file:///C:/Windows/win.ini')
  assert.deepEqual(reach, { disk: 'refused', outside: 404, granted: ['denied', 'denied', 'denied', 'denied'] })
  assert.doesNotMatch(await page.evaluate(() => navigator.userAgent), /electron|obsidian/i)
  await page.waitForTimeout(200)
  problems.length = 0 // Those refusals are reported on the console.

  // Library filters, quick launch and arrow keys.
  await nav('Testing')
  assert.equal(await page.locator('.cover-button').count(), 1)
  await nav('All games')
  assert.equal(await page.locator('.cover-button').count(), count + 1)
  await page.keyboard.press('Control+k')
  await page.getByLabel('Find a game').fill('sg')
  assert.match(await page.locator('.palette li').first().innerText(), /Smoke Game/)
  await shot('palette')
  await page.keyboard.press('Escape')
  if (count > 1) {
    await page.locator('.cover-button').first().focus()
    await page.keyboard.press('ArrowRight')
    assert.ok(await page.locator('.cover-button').nth(1).evaluate((el) => el === document.activeElement))
    await page.locator('.cover-button').nth(1).click()
    await page.waitForTimeout(500)
    await shot('detail')
  }

  // The install screen: sizes, a folder that fits, then a game too big for any drive.
  await nav('All games')
  await page.locator('.cover-button', { hasText: 'Epic Smoke' }).click()
  const dialog = page.locator('dialog')
  await page.getByRole('button', { name: 'Install', exact: true }).click()
  await dialog.getByText('7.2 GB').waitFor()
  await dialog.getByText('12.0 GB').waitFor()
  await shot('install')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  fakeInfo(900_000)
  await page.getByRole('button', { name: 'Install', exact: true }).click()
  await dialog.getByText(/Not enough space/).waitFor()
  await shot('install-short')
  await dialog.getByRole('button', { name: 'Install anyway' }).click()
  await page.getByText(/^Failed:/).waitFor()

  // A game waiting for setup says so, and quick launch won't start it by surprise.
  await nav('All games')
  await page.locator('.cover-button', { hasText: 'Gog Smoke' }).click()
  await page.getByRole('button', { name: 'Set up', exact: true }).click()
  await dialog.getByText('DirectX 9.0c').waitFor()
  await shot('setup')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  const refused = await page.evaluate(() => window.obsidian.launch('gog:1').then(() => '', (e) => e.message))
  assert.match(refused, /hasn't been set up yet/)

  // Taking over a game asks first. The stand-in tool can't import, and Obsidian must say so.
  await nav('All games')
  await page.locator('.cover-button', { hasText: 'Adopt Smoke' }).click()
  await page.getByRole('button', { name: 'Manage with Obsidian' }).click()
  await dialog.getByText(/Nothing is downloaded or moved/).waitFor()
  await shot('adopt')
  await dialog.getByRole('button', { name: 'Manage with Obsidian' }).click()
  await page.getByText(/^Failed:/).waitFor()
  await page.getByRole('button', { name: 'Play', exact: true }).waitFor()

  for (const name of ['Downloads', 'Storage', 'Accounts', 'Settings']) {
    await nav(name)
    await page.waitForTimeout(150)
    await shot(name.toLowerCase())
  }
  // Stores that only list what is owned start signed out, and nothing asks them anything.
  await nav('Accounts')
  for (const store of ['Battle.net', 'EA']) await page.getByRole('button', { name: `Sign in to ${store}`, exact: true }).waitFor()
  assert.deepEqual((await state()).storeAccounts.map((a) => a.status), ['out', 'out'])

  // The shop is a view of its own: it opens on its page, steps aside for quick launch, and closes.
  const views = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.length)
  const until = async (n) => {
    for (let i = 0; i < 50 && (await views()) !== n; i++) await page.waitForTimeout(100)
    assert.equal(await views(), n)
  }
  const none = await views()
  await nav('Stores')
  await until(none + 1)
  await page.getByRole('tab', { name: 'GOG' }).click()
  await page.waitForTimeout(300)
  await until(none + 1)
  await shot('stores')
  await page.keyboard.press('Control+k')
  await until(none)
  await page.keyboard.press('Escape')
  await until(none + 1)
  // Ctrl K pressed inside the shop's own page has to reach Obsidian.
  await app.evaluate(({ BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows()[0].contentView.children.at(-1)
    view.webContents.focus()
    view.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'K', modifiers: ['control'] })
  })
  await page.getByLabel('Find a game').waitFor()
  await page.keyboard.press('Escape')
  await until(none + 1)
  await page.waitForTimeout(2500)
  const shopImage = await app.evaluate(async ({ BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows()[0].contentView.children.at(-1)
    return (await view.webContents.capturePage()).toPNG().toString('base64')
  })
  writeFileSync(join(out, 'shop-view.png'), Buffer.from(shopImage, 'base64'))
  await nav('Settings')
  await until(none)

  // Every language redraws the page at once, and none may push it sideways.
  for (const language of ['de', 'fr', 'es', 'pt-BR', 'it']) {
    await page.evaluate((l) => window.obsidian.updateSettings({ language: l }), language)
    await page.waitForFunction((l) => document.documentElement.lang === l, language)
    assert.ok(await page.evaluate(() => document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth), language)
    if (language === 'de') await shot('settings-de')
  }
  await page.evaluate(() => window.obsidian.updateSettings({ language: 'en' }))
  await page.waitForFunction(() => document.documentElement.lang === 'en')

  // The tray icon comes and goes with its setting, and closing the window then only hides it.
  await page.evaluate(() => window.obsidian.updateSettings({ closeToTray: true }))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  await page.waitForTimeout(500) // Without a tray icon, Obsidian would be gone by now.
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), false)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show())
  await page.evaluate(() => window.obsidian.updateSettings({ closeToTray: false }))

  // By now the game has closed. Obsidian allows 45 seconds in case it was only a launcher.
  for (let i = 0; i < 600 && !existsSync(join(out, 'after.txt')); i++) await page.waitForTimeout(100)
  assert.ok(existsSync(join(out, 'after.txt')), 'the step after should have run')
  assert.deepEqual((await state()).running, {})
  console.log('session tracking and steps: ok')

  // Reopening Obsidian keeps everything.
  await page.getByRole('button', { name: 'Daylight' }).click()
  await nav('All games')
  await page.waitForTimeout(400)
  await shot('library-daylight')

  const saved = JSON.parse(readFileSync(join(dataDir, 'obsidian.json'), 'utf8'))
  assert.equal(saved.settings.theme, 'daylight')
  assert.equal(saved.manual.length, 1)
  assert.deepEqual(problems, [])
  await app.close()
  app = await launch()
  const again = await (await app.firstWindow()).evaluate(() => window.obsidian.getState())
  assert.equal(again.settings.theme, 'daylight')
  assert.equal(again.games.filter((g) => g.title === 'Smoke Game').length, 1)
  console.log('smoke test passed')
} finally {
  await app.close()
}
