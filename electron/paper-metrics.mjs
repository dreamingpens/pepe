import { exactArxivId, fetchPublic } from './network.mjs'

const DAY = 86_400_000
export const validCitationCount = (value) => Number.isSafeInteger(value) && value >= 0
export function rankPapers(papers) {
  const count = (paper) => (validCitationCount(paper.citationCount) ? paper.citationCount : -1)
  const date = (paper) => Date.parse(paper.publishedAt || paper.year || '') || 0
  return [...papers].sort((a, b) => count(b) - count(a) || date(b) - date(a))
}

// Exact identifiers only: title similarity must not attach another paper's metrics.
export class PaperMetrics {
  constructor({ fetcher = fetchPublic, timeoutMs = 5000 } = {}) {
    this.fetcher = fetcher
    this.timeoutMs = timeoutMs
    this.cache = new Map()
  }
  async enrich(papers) {
    const signal = AbortSignal.timeout(this.timeoutMs)
    let next = 0
    const results = [...papers]
    await Promise.all(
      Array.from({ length: Math.min(3, papers.length) }, async () => {
        while (next < papers.length) {
          const index = next++
          const paper = papers[index]
          if (validCitationCount(paper.citationCount) && Date.now() - paper.citationUpdatedAt < DAY)
            continue
          const arxiv = [paper.sourceUrl, paper.pdfUrl, paper.url, paper.filename, paper.id]
            .filter(Boolean)
            .map(exactArxivId)
            .find(Boolean)
          const identifier = arxiv
            ? `ARXIV:${arxiv.replace(/v\d+$/, '')}`
            : paper.source === 'Crossref'
              ? `DOI:${paper.id}`
              : null
          if (!identifier || signal.aborted) continue
          let cached = this.cache.get(identifier)
          if (!cached || cached.expires < Date.now()) {
            const promise = this.lookup(identifier, signal)
            cached = { promise, expires: Date.now() + 60_000 }
            this.cache.set(identifier, cached)
            if (this.cache.size > 1000) this.cache.delete(this.cache.keys().next().value)
            const metrics = await promise
            if (metrics) cached.expires = Date.now() + DAY
          }
          const metrics = await cached.promise
          if (metrics) results[index] = { ...paper, ...metrics }
        }
      }),
    )
    return results
  }
  async lookup(identifier, signal) {
    try {
      const data = JSON.parse(
        await this.fetcher(
          `https://api.semanticscholar.org/graph/v1/paper/${encodeURIComponent(identifier)}?fields=citationCount`,
          { signal, text: true, maxBytes: 100_000 },
        ),
      )
      if (!validCitationCount(data.citationCount)) return null
      return {
        citationCount: data.citationCount,
        citationSource: 'Semantic Scholar',
        citationUpdatedAt: Date.now(),
      }
    } catch {
      return null
    }
  }
}
