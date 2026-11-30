import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

test('Discover keeps exact arXiv matches through API outages and explains incomplete searches', async () => {
  test.setTimeout(60_000)
  const base = await mkdtemp(join(tmpdir(), 'pepe-discover-'))
  const env: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    ),
    PEPE_DATA_DIR: join(base, 'data'),
    PEPE_LIBRARY_DIR: join(base, 'papers'),
    PEPE_CODEX_BIN: resolve('tests/fixtures/codex.cjs'),
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.PEPE_DEV_URL
  const app = await electron.launch({ args: [resolve('.')], env })
  try {
    const [abstract, search] = await Promise.all(
      ['abstract', 'search'].map((name) =>
        readFile(resolve(`tests/fixtures/arxiv-${name}.html`), 'utf8'),
      ),
    )
    await app.evaluate(
      (_, fixtures) => {
        globalThis.fetch = async (input) => {
          const url = new URL(String(input))
          if (url.hostname === 'api.semanticscholar.org')
            return new Response(JSON.stringify({ citationCount: 128 }))
          if (url.hostname === 'api.crossref.org')
            return new Response(
              JSON.stringify({
                message: {
                  items: [{ DOI: '10.1000/example', title: ['Crossref fallback example'] }],
                },
              }),
            )
          if (url.pathname === '/abs/2602.19999') return new Response('Not found', { status: 404 })
          if (url.pathname.startsWith('/abs/2602.18882')) return new Response(fixtures.abstract)
          if (url.pathname === '/search/' && url.searchParams.get('query') === 'SceneTok')
            return new Response(fixtures.search)
          return new Response('Service unavailable', { status: 503 })
        }
      },
      { abstract, search },
    )
    const page = await app.firstWindow()
    await page.getByRole('button', { name: 'Discover', exact: true }).click()
    const submit = page.getByRole('button', { name: 'Search', exact: true })
    const searchStatus = page.getByRole('region', { name: 'Papers' }).getByRole('status')
    await expect(submit).toBeDisabled()
    const find = async (query: string) => {
      await page.getByRole('textbox', { name: 'Search online papers' }).fill(query)
      await submit.click()
      await expect(submit).toBeEnabled()
    }
    await find('2602.18882')
    await expect(page.locator('.search-paper')).toHaveCount(1)
    await expect(page.locator('.search-paper h2')).toContainText('SceneTok:')
    await expect(page.locator('.result-meta')).toContainText('arXiv:2602.18882')
    await expect(page.locator('.result-meta')).toContainText('128 citations')
    await expect(page.locator('.result-meta')).toContainText('2026-02-21')
    await expect(page.getByRole('button', { name: 'Open', exact: true })).toBeEnabled()
    await find('arXiv:2602.18882v1')
    await expect(page.locator('.result-meta')).toContainText('arXiv:2602.18882v1')
    await find('SceneTok')
    await expect(page.locator('.search-paper h2')).toContainText('SceneTok:')
    await expect(page.locator('.result-meta')).toContainText('arXiv:')
    await expect(searchStatus).toHaveCount(0)
    await find('Unknown search')
    await expect(searchStatus).toContainText('arXiv search is temporarily unavailable')
    await expect(page.locator('.result-meta')).toContainText('Crossref')
    await find('arXiv:2602.18883')
    await expect(page.getByRole('alert')).toContainText('Could not load arXiv:2602.18883')
    await expect(page.locator('.search-paper')).toHaveCount(0)
    await expect(searchStatus).toHaveCount(0)
    await find('2602.19999')
    await expect(page.getByRole('heading', { name: 'No papers found.' })).toBeVisible()
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.locator('.search-paper')).toHaveCount(0)
  } finally {
    await app.close()
    await rm(base, { recursive: true, force: true })
  }
})
