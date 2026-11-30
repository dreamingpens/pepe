import { _electron as electron, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const executablePath = resolve(process.argv[2] || 'release/mac-arm64/Pepe.app/Contents/MacOS/Pepe')
const temporary = await mkdtemp(join(tmpdir(), 'pepe-package-'))
const env = {
  ...process.env,
  PEPE_DATA_DIR: join(temporary, 'data'),
  PEPE_LIBRARY_DIR: join(temporary, 'papers'),
  PEPE_CODEX_BIN: resolve('tests/fixtures/codex.cjs'),
}
delete env.ELECTRON_RUN_AS_NODE
delete env.PEPE_DEV_URL
let application
const report = { generatedAt: new Date().toISOString(), executablePath, checks: [] }
const errors = []
async function launch() {
  application = await electron.launch({ executablePath, args: [], cwd: temporary, env })
  const page = await application.firstWindow()
  page.on('pageerror', (error) => errors.push(error.message))
  return page
}
try {
  let page = await launch()
  report.runtime = await application.evaluate(({ app }) => ({
    packaged: app.isPackaged,
    version: app.getVersion(),
    arch: process.arch,
  }))
  assert.equal(report.runtime.packaged, true)
  await page.getByRole('button', { name: 'Read the sample paper' }).click()
  await expect(page.locator('.pdf-page canvas').first()).toBeVisible()
  const indexed = await page.evaluate(async () => {
    const state = await window.pepe.invoke('library/state')
    const paper = state.papers[0]
    const index = await window.pepe.invoke('paper/index', { id: paper.id })
    return { pages: index.pages.length, references: index.references.length }
  })
  assert.equal(indexed.pages, 15)
  assert.ok(indexed.references > 0)
  report.checks.push({ name: 'Bundled PDF, text layer and background index', ...indexed })

  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
  await application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(720, 760),
  )
  const firstPage = page.locator('[data-page-number="1"]')
  await expect.poll(async () => (await firstPage.boundingBox()).width).toBeLessThan(720)
  const fittedWidth = (await firstPage.boundingBox()).width
  await page.keyboard.press(`${modifier}+=`)
  await expect
    .poll(async () => (await firstPage.boundingBox()).width)
    .toBeCloseTo(fittedWidth * 1.1, 0)
  await page.keyboard.press(`${modifier}+-`)
  await expect.poll(async () => (await firstPage.boundingBox()).width).toBeCloseTo(fittedWidth, 0)
  report.checks.push({ name: 'Half-screen paper zoom responds to plus and minus' })
  await page.keyboard.press(`${modifier}+Shift+f`)
  await expect(page.locator('.focus-band')).toHaveAttribute('data-focus-line', 'p1-l26')
  await expect(page.getByRole('main')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.locator('.focus-band')).toHaveAttribute('data-focus-line', 'p1-l27')
  await page.keyboard.press(`${modifier}+l`)
  await expect(page.locator('.selected-passage blockquote')).toHaveText(
    await page.locator('.focus-band').getAttribute('data-focus-text'),
  )
  report.checks.push({
    name: 'Packaged focus mode, one-line movement, and focused passage in assistant',
  })
  await page.getByRole('textbox', { name: 'Ask about this paper' }).fill('comparison regression')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.getByRole('table').getByRole('columnheader')).toHaveCount(4)
  await expect(page.getByRole('table').locator('.katex')).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)
  report.checks.push({ name: 'Packaged Markdown tables, math and source links', columns: 4 })
  await page.keyboard.press('Escape')
  await page.keyboard.press(`${modifier}+Shift+f`)
  await expect(page.locator('.reading-focus-mask')).toHaveCount(0)
  await application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1440, 960),
  )

  // Exercise the packaged worker and native canvas, including its unpacked binary.
  const imageBytes = await application.evaluate(async ({ app }) => {
    const packagedRequire = process
      .getBuiltinModule('module')
      .createRequire(`${app.getAppPath()}/package.json`)
    const { PdfPool } = packagedRequire('./electron/pdf-pool.mjs')
    const pool = new PdfPool()
    try {
      const image = await pool.run(
        'render',
        `${app.getAppPath()}/dist/attention-is-all-you-need.pdf`,
        1,
      )
      return image.byteLength
    } finally {
      pool.close()
    }
  })
  assert.ok(imageBytes > 10_000)
  report.checks.push({ name: 'Packaged native PDF image rendering', imageBytes })

  await page.getByRole('button', { name: 'Open reading controls' }).click()
  await page.getByRole('button', { name: 'Save paper', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Save paper', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '4 stars', exact: true }).click()
  await expect(page.getByRole('button', { name: '4 stars', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await page.getByRole('textbox', { name: 'Short review' }).fill('Packaged app verification.')
  await page.getByRole('button', { name: 'Save review', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Save review', exact: true })).toHaveCount(0)
  const highlights = page.getByRole('region', { name: 'Highlights', exact: true })
  await highlights.locator('summary').click()
  await highlights.getByRole('button', { name: 'Suggest AI highlights' }).click()
  await expect(highlights.locator('li[data-origin="ai"]')).toHaveCount(6)
  await page.keyboard.press('Escape')
  const mark = await page.locator('.persistent-highlight').first().boundingBox()
  assert.ok(mark)
  await page.mouse.click(mark.x + mark.width / 2, mark.y + mark.height / 2)
  const actions = page.getByRole('dialog', { name: 'Highlight actions' })
  await expect(actions).toBeVisible()
  await mkdir(resolve('artifacts'), { recursive: true })
  await page.screenshot({ path: resolve('artifacts/packaged-app.png') })
  await actions.getByRole('button', { name: /Delete highlight:/ }).click()
  await expect(page.locator('.persistent-highlight')).toHaveCount(5)
  report.checks.push({
    name: 'Codex protocol fixture, AI highlights and inline deletion',
    remaining: 5,
  })

  await page.getByRole('button', { name: 'Open reading controls' }).click()
  await highlights.locator('summary').click()
  await page.getByLabel('AI highlight style').selectOption('sections')
  await page.getByLabel('Sentences per section').selectOption('2')
  await page.getByLabel('AI highlight color').selectOption('green')
  await page.getByRole('button', { name: 'Refresh AI highlights' }).click()
  await expect(highlights.locator('li[data-origin="ai"]')).toHaveCount(16)
  report.checks.push({
    name: 'Custom AI highlights cover eight sections with two verified passages each',
    count: 16,
  })

  await application.close()
  application = null
  page = await launch()
  await page.locator('.library-paper').click()
  await expect(page.getByRole('textbox', { name: 'Short review' })).toHaveValue(
    'Packaged app verification.',
  )
  await expect(page.getByRole('button', { name: '4 stars', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  const state = await page.evaluate(() => window.pepe.invoke('library/state'))
  assert.equal(state.papers[0].highlights.length, 16)
  assert.equal(state.papers[0].aiHighlightOptions.mode, 'sections')
  assert.equal(state.papers[0].aiHighlightOptions.perSection, 2)
  assert.equal(state.papers[0].aiHighlightOptions.color, 'green')
  report.checks.push({
    name: 'Saved paper, rating, review, highlights and AI settings survive restart',
  })
  assert.deepEqual(errors, [])
  report.passed = true
  await writeFile(
    resolve('artifacts/package-validation.json'),
    JSON.stringify(report, null, 2) + '\n',
  )
  console.log(JSON.stringify(report, null, 2))
} finally {
  if (application) await application.close()
  await rm(temporary, { recursive: true, force: true })
}
