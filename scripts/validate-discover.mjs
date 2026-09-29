import { _electron as electron, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Live arXiv search and PDF opening, isolated from the user's library and account.
const executablePath = resolve(process.argv[2] || 'release/mac-arm64/Pepe.app/Contents/MacOS/Pepe')
const base = await mkdtemp(join(tmpdir(), 'pepe-discover-live-'))
const env = {
  ...process.env,
  PEPE_DATA_DIR: join(base, 'data'),
  PEPE_LIBRARY_DIR: join(base, 'papers'),
  PEPE_CODEX_BIN: resolve('tests/fixtures/codex.cjs'),
}
delete env.ELECTRON_RUN_AS_NODE
delete env.PEPE_DEV_URL
const report = { generatedAt: new Date().toISOString(), executablePath, checks: [] }
let app
try {
  app = await electron.launch({ executablePath, args: [], env })
  report.runtime = await app.evaluate(({ app }) => ({
    packaged: app.isPackaged,
    version: app.getVersion(),
  }))
  assert.equal(report.runtime.packaged, true)
  const page = await app.firstWindow()
  await page.evaluate(() => window.pepe.invoke('settings/save', { autoSummary: false }))
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.getByRole('button', { name: 'Discover', exact: true }).click()
  for (const query of [
    '2602.18882',
    'arXiv:2602.18882',
    'https://arxiv.org/abs/2602.18882',
    'SceneTok',
  ]) {
    const start = Date.now()
    await page.getByRole('textbox', { name: 'Search online papers' }).fill(query)
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Search', exact: true })).toBeEnabled({
      timeout: 30_000,
    })
    await expect(page.locator('.search-paper')).toHaveCount(1)
    await expect(page.locator('.search-paper h2')).toHaveText(
      'SceneTok: A Compressed, Diffusable Token Space for 3D Scenes',
    )
    await expect(page.locator('.result-meta')).toContainText('arXiv:2602.18882')
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByRole('region', { name: 'Papers' }).getByRole('status')).toHaveCount(0)
    const check = {
      query,
      elapsedMs: Date.now() - start,
      result: await page.locator('.search-paper h2').innerText(),
    }
    report.checks.push(check)
    console.log(JSON.stringify(check))
  }
  await mkdir('artifacts', { recursive: true })
  await page.screenshot({ path: 'artifacts/discover-arxiv.png' })
  await page.getByRole('button', { name: 'Download', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Downloaded', exact: true })).toBeDisabled({
    timeout: 90_000,
  })
  await page.getByRole('textbox', { name: 'Search online papers' }).fill('2602.18882')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Downloaded', exact: true })).toBeDisabled()
  await page.screenshot({ path: 'artifacts/discover-downloaded-live.png' })
  report.checks.push({ savedDownloadRecognizedById: true, repeatDownloadDisabled: true })
  await page.getByRole('button', { name: 'Open', exact: true }).click()
  await expect(page.locator('.pdf-page canvas').first()).toBeVisible({ timeout: 90_000 })
  const paper = await page.evaluate(async () => {
    const library = await window.pepe.invoke('library/state')
    const paper = library.papers.find((paper) => /SceneTok/.test(paper.title))
    const index = await window.pepe.invoke('paper/index', { id: paper.id })
    return { title: paper.title, pages: index.pages.length, saved: paper.saved }
  })
  assert.ok(paper.pages > 0)
  assert.equal(paper.saved, true)
  report.checks.push({ openedPdf: true, ...paper })
  await page.screenshot({ path: 'artifacts/discover-arxiv-open.png' })
  await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+Shift+h`)
  await expect(page.locator('.dashboard')).toBeVisible()
  await page.evaluate(() =>
    window.pepe.invoke('library/folder', { operation: 'create', name: 'World models/Influential' }),
  )
  const folder = page.getByRole('button', { name: 'World models/Influential', exact: true })
  await expect(folder).toBeVisible()
  await page.locator('.library-paper').dragTo(folder)
  await expect(page.locator('.library-paper')).toContainText('World models/Influential')
  await expect(
    page.getByRole('button', { name: 'World models', exact: true }).locator('.folder-count'),
  ).toHaveText('1')
  await page.screenshot({ path: 'artifacts/library-drag-live.png' })
  report.checks.push({ draggedToNestedFolder: true, ancestorCountUpdated: true })
  assert.deepEqual(errors, [])
  report.passed = true
  await writeFile(
    'artifacts/discover-package-validation.json',
    JSON.stringify(report, null, 2) + '\n',
  )
  console.log(JSON.stringify(report, null, 2))
} finally {
  await app?.close()
  await rm(base, { recursive: true, force: true })
}
