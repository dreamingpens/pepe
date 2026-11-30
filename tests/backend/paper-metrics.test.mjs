import test from 'node:test'
import assert from 'node:assert/strict'
import { PaperMetrics, rankPapers } from '../../electron/paper-metrics.mjs'

test('citations rank descending, then publication day, with unknown counts last', () => {
  const papers = [
    { id: 'unknown', publishedAt: '2026-01-01' },
    { id: 'zero', citationCount: 0 },
    { id: 'older', citationCount: 20, publishedAt: '2025-01-01' },
    { id: 'newer', citationCount: 20, publishedAt: '2025-10-01' },
    { id: 'classic', citationCount: 100, publishedAt: '2017-01-01' },
  ]
  assert.deepEqual(
    rankPapers(papers).map((p) => p.id),
    ['classic', 'newer', 'older', 'zero', 'unknown'],
  )
  assert.equal(papers[0].id, 'unknown')
})

test('exact arXiv IDs share a version-independent cached count, including zero', async () => {
  let calls = 0
  const metrics = new PaperMetrics({
    fetcher: async (url) => {
      calls++
      assert.match(decodeURIComponent(url), /ARXIV:2602.18882\?fields=citationCount$/)
      return JSON.stringify({ citationCount: 0 })
    },
  })
  const [paper] = await metrics.enrich([{ id: '2602.18882v2' }])
  assert.equal(paper.citationCount, 0)
  assert.equal(paper.citationSource, 'Semantic Scholar')
  assert.ok(paper.citationUpdatedAt)
  await metrics.enrich([{ sourceUrl: 'https://arxiv.org/pdf/2602.18882v1' }])
  assert.equal(calls, 1)
})

test('outages preserve stale metrics and never manufacture zeros or title matches', async () => {
  let calls = 0
  const metrics = new PaperMetrics({
    fetcher: async () => {
      calls++
      throw new Error('429')
    },
  })
  const papers = [
    { id: '2602.18882', citationCount: 42, citationUpdatedAt: 1 },
    { id: 'local-uuid', title: 'Ambiguous title' },
  ]
  assert.deepEqual(await metrics.enrich(papers), papers)
  assert.equal(calls, 1)
  assert.deepEqual(await metrics.enrich([{ id: '2602.18882' }]), [{ id: '2602.18882' }])
  assert.equal(calls, 1)
})

test('invalid provider counts remain unknown', async () => {
  for (const citationCount of [null, -1, '5', 1.2]) {
    const metrics = new PaperMetrics({ fetcher: async () => JSON.stringify({ citationCount }) })
    assert.equal((await metrics.enrich([{ id: '2602.18882' }]))[0].citationCount, undefined)
  }
})
