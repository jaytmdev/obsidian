/**
 * Opens the built app with throwaway data, uses it like a person would, and saves
 * screenshots to .smoke/. It never starts a store game: launching is tested with a
 * copy of ping.exe added as a manual game.
 */
import assert from 'node:assert/strict'
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { dirname, join } from 'node:path'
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
writeFileSync(join(dataDir, 'obsidian.json'), JSON.stringify({ settings: { language: 'en', welcomed: false, helperPaths: { legendary: process.execPath } } }))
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

// Saves for the hand-added game, and somewhere to back them up to.
const saveFolder = join(out, 'game saves')
const backupFolder = join(out, 'save backups')
mkdirSync(saveFolder)
mkdirSync(backupFolder)
writeFileSync(join(saveFolder, 'slot.sav'), 'first')
const saveStamp = new Date('2024-02-10T12:00:00Z')
utimesSync(join(saveFolder, 'slot.sav'), saveStamp, saveStamp)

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
  // Only the start of the name: a badge may follow it, and a collection has a button with its options too.
  const nav = (name) => page.locator('.side').getByRole('button', { name: new RegExp(`^${name}`) }).click()
  /** Near the top, as the button in the middle of a cover starts the game. */
  const openCover = (cover) => cover.click({ position: { x: 20, y: 20 } })
  const state = () => page.evaluate(() => window.obsidian.getState())
  // The bridge resolves asynchronously; only poll its resolved values.
  const waitForApp = async (check, description, timeout = 30_000) => {
    const end = Date.now() + timeout
    while (!(await check())) {
      assert.ok(Date.now() < end, description)
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  /** Another part of a game's page. A count may follow its name. */
  const part = (name) => page.getByRole('tab', { name: new RegExp(`^${name}`) }).click()

  const deadline = Date.now() + 30_000
  while ((await state()).scanning) {
    assert.ok(Date.now() < deadline, 'the first scan should finish')
    await page.waitForTimeout(100)
  }
  const count = (await state()).games.length
  console.log(`games found: ${count}`)

  // A new user is welcomed, and can go back and forth.
  const welcome = page.getByRole('dialog', { name: 'Welcome to Obsidian' })
  const step = async (button) => {
    await welcome.getByRole('button', { name: button, exact: true }).click()
    await page.waitForTimeout(150)
  }
  assert.ok(await welcome.getByRole('button', { name: 'Back', exact: true }).isDisabled())
  await welcome.getByRole('button', { name: 'Midnight' }).click()
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'midnight')
  await shot('welcome')
  await step('Next')
  await welcome.getByText('Install folder').waitFor()
  await step('Back')
  await welcome.getByRole('button', { name: 'Obsidian', exact: true }).click()
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'obsidian')
  await step('Next')
  await step('Next')
  await welcome.getByText(/^Obsidian found \d+ games?\.$/).waitFor()
  await shot('welcome-found')
  assert.equal((await state()).settings.welcomed, false)
  await step('Done')
  await welcome.waitFor({ state: 'detached' })
  for (let i = 0; i < 50 && !(await state()).settings.welcomed; i++) await page.waitForTimeout(100)
  assert.equal((await state()).settings.welcomed, true)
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
  await page.locator('.side').getByRole('button', { name: 'Testing', exact: true }).waitFor()

  // Launch options: a mistake is refused, good ones are saved.
  await part('Manage')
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

  // The arrows go through the parts of the page, and what is rarely needed is in a menu that gives the focus back.
  await part('Overview')
  await page.keyboard.press('ArrowRight')
  await page.getByRole('tab', { name: /^Mods/, selected: true }).waitFor()
  await page.keyboard.press('Home')
  await page.getByRole('tab', { name: 'Overview', selected: true }).waitFor()
  await page.getByRole('button', { name: 'More actions' }).press('Enter')
  await page.getByRole('menuitem', { name: 'Remove from Obsidian' }).waitFor()
  await shot('more-actions')
  await page.keyboard.press('Escape')
  await page.getByRole('menu').waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => document.activeElement.ariaLabel), 'More actions')

  // Launch it and check that the session starts and ends by itself.
  await page.evaluate(() => window.obsidian.updateSettings({ minimizeOnLaunch: false }))
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await page.locator('main').getByRole('group', { name: 'Playing' }).waitFor({ timeout: 25_000 })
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
  const libraryInput = page.getByLabel('Filter games', { exact: true })
  await page.getByRole('button', { name: 'More filters', exact: true }).click()
  await page.locator('.search-examples button').filter({ hasText: 'dev:' }).click()
  assert.ok(await libraryInput.evaluate(el => el === document.activeElement))
  assert.equal(await libraryInput.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), 'Studio')
  await libraryInput.fill('smoke game')
  await page.getByRole('button', { name: 'More filters', exact: true }).click()
  await page.getByLabel('Exclude matches').click()
  await page.locator('.search-examples button').filter({ hasText: 'is:missing' }).click()
  assert.equal(await libraryInput.inputValue(), 'smoke game -is:missing')
  await page.waitForFunction(() => document.querySelectorAll('.cover-button').length === 1)
  await libraryInput.fill('')
  await page.waitForFunction(n => document.querySelectorAll('.cover-button').length === n, count + 1)
  await page.keyboard.press('Control+k')
  await page.getByLabel('Find a game').fill('sg')
  assert.match(await page.locator('.palette li').first().innerText(), /Smoke Game/)
  await shot('palette')
  // It finds settings too, and a setting can be found on its page. Both lead to what changes it.
  await page.getByLabel('Find a game').fill('>system tray')
  await page.keyboard.press('Enter')
  const tray = page.getByRole('checkbox', { name: 'Keep Obsidian running in the system tray when I close its window' })
  await tray.waitFor()
  await page.waitForFunction(() => document.activeElement.type === 'checkbox')
  assert.ok(await tray.evaluate((el) => el === document.activeElement))
  await page.getByLabel('Find a setting').fill('text size')
  await shot('settings-search')
  await page.keyboard.press('Enter')
  assert.ok(await page.getByLabel('Text size').evaluate((el) => el === document.activeElement))
  await nav('All games')
  // The games at the top: each says why it is there, and moving on by hand stops them from moving by themselves.
  const top = page.getByRole('region', { name: 'Games for you' })
  await top.getByText('Playing', { exact: true }).or(top.getByText('Continue playing')).first().waitFor()
  if (await top.getByRole('tab').count() > 1) {
    const before = await top.getByRole('heading').innerText()
    await top.getByRole('button', { name: 'Next game' }).click()
    assert.notEqual(await top.getByRole('heading').innerText(), before)
    const rotation = top.getByRole('button', { name: 'Change by itself' })
    await rotation.waitFor()
    const selectedTab = top.getByRole('tab', { selected: true })
    const slidePanel = top.getByRole('tabpanel')
    assert.equal(await selectedTab.getAttribute('aria-controls'), await slidePanel.getAttribute('id'))
    assert.equal(await selectedTab.getAttribute('id'), await slidePanel.getAttribute('aria-labelledby'))
    // Changing Windows' reduced-motion preference while the launcher is already open stops automatic
    // movement; manual selection remains usable and the new heading has no entrance animation.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForFunction(() => document.querySelector('.resume-steps button:disabled') !== null)
    assert.ok(await rotation.isDisabled())
    const position = await top.locator('.resume-position').innerText()
    await top.getByRole('button', { name: 'Next game' }).click()
    assert.notEqual(await top.locator('.resume-position').innerText(), position)
    assert.equal(await top.getByRole('heading').evaluate(el => getComputedStyle(el).animationName), 'none')
    await page.emulateMedia({ reducedMotion: null })
  }
  await shot('carousel')
  if (count > 1) {
    await page.locator('.cover-button').first().focus()
    await page.keyboard.press('ArrowRight')
    assert.ok(await page.locator('.cover-button').nth(1).evaluate((el) => el === document.activeElement))
    await openCover(page.locator('.cover-button').nth(1))
    await page.waitForTimeout(500)
    await shot('detail')
  }

  // The install screen: sizes, a folder that fits, then a game too big for any drive.
  await nav('All games')
  await openCover(page.locator('.cover-button', { hasText: 'Epic Smoke' }))
  const dialog = page.locator('dialog')
  await page.getByRole('button', { name: 'Install', exact: true }).click()
  await dialog.getByText('7.2 GB', { exact: true }).waitFor()
  await dialog.getByText('12.0 GB', { exact: true }).waitFor()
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
  await openCover(page.locator('.cover-button', { hasText: 'Gog Smoke' }))
  await page.getByRole('button', { name: 'Set up', exact: true }).click()
  await dialog.getByText('DirectX 9.0c').waitFor()
  await shot('setup')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  const refused = await page.evaluate(() => window.obsidian.launch('gog:1').then(() => '', (e) => e.message))
  assert.match(refused, /hasn't been set up yet/)

  // Taking over a game asks first. The stand-in tool can't import, and Obsidian must say so.
  await nav('All games')
  await openCover(page.locator('.cover-button', { hasText: 'Adopt Smoke' }))
  await part('Manage')
  await page.getByRole('button', { name: 'Manage with Obsidian' }).click()
  await dialog.getByText(/Nothing is downloaded or moved/).waitFor()
  await shot('adopt')
  await dialog.getByRole('button', { name: 'Manage with Obsidian' }).click()
  await page.getByText(/^Failed:/).waitFor()
  await page.getByRole('button', { name: 'Play', exact: true }).waitFor()

  for (const name of ['Downloads', 'Storage', 'Trophies', 'Mods', 'PC check-up', 'Accounts', 'Settings']) {
    await nav(name)
    await page.waitForTimeout(150)
    await shot(name.toLowerCase())
  }
  // Diagnostics name nobody. They go to a stand-in, so that what is on the clipboard stays there.
  await app.evaluate(({ clipboard }) => { clipboard.writeText = async (text) => { globalThis.copied = text } })
  await page.getByRole('button', { name: 'Copy diagnostics' }).click()
  await page.getByRole('status').getByText('Diagnostics copied').waitFor()
  const copied = await app.evaluate(() => globalThis.copied)
  assert.match(copied, /^Obsidian \S+, Windows [\s\S]*Tools set up: legendary/)
  assert.ok(!copied.toLowerCase().includes(`\\${userInfo().username.toLowerCase()}\\`), copied)
  await page.getByText('Earlier copies of your data').scrollIntoViewIfNeeded()
  await shot('settings-data')

  // The cover size is saved once the slider is left alone, and also when the page is left at once.
  const slider = page.getByLabel('Cover size')
  const sizeBecomes = async (size) => {
    for (let i = 0; i < 50 && (await state()).settings.coverSize !== size; i++) await page.waitForTimeout(100)
    assert.equal((await state()).settings.coverSize, size)
  }
  await slider.focus()
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight')
  await sizeBecomes(188)
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft')
  await nav('Storage')
  await sizeBecomes(168)
  await nav('Settings')

  // The page can load itself again, which is what the crash screen offers.
  await page.evaluate(() => { document.body.dataset.old = 'yes'; location.reload() })
  await page.waitForFunction(() => !document.body.dataset.old && document.querySelector('.cover-button'))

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
  const daylight = page.getByRole('button', { name: 'Daylight' })
  // This click has done nothing now and then, for a reason not found yet. If it does again, say what the page got to see.
  await page.evaluate(() => {
    globalThis.clicks = []
    for (const type of ['pointerdown', 'pointerup', 'click']) {
      addEventListener(type, (e) => globalThis.clicks.push(`${type} on ${e.target.className || e.target.tagName} at ${e.clientX},${e.clientY}`), true)
    }
  })
  const clickedAt = Date.now()
  await daylight.click()
  await page.waitForFunction((el) => el.getAttribute('aria-pressed') === 'true', await daylight.elementHandle(), { timeout: 10_000 }).catch(async () => {
    const seen = await page.evaluate(() => ({ clicks: globalThis.clicks, errors: [...document.querySelectorAll('[role=alert]')].map((el) => el.innerText), visible: document.visibilityState, focused: document.hasFocus() }))
    assert.fail(`the Daylight click changed nothing: ${JSON.stringify({ ...seen, theme: (await state()).settings.theme })}`)
  })
  console.log(`the theme changed ${Date.now() - clickedAt} ms after the click`)
  await nav('All games')
  await page.waitForTimeout(400)
  await shot('library-daylight')

  const saved = JSON.parse(readFileSync(join(dataDir, 'obsidian.json'), 'utf8'))
  // Tells a click that did nothing from a save that came late.
  assert.equal(saved.settings.theme, 'daylight', `the file has ${saved.settings.theme}, Obsidian itself ${(await state()).settings.theme}`)
  assert.equal(saved.manual.length, 1)

  // Saves: choose both folders, back up, play on, and go back.
  const pickNext = (path) => app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, path)
  const openSmokeGame = async () => {
    await nav('Testing')
    await openCover(page.locator('.cover-button', { hasText: 'Smoke Game' }))
  }
  await openSmokeGame()
  await part('Saves')
  assert.ok(await page.getByRole('button', { name: 'Back up saves' }).isDisabled())
  await pickNext(saveFolder)
  await page.getByRole('button', { name: 'Choose folder' }).click()
  await page.getByText('1 kB in 1 file').waitFor()
  await page.getByRole('button', { name: 'Open Settings' }).click()
  await pickNext(backupFolder)
  await page.getByRole('button', { name: 'Change backup folder' }).click()
  await page.getByText(backupFolder).waitFor()
  await openSmokeGame()
  await part('Saves')
  await page.getByText('No backups found for this game in this folder.').waitFor()
  await page.getByRole('button', { name: 'Back up saves' }).click()
  await page.getByRole('status').getByText('Saves backed up').waitFor()
  await page.getByText(/^Last backup:/).waitFor()
  await shot('saves')
  writeFileSync(join(saveFolder, 'slot.sav'), 'second, longer')
  await page.getByRole('button', { name: 'Restore saves' }).click()
  await dialog.getByRole('radio').waitFor()
  await dialog.getByRole('button', { name: 'Restore', exact: true }).click()
  await dialog.last().getByText(/keeps the current ones as another backup/).waitFor()
  await shot('restore')
  // Escape takes back only the question, not the list behind it.
  await page.keyboard.press('Escape')
  await dialog.nth(1).waitFor({ state: 'detached' })
  assert.equal(await dialog.count(), 1)
  await dialog.getByRole('button', { name: 'Restore', exact: true }).click()
  await dialog.last().getByRole('button', { name: 'Restore', exact: true }).click()
  await page.getByRole('status').getByText('Saves restored').waitFor()
  assert.equal(readFileSync(join(saveFolder, 'slot.sav'), 'utf8'), 'first')
  await page.getByRole('button', { name: 'Restore saves' }).click()
  await dialog.getByText('Before a restore').waitFor()
  assert.equal(await dialog.getByRole('radio').count(), 2)
  await dialog.getByRole('radio').first().focus()
  await page.keyboard.press('ArrowDown')
  assert.ok(await dialog.getByRole('radio').nth(1).isChecked(), 'arrow keys should choose a backup')
  await shot('backups')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  // Some games overwrite an existing fixed-size save without changing its timestamp. It
  // must still get its own real snapshot; an ordinary list refresh must not create one.
  const backupGameId = (await state()).games.find((g) => g.title === 'Smoke Game').id
  const listCopies = () => page.evaluate(id => window.obsidian.listSaveBackups(id), backupGameId)
  const previousIds = new Set((await listCopies()).map(b => b.id))
  assert.equal(previousIds.size, 2)
  writeFileSync(join(saveFolder, 'slot.sav'), 'FIRST')
  utimesSync(join(saveFolder, 'slot.sav'), saveStamp, saveStamp)
  await page.getByRole('button', { name: 'Back up saves' }).click()
  // waitForFunction polls synchronous truthiness. The IPC returns a Promise, so explicitly
  // await each inventory and keep the very result that proved publication of a distinct ID.
  const backupDeadline = Date.now() + 20_000
  let copies = await listCopies()
  while (!copies.some(b => !b.beforeRestore && !previousIds.has(b.id)) && Date.now() < backupDeadline) {
    await new Promise(resolve => setTimeout(resolve, 100))
    copies = await listCopies()
  }
  const addedCopies = copies.filter(b => !previousIds.has(b.id))
  assert.equal(copies.length, 3, `expected three published snapshots, got ${JSON.stringify(copies)}`)
  assert.equal(addedCopies.length, 1)
  const newestCopy = addedCopies[0]
  assert.equal(newestCopy.beforeRestore, false)
  assert.equal(copies.find(b => !b.beforeRestore)?.id, newestCopy.id, 'new ordinary backup must be listed first')
  assert.equal(newestCopy.files, 1)
  const backedUpGame = readdirSync(backupFolder, { withFileTypes: true }).find(d => d.isDirectory())
  assert.equal(readFileSync(join(backupFolder, backedUpGame.name, newestCopy.id, 'slot.sav'), 'utf8'), 'FIRST')
  // Reopening a game after losing its configured save directory must still allow a
  // recovery: no source to back up, but a known destination and verified inventory.
  renameSync(saveFolder, join(out, 'displaced save folder fixture'))
  await openSmokeGame()
  await part('Saves')
  const missingFolderRestore = page.getByRole('button', { name: 'Restore saves', exact: true })
  await missingFolderRestore.and(page.locator(':enabled')).waitFor()
  assert.ok(await page.getByRole('button', { name: 'Back up saves' }).isDisabled())
  await missingFolderRestore.click()
  await dialog.getByRole('button', { name: 'Restore', exact: true }).click()
  await dialog.last().getByRole('button', { name: 'Restore', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(readFileSync(join(saveFolder, 'slot.sav'), 'utf8'), 'FIRST')
  // A different file now occupies the configured location. Don't report a usable empty
  // folder or offer to overwrite it. Retain both it and the backups until the user acts.
  const restoredFixture = join(out, 'restored save folder fixture')
  renameSync(saveFolder, restoredFixture)
  writeFileSync(saveFolder, 'occupied path fixture')
  await openSmokeGame()
  await part('Saves')
  await page.getByRole('alert').filter({ hasText: 'not a folder' }).waitFor()
  assert.ok(await page.getByRole('button', { name: 'Back up saves' }).isDisabled())
  assert.ok(await page.getByRole('button', { name: 'Restore saves' }).isDisabled())
  assert.equal(readFileSync(saveFolder, 'utf8'), 'occupied path fixture')
  renameSync(saveFolder, join(out, 'displaced file fixture'))
  renameSync(restoredFixture, saveFolder)
  await page.getByRole('button', { name: 'Check again' }).click()
  await page.getByRole('button', { name: 'Restore saves' }).and(page.locator(':enabled')).waitFor()
  assert.deepEqual(readdirSync(out).filter((name) => name.includes('.obsidian-')), [])

  // What the user says about a game: status, rating, details, art and notes.
  const smokeGame = async () => (await state()).games.find((g) => g.title === 'Smoke Game')
  const untilGame = async (check, what) => {
    for (let i = 0; i < 50 && !check(await smokeGame()); i++) await page.waitForTimeout(100)
    assert.ok(check(await smokeGame()), what)
  }
  await part('Overview')
  await page.getByLabel('Play status').selectOption('finished')
  await page.getByRole('radio', { name: '3 stars' }).click()
  await untilGame((g) => g.status === 'finished' && g.rating === 3, 'the status and rating should be saved')
  await page.getByRole('radio', { name: '3 stars' }).press('ArrowRight')
  await untilGame((g) => g.rating === 4, 'arrow keys should change the rating')

  await part('Manage')
  await page.getByRole('button', { name: 'Edit details' }).click()
  await dialog.getByLabel('Developer').fill('Smoke Studio')
  await dialog.getByLabel('Release date').fill('2020-02-29')
  await dialog.getByRole('textbox', { name: 'Genres' }).fill('Testing games')
  await page.keyboard.press('Enter')
  await dialog.getByLabel('Description').fill('First line\nSecond line')
  await page.waitForTimeout(250) // The dialog fades in.
  await shot('edit-details')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await part('Overview')
  await page.getByText('Feb 29, 2020').or(page.getByText('29 Feb 2020')).waitFor()
  assert.deepEqual((await smokeGame()).genres, ['Testing games'])

  const banner = join(import.meta.dirname, '..', 'docs', 'banner.jpg')
  await part('Manage')
  await page.getByRole('button', { name: 'Cover, banner and logo' }).click()
  await pickNext(banner)
  for (const kind of ['Cover', 'Banner', 'Logo']) await dialog.getByRole('group', { name: kind }).getByRole('button', { name: 'Choose image' }).click()
  await page.waitForFunction(() => [...document.querySelectorAll('.artwork img')].filter((img) => img.naturalWidth).length === 3)
  await shot('artwork')
  await dialog.getByRole('group', { name: 'Logo' }).getByRole('button', { name: 'Use the original' }).press('Enter')
  await dialog.getByRole('group', { name: 'Logo' }).getByText('No image').waitFor()
  assert.equal(readdirSync(join(dataDir, 'covers')).length, 2)
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Choose image', 'the focus should stay in the row')
  await dialog.getByRole('button', { name: 'Close' }).click()
  await part('Overview')
  await page.getByLabel('Notes').fill('Saved while still typing')
  await untilGame((g) => g.notes === 'Saved while still typing', 'notes should save without blurring')
  await page.getByLabel('Notes').fill('Saved by shortcut')
  await page.getByLabel('Notes').press('Control+s')
  await untilGame((g) => g.notes === 'Saved by shortcut', 'Ctrl+S should save notes')
  await page.getByLabel('Notes').fill('Saved when the box is left')
  await page.getByRole('heading', { name: 'Notes' }).click()
  await untilGame((g) => g.notes === 'Saved when the box is left', 'leaving the box should save the notes')
  await shot('about-game')
  for (const language of ['de', 'fr', 'es', 'pt-BR', 'it', 'en']) {
    await page.evaluate((l) => window.obsidian.updateSettings({ language: l }), language)
    await page.waitForFunction((l) => document.documentElement.lang === l, language)
    for (const tab of await page.getByRole('tablist').getByRole('tab').all()) {
      await tab.click()
      assert.ok(await page.evaluate(() => document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth), `game page in ${language}`)
    }
    await page.getByRole('tablist').getByRole('tab').first().click()
    if (language === 'de') await shot('about-game-de')
  }

  // The menu of a collection: by mouse, by key, and Escape closes only the menu.
  const side = page.locator('.side')
  const menu = page.getByRole('menu')
  await side.getByRole('button', { name: 'Testing', exact: true }).click({ button: 'right' })
  await shot('collection-menu')
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'detached' })
  await page.getByRole('heading', { name: 'Notes' }).waitFor()
  await nav('Testing')
  await side.getByRole('button', { name: 'Options for Testing' }).press('Enter')
  await menu.getByRole('menuitem', { name: 'Rename' }).press('Enter')
  await dialog.getByLabel('Name').fill('Tried: twice')
  await page.keyboard.press('Enter')
  await page.getByRole('heading', { name: 'Tried: twice' }).waitFor()
  const focused = (name) => page.waitForFunction((n) => document.activeElement.textContent === n, name)
  await focused('Tried: twice')
  // A long name is cut short rather than pushing the side bar sideways.
  const longName = 'A name that is as long as names may be ..'.slice(0, 40)
  await page.evaluate((c) => window.obsidian.patchGames(['gog:1'], { addCollection: c }), longName)
  await side.getByRole('button', { name: longName, exact: true }).waitFor()
  assert.ok(await side.evaluate((el) => el.scrollWidth <= el.clientWidth), 'the side bar should not scroll sideways')
  await page.evaluate((c) => window.obsidian.deleteCollection(c), longName)
  assert.equal(await page.locator('.cover-button').count(), 1)
  await page.getByLabel('Play status').selectOption('unplayed')
  assert.equal(await page.locator('.cover-button').count(), 0)
  await page.getByRole('button', { name: 'Clear filters' }).first().click()

  // The menu of a game by keyboard: it moves, stays on the screen, and gives the focus back.
  const coverOf = (title) => page.locator('.cover-button', { hasText: title })
  const isFocused = (locator) => locator.evaluate((el) => el === document.activeElement)
  await nav('All games')
  await coverOf('Smoke Game').focus()
  await page.keyboard.press('Shift+F10')
  const gameMenu = page.getByRole('menu', { name: 'Options for Smoke Game' })
  await gameMenu.waitFor()
  const items = gameMenu.getByRole('menuitem')
  assert.ok(await isFocused(items.first()), 'the menu should take the focus')
  await page.keyboard.press('ArrowDown')
  assert.ok(await isFocused(items.nth(1)))
  await page.keyboard.press('End')
  assert.ok(await isFocused(items.last()))
  await page.keyboard.press('c')
  assert.ok(await isFocused(items.filter({ hasText: 'Collections' })))
  await page.waitForTimeout(200) // It opens with an animation.
  const inside = await gameMenu.evaluate((el) => {
    const { left, top, right, bottom } = el.getBoundingClientRect()
    return left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight
  })
  assert.ok(inside, 'the menu should be on the screen')
  await shot('game-menu')
  await page.keyboard.press('Escape')
  await gameMenu.waitFor({ state: 'detached' })
  assert.ok(await isFocused(coverOf('Smoke Game')), 'the focus should be back on the cover')
  // Gamepad Start sends the same event, without a place.
  await coverOf('Smoke Game').evaluate((el) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  await gameMenu.getByRole('menuitem', { name: 'Collections' }).press('Enter')
  await dialog.getByLabel('New collection').fill('From the menu')
  await page.keyboard.press('Enter')
  await dialog.getByRole('button', { name: 'From the menu', pressed: true }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  assert.ok(await isFocused(coverOf('Smoke Game')))
  await page.keyboard.press('Shift+F10')
  await gameMenu.getByRole('menuitem', { name: 'Play status' }).press('Enter')
  assert.ok(await dialog.getByRole('radio', { name: 'Finished' }).isChecked())
  await page.keyboard.press('ArrowDown')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await untilGame((g) => g.status === 'dropped' && g.collections.includes('From the menu'), 'the menu should set the status and a collection')

  // The list: its headings sort, a game opens from it, and coming back leads to the same row.
  await page.getByRole('button', { name: 'List', exact: true }).click()
  await page.locator('.grid.list').waitFor()
  assert.ok(await isFocused(coverOf('Smoke Game')), 'changing the view should keep the game')
  await page.getByRole('button', { name: 'Game', exact: true }).click()
  await page.getByRole('button', { name: 'Game, Normal order' }).click()
  await page.getByRole('button', { name: 'Game, Reversed order' }).waitFor()
  const rowTitles = await page.locator('.cover-button .cover-title').allInnerTexts()
  assert.ok(rowTitles.indexOf('Smoke Game') < rowTitles.indexOf('Epic Smoke'), 'the names should go from Z to A')
  await shot('list')
  await openCover(coverOf('Smoke Game'))
  await page.getByRole('heading', { name: 'Smoke Game' }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.grid.list').waitFor()
  assert.ok(await isFocused(coverOf('Smoke Game')), 'coming back should lead to the same row')

  // Two games into a new collection at once. Escape then ends only the selection.
  await page.getByRole('button', { name: 'Select games' }).click()
  const bar = page.getByRole('toolbar')
  for (const title of ['Smoke Game', 'Epic Smoke']) await openCover(coverOf(title))
  await bar.getByText('2 selected').waitFor()
  assert.equal(await page.locator('.play-btn').count(), 0, 'a click should not be able to start a game now')
  for (const language of ['de', 'fr', 'es', 'pt-BR', 'it', 'en']) {
    await page.evaluate((l) => window.obsidian.updateSettings({ language: l }), language)
    await page.waitForFunction((l) => document.documentElement.lang === l, language)
    assert.ok(await page.evaluate(() => document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth), `library in ${language}`)
    if (language === 'de') await shot('select-de')
  }
  await bar.getByRole('button', { name: 'Add to collection' }).click()
  await dialog.getByLabel('New collection').fill('Both')
  await page.keyboard.press('Enter')
  await dialog.waitFor({ state: 'detached' })
  await side.getByRole('button', { name: 'Both', exact: true }).waitFor()
  assert.deepEqual((await state()).games.filter((g) => g.collections.includes('Both')).map((g) => g.title).sort(), ['Epic Smoke', 'Smoke Game'])
  await bar.getByText('2 selected').waitFor()
  await page.keyboard.press('Escape')
  await bar.waitFor({ state: 'detached' })
  await page.locator('.grid.list').waitFor()
  await page.getByRole('button', { name: 'Covers', exact: true }).click()
  await nav('Both')
  await openCover(page.locator('.cover-button').first())
  await page.keyboard.press('Escape')
  // Ctrl and a click start selecting, and Shift takes everything up to the next click.
  await page.locator('.cover-button').first().click({ position: { x: 20, y: 20 }, modifiers: ['Control'] })
  await page.locator('.cover-button').last().click({ position: { x: 20, y: 20 }, modifiers: ['Shift'] })
  await bar.getByText('2 selected').waitFor()
  await shot('select')
  await bar.getByRole('button', { name: 'Remove from collection' }).click()
  await dialog.getByRole('button', { name: 'Both', exact: true }).click()
  await page.getByText('This collection is empty.').waitFor()
  await bar.getByText('0 selected').waitFor()
  await bar.getByRole('button', { name: 'Done' }).click()

  // A shelf made from filters: saved, renamed, and gone together with the collection it is limited to.
  await nav('From the menu')
  await page.getByLabel('Installed', { exact: true }).selectOption('yes')
  // Build a rolling shelf from an example instead of hand-typing the token.
  await page.getByRole('button', { name: 'More filters', exact: true }).click()
  await dialog.locator('.search-examples button').filter({ hasText: 'added:30d' }).click()
  assert.equal(await libraryInput.inputValue(), 'added:30d')
  await page.getByRole('button', { name: 'Save as shelf' }).click()
  await dialog.getByLabel('Name').fill('Ready')
  await page.keyboard.press('Enter')
  await page.getByRole('heading', { name: 'Ready' }).waitFor()
  await focused('Ready')
  assert.equal((await state()).settings.savedFilters.find((s) => s.name === 'Ready')?.query, 'added:30d')
  await nav('All games')
  await nav('Ready')
  await page.getByRole('heading', { name: 'Ready' }).waitFor()
  await coverOf('Smoke Game').waitFor()
  assert.equal(await page.locator('.cover-button').count(), 1)
  await side.getByRole('button', { name: 'Options for Ready' }).click()
  await menu.getByRole('menuitem', { name: 'Rename' }).click()
  await dialog.getByLabel('Name').fill('Ready now')
  await page.keyboard.press('Enter')
  await page.getByRole('heading', { name: 'Ready now' }).waitFor()
  await side.getByRole('button', { name: 'Options for From the menu' }).click()
  await menu.getByRole('menuitem', { name: 'Delete collection' }).click()
  await dialog.getByText(/are deleted too: Ready now/).waitFor()
  await shot('delete-with-shelf')
  await dialog.getByRole('button', { name: 'Delete collection' }).click()
  await page.getByRole('heading', { name: 'All games' }).waitFor()
  assert.deepEqual((await state()).settings.savedFilters, [])

  // The same game on two stores: each leads to the other, and a setting shows them as one.
  const epicTitle = 'Smoke Twin'
  const idOf = async (title) => (await state()).games.find((g) => g.title === title).id
  const [epicId, gogId] = [await idOf('Epic Smoke'), await idOf('Gog Smoke')]
  const rename = (id, title) => page.evaluate(([i, name]) => window.obsidian.patchGame(i, { title: name }), [id, title])
  await rename(epicId, epicTitle)
  await rename(gogId, 'SMOKE TWIN™')
  await page.getByLabel('Owned more than once').click()
  const twins = page.locator('.cover-button', { hasText: /smoke twin/i })
  await twins.nth(1).waitFor()
  await openCover(twins.filter({ hasText: 'Epic' }))
  await page.getByRole('group', { name: 'Also on' }).getByRole('button', { name: 'GOG' }).click()
  await page.getByRole('group', { name: 'Also on' }).getByRole('button', { name: 'Epic, not installed' }).waitFor()
  await shot('also-on')
  await page.getByRole('group', { name: 'Also on' }).getByRole('button', { name: 'Epic, not installed' }).click()
  await page.getByRole('button', { name: 'Install', exact: true }).click()
  await dialog.getByText('You already have this game installed from GOG.').waitFor()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await nav('All games')
  await page.evaluate(() => window.obsidian.updateSettings({ showOneCopy: true }))
  await twins.nth(1).waitFor({ state: 'detached' })
  assert.match(await twins.getAttribute('aria-label'), /GOG/)
  await page.getByLabel('Filter games').fill('smoke twin')
  await twins.nth(1).waitFor()
  await page.evaluate(() => window.obsidian.updateSettings({ showOneCopy: false }))
  await rename(epicId, '')
  await rename(gogId, '')
  await page.getByRole('button', { name: 'Clear filters' }).first().click()

  // A random game only opens its page.
  await page.getByRole('button', { name: 'Surprise me' }).click()
  await page.locator('.detail').waitFor()
  assert.deepEqual((await state()).running, {})

  // Importing the same folder again: what is in the library is marked and can't be ticked.
  const importFolder = join(out, 'to import')
  for (const name of ['Alpha', 'Beta']) {
    mkdirSync(join(importFolder, name), { recursive: true })
    copyFileSync(fakeGame, join(importFolder, name, `${name}.exe`))
  }
  await pickNext(importFolder)
  await nav('Import games')
  await dialog.getByRole('button', { name: 'Choose folder' }).click()
  await dialog.getByRole('status').getByText('2 games found').waitFor()
  await dialog.getByRole('button', { name: 'Import selected' }).click()
  await page.getByRole('status').getByText('2 games added to your library').waitFor()
  await nav('Import games')
  await dialog.getByRole('button', { name: 'Choose folder' }).click()
  await dialog.getByText('Already in your library').first().waitFor()
  assert.equal(await dialog.locator('[type="checkbox"]:disabled').count(), 2)
  await shot('import-again')
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  // A program that has moved: the game stays, says so, and takes the new place.
  const settled = async () => { while ((await state()).scanning) await page.waitForTimeout(100) }
  await settled()
  const moved = join(importFolder, 'Beta moved.exe')
  renameSync(join(importFolder, 'Beta', 'Beta.exe'), moved)
  await page.evaluate(() => window.obsidian.refresh())
  await settled()
  await nav('All games')
  const beta = page.locator('.cover-button', { hasText: 'Beta' }).filter({ hasText: 'Not found' })
  await beta.waitFor()
  await openCover(beta)
  await page.getByText(/Connect its drive, or show Obsidian/).waitFor()
  await shot('missing')
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await page.getByRole('alert').getByText(/Obsidian can't find .*Connect the drive/).waitFor()
  await page.getByRole('alert').getByRole('button', { name: 'Dismiss' }).click()
  await pickNext(moved)
  await page.getByRole('button', { name: 'Locate program' }).click()
  await page.getByRole('button', { name: 'Locate program' }).waitFor({ state: 'detached' })

  // Real Mods dialogs, with deterministic responses in place of an archive reader and the online site.
  const modSmokeId = (await state()).games.find((game) => game.title === 'Smoke Game').id
  const testChannels = ['pickModFile', 'previewMod', 'moddableGames', 'thunderstoreGame', 'thunderstoreSearch']
  await app.evaluate(({ BrowserWindow }, [id, file]) => {
    const { ipc } = BrowserWindow.getAllWindows()[0].webContents
    ipc.handle('pickModFile', () => file)
    ipc.handle('previewMod', () => new Promise((resolve) => {
      globalThis.finishSmokePreview = () => resolve({ file, name: 'Smoke Mod', files: 1, bytes: 8, targets: [] })
    }))
    ipc.handle('moddableGames', () => [{ gameId: id, site: 'thunderstore' }])
    ipc.handle('thunderstoreGame', () => ({ community: 'smoke', name: 'Smoke Game' }))
    let failed = false
    const found = (name) => ({ id: name, owner: 'Smoke', name, description: 'Test package', icon: '', downloads: 10 })
    ipc.handle('thunderstoreSearch', async (_event, _id, query) => {
      if (!query) return { packages: [found('Old result')], total: 31, categories: ['Other'] }
      await new Promise((done) => setTimeout(done, 650))
      if (!failed) {
        failed = true
        throw new Error('Smoke search temporarily unavailable')
      }
      return { packages: [found('New result')], total: 1, categories: ['Other'] }
    })
  }, [modSmokeId, join(out, 'smoke-mod.zip')])
  try {
    await nav('Mods')
    await page.getByRole('button', { name: 'Add mod…' }).click()
    const chooser = page.getByRole('dialog', { name: 'Which game is this mod for?' })
    await chooser.getByRole('button', { name: 'Smoke Game' }).click()
    await chooser.getByRole('button', { name: 'Cancel' }).click()
    await app.evaluate(async () => {
      const deadline = Date.now() + 5000
      while (!globalThis.finishSmokePreview && Date.now() < deadline) await new Promise((done) => setTimeout(done, 10))
      if (!globalThis.finishSmokePreview) throw new Error('The archive preview did not start')
      globalThis.finishSmokePreview()
      delete globalThis.finishSmokePreview
    })
    await page.getByRole('button', { name: 'Browse', exact: true }).click()
    await page.getByRole('button', { name: 'Browse mods…: Smoke Game' }).click()
    const modBrowser = page.getByRole('dialog', { name: 'Thunderstore mods for Smoke Game' })
    const oldPackage = modBrowser.getByRole('button', { name: 'Install: Old result' })
    await oldPackage.waitFor()
    assert.ok(await modBrowser.getByRole('button', { name: 'Next page' }).isEnabled())
    await modBrowser.getByRole('searchbox', { name: 'Search packages' }).fill('new')
    await oldPackage.waitFor({ state: 'detached' })
    await modBrowser.getByRole('alert').getByText(/Smoke search temporarily unavailable/).waitFor()
    assert.equal(await oldPackage.count(), 0)
    assert.equal(await modBrowser.getByRole('button', { name: 'Next page' }).count(), 0)
    await modBrowser.getByRole('button', { name: 'Try again' }).click()
    await modBrowser.getByRole('button', { name: 'Install: New result' }).waitFor()
    await modBrowser.getByRole('button', { name: 'Close', exact: true }).click()
  } finally {
    await app.evaluate(({ BrowserWindow }, names) => {
      const { ipc } = BrowserWindow.getAllWindows()[0].webContents
      for (const name of names) ipc.removeHandler(name)
    }, testChannels)
  }
  await nav('All games')
  await openCover(page.locator('.cover-button', { hasText: 'Beta' }))

  // A development copy, and one with its data elsewhere, must leave the desktop alone.
  await page.getByRole('button', { name: 'More actions' }).click()
  await page.getByRole('menuitem', { name: 'Create desktop shortcut' }).click()
  await page.getByRole('alert').getByText(/can't make shortcuts/).waitFor()
  await page.getByRole('alert').getByRole('button', { name: 'Dismiss' }).click()

  // The same game coming back is a different session; a confirmation for the one that closed is gone.
  const stoppedState = await state()
  const betaId = stoppedState.games.find((game) => game.title === 'Beta').id
  const sendState = (snapshot) => app.evaluate(({ BrowserWindow }, next) => {
    BrowserWindow.getAllWindows()[0].webContents.send('state', next)
  }, snapshot)
  const pretendOpen = (opened) => sendState({
    ...stoppedState, running: { ...stoppedState.running, [betaId]: 'running' },
    opened: { ...stoppedState.opened, [betaId]: opened }
  })
  const firstStart = Date.now()
  await pretendOpen(firstStart)
  await page.locator('main').getByRole('button', { name: 'Stop', exact: true }).click()
  const stopBeta = page.getByRole('dialog', { name: 'Stop Beta?' })
  await stopBeta.waitFor()
  await sendState(stoppedState)
  await stopBeta.waitFor({ state: 'detached' })
  await pretendOpen(firstStart + 1000)
  await page.locator('main').getByRole('button', { name: 'Stop', exact: true }).waitFor()
  assert.equal(await stopBeta.count(), 0)
  await sendState(stoppedState)

  // Stopping a game that won't close when asked: Obsidian offers to end it. The game is a copy of ping.
  await page.evaluate(async () => {
    const game = (await window.obsidian.getState()).games.find((g) => g.title === 'Alpha')
    await window.obsidian.patchGame(game.id, { args: '-n 90 127.0.0.1' })
  })
  await nav('All games')
  await openCover(page.locator('.cover-button', { hasText: 'Alpha' }))
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await page.locator('main').getByRole('group', { name: 'Playing' }).waitFor({ timeout: 25_000 })
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await dialog.getByText(/may be lost/).waitFor()
  await shot('stop')
  await dialog.getByRole('button', { name: 'Stop game' }).click()
  // It depends on Windows whether a console window closes when asked.
  const question = dialog.getByRole('button', { name: 'End it now' })
  const stillOpen = await Promise.race([
    question.waitFor({ timeout: 20_000 }).then(() => true, () => false),
    page.getByRole('button', { name: 'Play', exact: true }).waitFor({ timeout: 90_000 }).then(() => false)
  ])
  if (stillOpen) {
    await shot('stop-force')
    await question.click()
  }
  console.log(`stopping a game: ${stillOpen ? 'by force' : 'closed when asked'}`)
  await page.getByRole('button', { name: 'Play', exact: true }).waitFor({ timeout: 90_000 })
  await page.getByRole('heading', { name: 'Last sessions' }).waitFor()
  await shot('sessions')

  // Statistics has both games that were played, in every language and theme.
  await nav('Statistics')
  await page.getByRole('heading', { name: 'Recent sessions' }).waitFor()
  const journalRows = page.locator('.session-table tbody tr')
  assert.equal(await journalRows.count(), 2)
  for (const [name, bars] of [['Last 7 days', 7], ['Last 90 days', 13]]) {
    const range = page.getByRole('button', { name, exact: true })
    await range.click()
    assert.equal(await range.getAttribute('aria-pressed'), 'true')
    assert.equal(await page.locator('.play-bars span').count(), bars)
  }
  await page.getByRole('combobox', { name: 'Session date range' }).selectOption('7d')
  await page.getByRole('combobox', { name: 'Store', exact: true }).selectOption('manual')
  await page.getByRole('searchbox', { name: 'Filter games' }).fill('Alpha')
  await journalRows.filter({ hasText: 'Alpha' }).waitFor()
  assert.equal(await journalRows.count(), 1)
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click()
  assert.equal(await journalRows.count(), 2)
  await page.getByRole('button', { name: 'Last 12 months' }).click()
  await page.locator('.play-bars span').last().hover()
  await page.locator('.drive-tip').waitFor()
  await shot('statistics')
  for (const language of ['de', 'fr', 'es', 'pt-BR', 'it', 'en']) {
    await page.evaluate((l) => window.obsidian.updateSettings({ language: l }), language)
    await page.waitForFunction((l) => document.documentElement.lang === l, language)
    assert.ok(await page.evaluate(() => document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth), `statistics in ${language}`)
  }
  // Coming back from a game opened here goes on where the user was.
  const link = page.locator('.session-table .link').last()
  const linked = await link.getAttribute('data-game')
  await link.click()
  await page.getByRole('heading', { name: 'Notes' }).waitFor()
  await page.keyboard.press('Escape')
  await page.waitForFunction((id) => document.activeElement?.dataset.game === id, linked)
  assert.ok(await link.evaluate(el => document.activeElement === el), 'the exact session link should regain focus, not a ranking for the same game')
  await page.getByRole('button', { name: 'Clear history' }).click()
  await dialog.getByRole('button', { name: 'Clear history' }).click()
  await page.getByText(/Nothing here yet/).waitFor()

  // Shortcuts. A letter is only text while typing, and nothing happens behind a dialog.
  const current = () => page.locator('.side [aria-current]').innerText()
  await page.keyboard.press('Control+4')
  assert.match(await current(), /Storage/)
  await page.keyboard.press('Control+f')
  await page.keyboard.type('fsmoke')
  assert.equal(await page.getByLabel('Filter games').inputValue(), 'fsmoke')
  // The released app has no menu, and text boxes have to manage without one. Only pasting is tried, as copying
  // would replace what the user has on the clipboard, and even that goes no further than being asked for.
  if (packaged) assert.equal(await app.evaluate(({ Menu }) => Menu.getApplicationMenu()), null)
  else await app.evaluate(({ Menu }) => Menu.setApplicationMenu(null))
  await page.keyboard.press('Control+a')
  await page.keyboard.type('smoke game')
  await page.keyboard.press('Control+z')
  assert.notEqual(await page.getByLabel('Filter games').inputValue(), 'smoke game')
  await page.evaluate(() => window.addEventListener('paste', (e) => { e.preventDefault(); document.body.dataset.pasted = 'yes' }, { capture: true, once: true }))
  await page.keyboard.press('Control+v')
  await page.waitForFunction(() => document.body.dataset.pasted === 'yes')
  await page.getByLabel('Filter games').fill('smoke game')
  const smokeCover = page.locator('.cover-button', { hasText: 'Smoke Game' })
  await smokeCover.focus()
  const wasFavorite = (await smokeGame()).favorite
  await page.keyboard.press('f')
  await untilGame((g) => g.favorite !== wasFavorite, 'F should change the favourite')
  // The second half of a double click presses nothing on the page that the first half opened.
  const nowFavorite = (await smokeGame()).favorite
  await openCover(smokeCover)
  await page.evaluate(() => {
    const star = [...document.querySelectorAll('main button')].find((b) => /favourite/i.test(b.textContent + b.ariaLabel))
    star.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 2 }))
  })
  await page.waitForTimeout(150)
  assert.equal((await smokeGame()).favorite, nowFavorite)
  // A name is kept when the page is left by key, and dropped by Escape.
  const nameBox = page.getByLabel('Name', { exact: true })
  const smokeId = (await smokeGame()).id
  await part('Manage')
  await nameBox.fill('Smoke Game Two')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(150)
  assert.equal((await smokeGame()).title, 'Smoke Game')
  await openCover(smokeCover)
  await nameBox.fill('Smoke Game Two')
  await page.keyboard.press('Control+4')
  await waitForApp(async () => (await state()).games.some(g => g.title === 'Smoke Game Two'), 'name should save while leaving the page')
  await page.evaluate((id) => window.obsidian.patchGame(id, { title: 'Smoke Game' }), smokeId)
  await nav('All games')
  await smokeCover.focus()
  await page.keyboard.press('F1')
  await dialog.getByRole('heading', { name: 'Keyboard shortcuts' }).waitFor()
  await page.keyboard.press('Control+4')
  await page.waitForTimeout(250)
  await shot('shortcuts')
  await page.keyboard.press('F1')
  await dialog.waitFor({ state: 'detached' })
  assert.match(await current(), /All games|Tried/)

  // The system-wide shortcut, with a stand-in, as a real one would be taken from every other program on this PC.
  await app.evaluate(({ globalShortcut }) => {
    globalThis.keys = {}
    globalShortcut.register = (keys, fn) => { globalThis.keys[keys] = fn; return true }
    globalShortcut.unregister = (keys) => { delete globalThis.keys[keys] }
  })
  await nav('Settings')
  await page.locator('[data-setting="globalKey"]').getByRole('button', { name: 'Choose keys' }).click()
  await page.keyboard.press('Control+Alt+o')
  await page.getByText('Ctrl Alt O').waitFor()
  await app.evaluate(() => globalThis.keys['Ctrl+Alt+O']())
  await page.getByLabel('Find a game').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('[data-setting="globalKey"]').getByRole('button', { name: 'Clear', exact: true }).click()
  await page.locator('[data-setting="globalKey"]').getByRole('button', { name: 'Clear', exact: true }).waitFor({ state: 'detached' })
  assert.deepEqual(await app.evaluate(() => Object.keys(globalThis.keys)), [])

  // Large text in the smallest window: nothing may be pushed out sideways. Playwright's own picture would be cut short.
  const windowShot = async (name) => {
    const image = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
    writeFileSync(join(out, `${name}.png`), Buffer.from(image, 'base64'))
  }
  const windowSize = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setMinimumSize(860, 560)
    win.setSize(w, h)
  }, [width, height])
  /** Says which parts stick out, as the log is often all there is to go by. */
  const fits = (what) => page.evaluate(() => ['html', 'main', '.side'].flatMap((s) => {
    const el = document.querySelector(s)
    if (el.scrollWidth <= el.clientWidth) return []
    const edge = el.getBoundingClientRect().left + el.clientWidth
    const out = [...el.querySelectorAll('*')].filter((x) => x.getBoundingClientRect().right > edge + 0.5)
    return [`${s} by ${el.scrollWidth - el.clientWidth}: ${out.slice(0, 6).map((x) => `${x.tagName}.${x.className}`).join(', ')}`]
  })).then((wide) => assert.deepEqual(wide, [], what))
  await page.getByLabel('Text size').selectOption('1.5')
  await page.waitForFunction(() => window.devicePixelRatio > 1.4)
  await windowSize(860, 560)
  await page.waitForFunction(() => window.innerWidth < 600)
  for (const name of ['All games', 'Stores', 'Downloads', 'Storage', 'Statistics', 'Trophies', 'Mods', 'PC check-up', 'Accounts', 'Settings']) {
    await nav(name)
    await page.waitForTimeout(250)
    await fits(`${name} with large text`)
    await windowShot(`large-${name.toLowerCase().replace(' ', '-')}`)
  }
  await nav('All games')
  await page.getByRole('button', { name: 'List', exact: true }).click()
  await page.getByRole('button', { name: 'Select games' }).click()
  await openCover(smokeCover)
  await bar.getByText('1 selected').waitFor()
  await fits('selecting in the list with large text')
  assert.ok(await smokeCover.locator('.cover-title').evaluate((el) => el.clientWidth) > 100, 'the name should stay readable in the list')
  await windowShot('large-select')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Covers', exact: true }).click()
  await openCover(smokeCover)
  for (const name of ['Mods', 'Saves', 'Manage', 'Overview']) {
    await part(name)
    await fits(`a game's ${name} with large text`)
  }
  await page.getByRole('heading', { name: 'Notes' }).waitFor()
  await fits('a game with large text')
  await windowShot('large-game')
  await page.evaluate(() => window.obsidian.updateSettings({ uiScale: 1 }))
  await windowSize(1360, 860)
  await page.waitForFunction(() => window.innerWidth === 1360)

  // Windows high contrast.
  await page.emulateMedia({ forcedColors: 'active' })
  for (const name of ['All games', 'Storage', 'Statistics', 'Trophies', 'Mods', 'PC check-up', 'Settings']) {
    await nav(name)
    await page.waitForTimeout(250)
    assert.notEqual(await page.locator('.side [aria-current]').evaluate((el) => getComputedStyle(el).outlineStyle), 'none')
    await shot(`contrast-${name.toLowerCase().replace(' ', '-')}`)
  }
  await nav('All games')
  await smokeCover.click({ position: { x: 20, y: 20 }, modifiers: ['Control'] })
  assert.notEqual(await smokeCover.locator('.cover').evaluate((el) => getComputedStyle(el).outlineStyle), 'none', 'a selected cover should stand out')
  await shot('contrast-select')
  await page.getByRole('button', { name: 'List', exact: true }).click()
  assert.notEqual(await smokeCover.evaluate((el) => getComputedStyle(el).outlineStyle), 'none', 'a selected row should stand out')
  await shot('contrast-select-list')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Covers', exact: true }).click()
  await page.emulateMedia({ forcedColors: null })

  // Full screen, driven by a gamepad that isn't there.
  const isFull = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen())
  await nav('All games')
  await page.keyboard.press('F11')
  await page.waitForSelector('.shell[data-big]')
  assert.equal(await isFull(), true)
  await page.getByRole('button', { name: 'Leave full screen' }).waitFor()
  await page.evaluate(() => {
    globalThis.pad = { connected: true, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false })) }
    globalThis.padPolls = 0
    navigator.getGamepads = () => {
      globalThis.padPolls++
      return [globalThis.pad]
    }
    window.dispatchEvent(new Event('gamepadconnected'))
  })
  const padPress = async (button) => {
    // See the neutral state before pressing, especially when focus has just returned from a game.
    // A fixed delay can be shorter than one of the Windows runner's frames.
    for (const pressed of [false, true, false]) {
      const before = await page.evaluate(([b, down]) => {
        globalThis.pad.buttons[b].pressed = down
        return globalThis.padPolls
      }, [button, pressed])
      await page.waitForFunction((n) => globalThis.padPolls >= n + 2, before, { timeout: 5000 })
    }
  }
  await smokeCover.focus()
  const favorite = (await smokeGame()).favorite
  await padPress(3)
  await untilGame((g) => g.favorite !== favorite, 'Y should change the favourite')
  await page.getByText('Change page').waitFor()
  await padPress(9)
  await menu.getByRole('menuitem', { name: 'Details' }).waitFor()
  await padPress(5) // Changes no page while the menu is open.
  await padPress(1)
  await menu.waitFor({ state: 'detached' })
  assert.match(await current(), /All games/)
  await windowShot('full-screen')

  // The list and selecting by gamepad: A picks, X and Y keep still, and B ends the selection before it goes anywhere.
  await page.getByRole('button', { name: 'List', exact: true }).click()
  await fits('the list in full screen')
  await page.getByRole('button', { name: 'Select games' }).click()
  await smokeCover.focus()
  await padPress(0)
  await bar.getByText('1 selected').waitFor()
  await page.locator('.pad-hints').getByText('A Select').waitFor()
  assert.equal(await page.locator('.pad-hints').getByText('Favourite').count(), 0)
  const kept = (await smokeGame()).favorite
  await padPress(2)
  await padPress(3)
  await page.waitForTimeout(200)
  assert.deepEqual([(await state()).running, (await smokeGame()).favorite], [{}, kept])
  await windowShot('full-screen-select')
  await padPress(1)
  await bar.waitFor({ state: 'detached' })
  assert.match(await current(), /All games/)
  // X starts the focused game, and its menu stops it. Alpha is a copy of ping.
  await page.getByLabel('Filter games').fill('alpha')
  const alpha = page.locator('.cover-button', { hasText: 'Alpha' })
  await alpha.focus()
  await padPress(2)
  await waitForApp(async () => Object.keys((await state()).running).length === 1, 'the controller should launch the selected game')
  await page.locator('.cover-button', { hasText: 'Playing' }).waitFor({ timeout: 25_000 })
  await padPress(2) // Already open, so this does nothing.
  await alpha.focus()
  await padPress(9)
  await menu.getByRole('menuitem', { name: 'Stop', exact: true }).press('Enter')
  await dialog.getByRole('button', { name: 'Stop game' }).click()
  const forceIt = dialog.getByRole('button', { name: 'End it now' })
  let forceConfirmed = false
  await waitForApp(async () => {
    if (!Object.keys((await state()).running).length) return true
    if (!forceConfirmed && await forceIt.isVisible()) {
      await forceIt.click()
      forceConfirmed = true
    }
    return false
  }, 'the game should stop after controller confirmation', 90_000)
  assert.deepEqual((await state()).running, {})
  assert.equal(await page.getByRole('alert').count(), 0)
  await page.getByRole('button', { name: 'Covers', exact: true }).click()

  await page.getByLabel('Filter games').fill('smoke game')
  await padPress(8)
  await page.getByLabel('Find a game').waitFor()
  await padPress(1)
  await dialog.waitFor({ state: 'detached' })
  await padPress(4) // Back past the first page to the last.
  assert.match(await current(), /Settings/)
  await page.evaluate(() => { globalThis.pad.axes[3] = 1 })
  await page.waitForFunction(() => document.querySelector('main').scrollTop > 300)
  await page.evaluate(() => { globalThis.pad.axes[3] = 0 })
  await windowShot('full-screen-settings')
  // Left and right change the slider, and moving down keeps out of the side bar and off its way out.
  await slider.focus()
  await padPress(15)
  await sizeBecomes(172)
  await padPress(14)
  await sizeBecomes(168)
  await page.evaluate(() => document.activeElement.blur())
  for (let i = 0; i < 12; i++) {
    await padPress(13)
    assert.ok(await page.evaluate(() => !!document.activeElement.closest('main')), 'down should stay on the page')
  }
  await page.evaluate(() => { navigator.getGamepads = () => [] })
  await page.keyboard.press('F11')
  await page.waitForSelector('.shell:not([data-big])')
  await page.getByText('Change page').waitFor({ state: 'detached' })
  assert.equal(await isFull(), false)
  await page.waitForFunction(() => window.innerWidth === 1360 && window.innerHeight === 860)
  // On and off again, so that the game is as it was.
  if ((await smokeGame()).favorite !== wasFavorite) await page.evaluate(async ([id, on]) => window.obsidian.patchGame(id, { favorite: on }), [(await smokeGame()).id, wasFavorite])

  // Deleting a collection keeps its game.
  await nav('Tried: twice')
  await side.getByRole('button', { name: 'Options for Tried' }).click()
  await menu.getByRole('menuitem', { name: 'Delete collection' }).click()
  await dialog.getByRole('button', { name: 'Delete collection' }).click()
  await page.getByRole('heading', { name: 'All games' }).waitFor()
  await focused('All games')
  await openCover(page.locator('.cover-button', { hasText: 'Smoke Game' }))
  await page.keyboard.press('Escape')
  await page.getByLabel('Sort by').selectOption('size')
  await page.getByRole('button', { name: 'List', exact: true }).click()
  // The other way round than usual, whichever way the steps before left it.
  const turn = page.getByRole('button', { name: 'Size, Normal order' })
  if (await turn.count()) await turn.click()
  await page.getByRole('button', { name: 'Size, Reversed order' }).waitFor()
  await openCover(page.locator('.cover-button', { hasText: 'Smoke Game' }))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 30, y: 20, width: 1100, height: 700 }))
  // Closing Obsidian leaves no box, and still saves what was typed.
  await page.getByLabel('Notes').fill('Typed just before closing')

  assert.deepEqual(problems, [])
  await app.close()
  // The backup must already represent the last successful save, not the previous boot.
  // Remove only one owned picture from the disposable profile and verify it heals on reopen.
  const latestMirror = JSON.parse(readFileSync(join(dataDir, 'obsidian.json.bak'), 'utf8'))
  assert.equal(latestMirror.meta[smokeId].notes, 'Typed just before closing')
  assert.equal(latestMirror.settings.theme, 'daylight')
  const ownedCover = latestMirror.meta[smokeId].cover
  assert.equal(dirname(ownedCover), join(dataDir, 'covers'))
  const expectedCover = readFileSync(ownedCover)
  renameSync(ownedCover, join(out, 'missing-cover-fixture'))
  app = await launch()
  const second = await app.firstWindow()
  const again = await second.evaluate(() => window.obsidian.getState())
  assert.deepEqual(readFileSync(ownedCover), expectedCover, 'a missing managed picture should recover byte for byte')
  // The library and the window are as they were left.
  await second.locator('.grid.list').waitFor()
  assert.equal(await second.getByRole('combobox', { name: /Sort by/ }).inputValue(), 'size')
  await second.getByRole('button', { name: 'Size, Reversed order' }).waitFor()
  const { width, height } = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds())
  assert.deepEqual([width, height], [1100, 700])
  await second.waitForTimeout(500)
  await second.screenshot({ path: join(out, 'library-again.png') })
  assert.equal(again.settings.theme, 'daylight')
  assert.equal(again.settings.welcomed, true)
  await (await app.firstWindow()).locator('.shell').waitFor()
  assert.equal(await (await app.firstWindow()).locator('dialog').count(), 0, 'the welcome should not come back')
  assert.equal(again.games.filter((g) => g.title === 'Smoke Game').length, 1)
  assert.equal(again.games.find((g) => g.title === 'Smoke Game').notes, 'Typed just before closing')

  // Going back to a copy of the data restarts Obsidian. The new one would be out of reach here, so it isn't started.
  const noRestart = () => app.evaluate(({ app }) => { app.relaunch = () => {} })
  await noRestart()
  const libraryFile = join(out, 'library.json')
  await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }) }, libraryFile)
  await second.getByRole('button', { name: 'Settings', exact: true }).click()
  await second.getByRole('button', { name: 'Export library' }).click()
  await second.getByRole('status').getByText('Library saved').waitFor()
  const exported = JSON.parse(readFileSync(libraryFile, 'utf8'))
  assert.equal(Object.keys(exported.art).length, 2)
  assert.ok(!('helperPaths' in exported.settings || 'window' in exported))
  const gone = app.waitForEvent('close')
  await (await app.firstWindow()).evaluate(async () => {
    const copies = await window.obsidian.listDataCopies()
    await window.obsidian.restoreDataCopy(copies.at(-1).id)
  }).catch(() => {}) // Obsidian may be gone before it can answer.
  await gone
  assert.deepEqual(JSON.parse(readFileSync(join(dataDir, 'obsidian.json'), 'utf8')).manual, [])
  assert.ok(readdirSync(join(dataDir, 'backups')).some((name) => name.startsWith('obsidian-before-restore-')))

  // Without its games again, Obsidian gets them back from the library file. A program only comes along when it is ticked.
  app = await launch()
  const third = await app.firstWindow()
  await third.locator('.shell').waitFor()
  await noRestart()
  await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }) }, libraryFile)
  if (await third.getByRole('dialog').count()) await third.keyboard.press('Escape') // The copy may be from before the welcome.
  const importDialog = third.getByRole('dialog', { name: 'Import a library' })
  await third.getByRole('button', { name: 'Settings', exact: true }).click()
  await third.getByRole('button', { name: 'Import library' }).press('Enter')
  await importDialog.waitFor()
  await third.keyboard.press('Escape')
  await importDialog.waitFor({ state: 'detached' })
  assert.equal(await third.evaluate(() => document.activeElement.textContent), 'Import library', 'the focus should go back to the button')
  for (const theme of ['obsidian', 'midnight', 'ember', 'evergreen', 'neon', 'blackout', 'aurora', 'rosewood', 'graphite', 'daylight', 'frost', 'parchment', 'custom']) {
    await third.evaluate((name) => window.obsidian.updateSettings({ theme: name }), theme)
    await third.waitForFunction((name) => document.documentElement.dataset.theme === name, theme)
    if (await importDialog.count()) await third.screenshot({ path: join(out, `import-library-${theme}.png`) })
    else await third.keyboard.press('Enter')
    await importDialog.waitFor()
  }
  for (const language of ['de', 'fr', 'es', 'pt-BR', 'it', 'en']) {
    await third.evaluate((l) => window.obsidian.updateSettings({ language: l }), language)
    await third.waitForFunction((l) => document.documentElement.lang === l, language)
    assert.ok(await third.evaluate(() => { const el = document.querySelector('dialog'); return el.scrollWidth <= el.clientWidth }), `importing in ${language}`)
    await third.screenshot({ path: join(out, `import-library-${language}.png`) })
  }
  assert.equal(await importDialog.locator(':checked').count(), 1, 'only merging should be chosen at first')
  await importDialog.getByRole('radio', { name: /^Merge/ }).focus()
  await third.keyboard.press('ArrowDown')
  assert.ok(await importDialog.getByRole('radio', { name: /^Replace/ }).isChecked())
  await importDialog.getByRole('checkbox', { name: /Smoke Game/ }).press('Space')
  await third.screenshot({ path: join(out, 'import-library.png') })
  const over = app.waitForEvent('close')
  await importDialog.getByRole('button', { name: 'Import and restart' }).click().catch(() => {}) // It may be gone before it can answer.
  await over
  const back = JSON.parse(readFileSync(join(dataDir, 'obsidian.json'), 'utf8'))
  assert.deepEqual(back.manual.map((g) => g.title), ['Smoke Game'])
  const backMeta = back.meta[back.manual[0].id]
  assert.equal(backMeta.notes, 'Typed just before closing')
  assert.ok(!backMeta.options, 'the steps before and after should not come back from a file')
  assert.ok(existsSync(backMeta.cover) && existsSync(backMeta.hero))
  assert.equal(back.settings.theme, 'daylight')
  console.log('smoke test passed')
} catch (err) {
  // What Obsidian itself noticed often explains it.
  const log = join(dataDir, 'logs', 'obsidian.log')
  console.error(existsSync(log) ? readFileSync(log, 'utf8').slice(-6000) : 'Obsidian wrote no log.')
  throw err
} finally {
  await app.close()
}
