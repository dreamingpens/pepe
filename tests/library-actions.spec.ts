import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { LibraryState } from '../src/types'

test('downloaded papers stay marked, open locally, move by drag, and can be trashed', async () => {
  test.setTimeout(60_000)
  const base = await mkdtemp(join(tmpdir(), 'pepe-library-actions-'))
  const env: Record<string, string> = Object.fromEntries(
    Object.entries(process.env).filter(
      (item): item is [string, string] => typeof item[1] === 'string',
    ),
  )
  Object.assign(env, {
    PEPE_DATA_DIR: join(base, 'data'),
    PEPE_LIBRARY_DIR: join(base, 'papers'),
    PEPE_CODEX_BIN: resolve('tests/fixtures/codex.cjs'),
  })
  delete env.ELECTRON_RUN_AS_NODE
  delete env.PEPE_DEV_URL
  const [abstract, api, pdf] = await Promise.all([
    readFile('tests/fixtures/arxiv-abstract.html', 'utf8'),
    readFile('tests/fixtures/arxiv-api.xml', 'utf8'),
    readFile('public/attention-is-all-you-need.pdf'),
  ])
  let app: ElectronApplication | undefined
  let launches = 0
  const start = async () => {
    const restarted = launches++ > 0
    app = await electron.launch({ args: [resolve('.')], env })
    await app.evaluate(
      async ({ shell, dialog }, fixtures) => {
        const fs = process.getBuiltinModule('node:fs/promises')
        const path = process.getBuiltinModule('node:path')
        const root = await fs.realpath(fixtures.base)
        await fs.mkdir(path.join(root, 'Trash'), { recursive: true })
        shell.trashItem = async (source) => {
          if (!source.startsWith(root + '/'))
            throw new Error('Test cannot trash files outside its fixture')
          await fs.rename(source, path.join(root, 'Trash', path.basename(source)))
        }
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [path.join(root, 'mobile-export')],
        })
        let downloads = 0
        globalThis.fetch = async (input) => {
          const url = new URL(String(input))
          if (url.hostname === 'api.semanticscholar.org')
            return new Response(JSON.stringify({ citationCount: 128 }))
          if (url.pathname.startsWith('/pdf/')) {
            downloads++
            // A second PDF request would violate local reuse, even after restart.
            if (downloads > 1 || fixtures.restarted) throw new Error('PDF was downloaded twice')
            return new Response(Buffer.from(fixtures.pdf, 'base64'), {
              headers: { 'content-type': 'application/pdf' },
            })
          }
          return new Response(url.pathname.startsWith('/abs/') ? fixtures.abstract : fixtures.api)
        }
      },
      { base, abstract, api, pdf: pdf.toString('base64'), restarted },
    )
    const page = await app.firstWindow()
    await page.evaluate(() => window.pepe!.invoke('settings/save', { autoSummary: false }))
    return page
  }
  const find = async (page: Page, query: string) => {
    await page.getByRole('button', { name: 'Discover', exact: true }).click()
    await page.getByRole('textbox', { name: 'Search online papers' }).fill(query)
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Search', exact: true })).toBeEnabled()
  }
  try {
    let page = await start()
    await find(page, 'SceneTok')
    await page.getByRole('button', { name: 'Download', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Downloaded', exact: true })).toBeDisabled()
    const state = await page.evaluate(() => window.pepe!.invoke<LibraryState>('library/state'))
    expect(state.papers).toHaveLength(1)
    expect(state.papers[0].citationCount).toBe(128)
    expect(state.papers[0].sourceUrl).toBe('https://arxiv.org/pdf/2602.18882v2')
    await find(page, '2602.18882')
    await expect(page.getByRole('button', { name: 'Downloaded', exact: true })).toBeDisabled()
    await page.screenshot({ path: 'artifacts/discover-downloaded.png' })
    await page.getByRole('button', { name: 'Open', exact: true }).click()
    await expect(page.locator('.pdf-page canvas').first()).toBeVisible()
    await page.getByRole('button', { name: 'Share paper' }).click()
    await expect(page.locator('.share-url')).toHaveText('arxiv.org/abs/2602.18882')
    await page.screenshot({ path: 'artifacts/share-menu.png' })
    await page.getByRole('menuitem', { name: 'Copy arXiv link' }).click()
    await expect(page.getByRole('menuitem', { name: 'Copied' })).toBeVisible()
    expect(await app!.evaluate(({ clipboard }) => clipboard.readText())).toBe(
      'https://arxiv.org/abs/2602.18882',
    )
    await expect(page.getByRole('menu')).toHaveCount(0)
    await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+Shift+h`)
    await expect(page.locator('.dashboard')).toBeVisible()
    await expect(page.locator('.library-paper')).toContainText('128 citations')
    await page.getByRole('button', { name: 'Export for iPhone', exact: true }).click()
    await expect(page.locator('.folder-bottom [role="status"]')).toContainText('Exported 1 papers')
    const mobile = JSON.parse(
      await readFile(join(base, 'mobile-export', 'pepe-library.json'), 'utf8'),
    )
    expect(mobile.papers[0].citationCount).toBe(128)
    expect(mobile.papers[0].path).toBeUndefined()
    expect(
      (await readFile(join(base, 'mobile-export', mobile.papers[0].file)))
        .subarray(0, 4)
        .toString(),
    ).toBe('%PDF')
    await page.evaluate(() =>
      window.pepe!.invoke('library/folder', {
        operation: 'create',
        name: 'World models/Influential',
      }),
    )
    const card = page.locator('.library-paper')
    const target = page.getByRole('button', { name: 'World models/Influential', exact: true })
    await expect(target).toBeVisible()
    const labelLeft = async (name: string | RegExp) => {
      const label = page.getByRole('button', { name, exact: true }).locator('span').first()
      return (await label.boundingBox())!.x
    }
    const level = await labelLeft('Unfiled')
    expect(await labelLeft('citations')).toBe(level)
    expect(await labelLeft('World models')).toBe(level)
    expect(await labelLeft(/^All papers/)).toBeLessThan(level)
    expect(await labelLeft('World models/Influential')).toBeGreaterThan(level)
    await card.dragTo(target)
    await expect(card).toContainText('World models/Influential')
    await expect(
      page.getByRole('button', { name: 'World models', exact: true }).locator('.folder-count'),
    ).toHaveText('1')
    await expect(target.locator('.folder-count')).toHaveText('1')
    await expect(
      page.getByRole('button', { name: /^Unfiled/ }).locator('.folder-count'),
    ).toHaveText('0')
    await card.dragTo(page.getByRole('button', { name: /^Unfiled/ }))
    await expect(card).toContainText('Unfiled')
    await expect(target.locator('.folder-count')).toHaveText('0')
    await card.dragTo(target)
    await expect(card).toContainText('World models/Influential')
    await card.dragTo(page.getByRole('button', { name: 'citations', exact: true }))
    await expect(card).toContainText('World models/Influential')
    await page.screenshot({ path: 'artifacts/library-drag-and-trash.png' })
    await app!.close()
    app = undefined
    page = await start()
    await expect(page.locator('.library-paper')).toContainText('128 citations')
    await find(page, 'arXiv:2602.18882')
    await expect(page.getByRole('button', { name: 'Downloaded', exact: true })).toBeDisabled()
    await page.getByRole('button', { name: 'Your papers', exact: true }).click()
    await page.locator('.library-paper').click()
    await page.getByRole('button', { name: 'Move to Trash', exact: true }).click()
    await expect(page.locator('.library-paper')).toHaveCount(0)
    await expect(page.getByRole('complementary', { name: 'Paper summary' })).toHaveCount(0)
    expect(await readdir(join(base, 'Trash'))).toHaveLength(0)
    await app!.close()
    app = undefined
    page = await start()
    await page.getByRole('button', { name: 'Trash', exact: true }).click()
    const restoredTitle = await page.locator('.library-paper h2').innerText()
    await expect(page.locator('.library-paper')).toContainText('World models/Influential')
    await page.getByRole('button', { name: 'Restore ' + restoredTitle }).click()
    await page.getByRole('button', { name: 'World models/Influential', exact: true }).click()
    await expect(page.locator('.library-paper h2')).toHaveText(restoredTitle)
    await page.getByRole('button', { name: 'Move ' + restoredTitle + ' to Trash' }).click()
    await page.getByRole('button', { name: 'Trash', exact: true }).click()
    await page.getByRole('button', { name: 'Empty Trash' }).click()
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.locator('.library-paper h2')).toHaveText(restoredTitle)
    await page.getByRole('button', { name: 'Empty Trash' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Empty Trash' }).click()
    await expect(page.locator('.library-paper')).toHaveCount(0)
    expect(await readdir(join(base, 'Trash'))).toHaveLength(1)
    await expect(
      page.getByRole('button', { name: 'World models', exact: true }).locator('.folder-count'),
    ).toHaveText('0')
    await find(page, '2602.18882')
    await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeEnabled()
    await expect(page.getByRole('button', { name: 'Downloaded', exact: true })).toHaveCount(0)
    const after = await page.evaluate(() => window.pepe!.invoke<LibraryState>('library/state'))
    expect(after.papers).toHaveLength(0)
  } finally {
    await app?.close()
    await rm(base, { recursive: true, force: true })
  }
})
