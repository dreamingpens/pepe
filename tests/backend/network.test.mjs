import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { exactArxivId, paperUrl, searchArxiv, searchPapers } from '../../electron/network.mjs'

const fixture = (name) => readFile(new URL(`../fixtures/arxiv-${name}`, import.meta.url), 'utf8')
const [abstract, search, api] = await Promise.all(
  ['abstract.html', 'search.html', 'api.xml'].map(fixture),
)
const options = (fetcher, extra = {}) => ({ fetcher, requestIntervalMs: 0, ...extra })
const unavailable = () => Object.assign(new Error('Source unavailable'), { status: 503 })
const crossref = JSON.stringify({
  message: { items: [{ DOI: '10.1000/example', title: ['Crossref fallback example'] }] },
})

test('arXiv IDs accept prefixes, old-style IDs, versions, URLs and DOIs without matching unrelated text', () => {
  for (const input of [
    '2602.18882',
    ' arXiv: 2602.18882 ',
    'https://arxiv.org/abs/2602.18882',
    'https://arxiv.org/pdf/2602.18882.pdf',
    'https://export.arxiv.org/html/2602.18882',
    'https://doi.org/10.48550/arXiv.2602.18882',
    '10.48550/arXiv.2602.18882',
  ]) {
    assert.equal(exactArxivId(input), '2602.18882', input)
    assert.equal(paperUrl(input), 'https://arxiv.org/pdf/2602.18882', input)
  }
  assert.equal(exactArxivId('https://arxiv.org/pdf/2602.18882v1.pdf?download=1'), '2602.18882v1')
  assert.equal(exactArxivId('arXiv:hep-th/9901001v2'), 'hep-th/9901001v2')
  assert.equal(exactArxivId('arXiv:math.GT/0309136'), 'math.GT/0309136')
  for (const input of [
    'SceneTok',
    'SceneTok 2602.18882',
    'https://example.com/2602.18882',
    '2602.188820',
    'https://arxiv.org.evil.test/abs/2602.18882',
  ])
    assert.equal(exactArxivId(input), null)
})

test('ID discovery returns the exact paper without the search API or Crossref, and caches equivalent inputs', async () => {
  const calls = []
  const fetcher = async (url) => {
    calls.push(url)
    assert.equal(url, 'https://arxiv.org/abs/2602.18882')
    return abstract
  }
  for (const query of ['2602.18882', 'arXiv:2602.18882', 'https://arxiv.org/pdf/2602.18882']) {
    const { results, notice } = await searchPapers(query, options(fetcher))
    assert.equal(results.length, 1)
    assert.equal(results[0].id, '2602.18882')
    assert.match(results[0].title, /^SceneTok:/)
    assert.equal(results[0].authors, 'Mohammad Asim, Christopher Wewer, Jan Eric Lenssen')
    assert.equal(results[0].abstract, 'Sample abstract: tokens & geometry.')
    assert.equal(results[0].year, '2026')
    assert.equal(results[0].publishedAt, '2026-02-21')
    assert.equal(results[0].pdfUrl, 'https://arxiv.org/pdf/2602.18882')
    assert.equal(notice, undefined)
  }
  assert.equal(calls.length, 1)
  const version = await searchPapers(
    '2602.18882v1',
    options(async (url) => {
      assert.equal(url, 'https://arxiv.org/abs/2602.18882v1')
      return abstract
    }),
  )
  assert.equal(version.results[0].pdfUrl, 'https://arxiv.org/pdf/2602.18882v1')
})

test('ID lookup uses id_list if the abstract page fails, and rejects a different paper or version', async () => {
  const result = await searchPapers(
    'arXiv:2602.18882v2',
    options(async (input) => {
      const url = new URL(input)
      if (url.pathname.startsWith('/abs/')) return abstract.replace('2602.18882', '2602.18883')
      assert.equal(url.searchParams.get('id_list'), '2602.18882v2')
      assert.equal(url.searchParams.has('search_query'), false)
      return api
    }),
  )
  assert.equal(result.results[0].id, '2602.18882v2')
  const mismatch = await searchPapers(
    '2602.18882v1',
    options(async (url) => {
      if (url.includes('/abs/')) throw unavailable()
      return api
    }),
  )
  assert.deepEqual(mismatch.results, [])
})

test('an absent or unavailable exact ID never turns into unrelated Crossref results', async () => {
  const absent = await searchPapers(
    '2602.18882',
    options(async (url) => {
      assert.match(url, /arxiv\.org\/abs\//)
      throw Object.assign(new Error('Not found'), { status: 404 })
    }),
  )
  assert.deepEqual(absent.results, [])
  let calls = 0
  await assert.rejects(
    searchPapers(
      '2602.18882',
      options(async (url) => {
        assert.ok(!url.includes('crossref'))
        calls++
        throw unavailable()
      }),
    ),
    /Could not load arXiv:2602\.18882/,
  )
  assert.equal(calls, 2)
})

test('title discovery recovers arXiv results from the website after API errors, invalid responses, and empty feeds', async () => {
  for (const response of [
    unavailable(),
    '<html>Service unavailable</html>',
    '<feed xmlns="http://www.w3.org/2005/Atom"/>',
    '<feed><entry><id>http://arxiv.org/api/errors#bad_query</id></entry></feed>',
  ]) {
    const calls = []
    const { results, notice } = await searchPapers(
      'SceneTok',
      options(async (input) => {
        const url = new URL(input)
        calls.push(url)
        if (url.hostname === 'export.arxiv.org') {
          if (response instanceof Error) throw response
          return response
        }
        assert.equal(url.hostname, 'arxiv.org')
        assert.equal(url.searchParams.get('query'), 'SceneTok')
        return search
      }),
    )
    assert.equal(calls.length, 2)
    assert.equal(results.length, 1)
    assert.equal(results[0].source, 'arXiv')
    assert.equal(results[0].year, '2026')
    assert.equal(results[0].publishedAt, '2026-02-26')
    assert.equal(results[0].abstract, 'Sample abstract: tokens & geometry.')
    assert.equal(notice, undefined)
  }
})

test('a slow API yields to the arXiv website; citation title-only searches keep their field', async () => {
  const results = await searchArxiv(
    'SceneTok',
    options(
      async (input, { signal }) => {
        const url = new URL(input)
        if (url.hostname === 'export.arxiv.org') {
          assert.equal(url.searchParams.get('search_query'), 'ti:"SceneTok"')
          return new Promise((_, reject) => {
            const timer = setTimeout(() => reject(new Error('The request never timed out')), 1000)
            signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer)
                reject(signal.reason)
              },
              { once: true },
            )
          })
        }
        assert.equal(url.searchParams.get('searchtype'), 'title')
        return search
      },
      { titleOnly: true, timeoutMs: 20 },
    ),
  )
  assert.equal(results[0].source, 'arXiv')
})

test('Crossref results explicitly report an arXiv outage and successful empty searches remain distinct', async () => {
  const outage = await searchPapers(
    'SceneTok',
    options(async (url) => {
      if (url.includes('crossref')) return crossref
      throw unavailable()
    }),
  )
  assert.equal(outage.results[0].source, 'Crossref')
  assert.match(outage.notice, /arXiv search is temporarily unavailable/)
  const empty = await searchPapers(
    'Unknown paper',
    options(async (url) => {
      if (url.includes('api/query')) return '<feed xmlns="http://www.w3.org/2005/Atom"/>'
      if (url.includes('/search/')) return '<main>Sorry, your query returned no results</main>'
      return JSON.stringify({ message: { items: [] } })
    }),
  )
  assert.deepEqual(empty, { results: [], notice: '' })
  await assert.rejects(
    searchPapers(
      'SceneTok',
      options(async () => {
        throw unavailable()
      }),
    ),
    /temporarily unavailable/,
  )
})

test('cancelled searches do not contact fallback providers or reuse cached results', async () => {
  const controller = new AbortController()
  let calls = 0
  const fetcher = async () => {
    calls++
    controller.abort(new Error('Cancelled by reader'))
    throw controller.signal.reason
  }
  await assert.rejects(
    searchPapers('SceneTok', options(fetcher, { signal: controller.signal })),
    /Cancelled by reader/,
  )
  assert.equal(calls, 1)
  await assert.rejects(
    searchPapers('2602.18882', options(fetcher, { signal: controller.signal })),
    /Cancelled by reader/,
  )
  assert.equal(calls, 1)
  assert.deepEqual(await searchPapers('  ', options(fetcher)), { results: [] })
})
