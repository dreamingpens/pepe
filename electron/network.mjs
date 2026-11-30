import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { setTimeout as wait } from 'node:timers/promises'
import { XMLParser } from 'fast-xml-parser'
import { load } from 'cheerio/slim'
import { arxivId } from './citations.mjs'

function privateAddress(ip) {
  return /^(?:127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|::1$|fc|fd|fe80|::ffff:)/i.test(
    ip,
  )
}
export async function checkedUrl(input) {
  const url = new URL(input)
  if (url.protocol !== 'https:' || url.username || url.password)
    throw new Error('Use a public HTTPS paper URL.')
  const addresses = isIP(url.hostname)
    ? [{ address: url.hostname }]
    : await lookup(url.hostname, { all: true })
  if (!addresses.length || addresses.some(({ address }) => privateAddress(address)))
    throw new Error('Local network addresses are not paper sources.')
  return url
}
export async function fetchPublic(
  input,
  { signal, maxBytes = 100 * 1024 * 1024, text = false } = {},
) {
  let url = input
  for (let redirects = 0; redirects < 6; redirects++) {
    url = (await checkedUrl(url)).href
    const response = await fetch(url, {
      redirect: 'manual',
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(45_000)])
        : AbortSignal.timeout(45_000),
      headers: { 'User-Agent': 'Pepe-PaperReader/0.2 (local academic reader)' },
    })
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const next = response.headers.get('location')
      await response.body?.cancel()
      if (!next) break
      url = new URL(next, url).href
      continue
    }
    if (!response.ok) {
      await response.body?.cancel()
      const error = new Error(
        `The paper source returned ${response.status}. Please try again later.`,
      )
      error.status = response.status
      throw error
    }
    if (Number(response.headers.get('content-length')) > maxBytes) {
      await response.body?.cancel()
      throw new Error('This download is too large (100 MB limit).')
    }
    const chunks = []
    let length = 0
    for await (const chunk of response.body) {
      length += chunk.length
      if (length > maxBytes) {
        await response.body.cancel().catch(() => {})
        throw new Error('This download is too large.')
      }
      chunks.push(chunk)
    }
    const bytes = Buffer.concat(chunks)
    return text ? bytes.toString('utf8') : bytes
  }
  throw new Error('The paper link redirected too many times.')
}

export function paperUrl(input) {
  const id = exactArxivId(input)
  if (id) return `https://arxiv.org/pdf/${id}`
  return input.trim()
}
export function validatePdf(bytes) {
  if (!Buffer.from(bytes).subarray(0, 1024).includes(Buffer.from('%PDF-')))
    throw new Error('The link returned a web page instead of a PDF. Use its direct PDF link.')
}
const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  processEntities: true,
})
const arxivClients = new WeakMap()
const cleanText = (value) =>
  String(value || '')
    .replace(/\s+/g, ' ')
    .trim()

// Discovery inputs must identify one paper, rather than merely contain an ID.
export function exactArxivId(input) {
  let value = input.trim()
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value)
      if (/^(?:(?:www|export)\.)?arxiv\.org$/i.test(url.hostname))
        value = url.pathname.replace(/^\/(?:abs|pdf|html)\//i, '')
      else if (url.hostname === 'doi.org') value = url.pathname.slice(1)
      else return null
    } catch {
      return null
    }
  }
  value = value.replace(/^(?:arxiv\s*:\s*|10\.48550\/arxiv\.)/i, '').replace(/\.pdf$/i, '')
  return /^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v\d+)?$/i.test(value)
    ? value.replace(/V(?=\d+$)/, 'v')
    : null
}

function arxivPaper(id, metadata) {
  return {
    id,
    ...metadata,
    url: `https://arxiv.org/abs/${id}`,
    pdfUrl: `https://arxiv.org/pdf/${id}`,
    source: 'arXiv',
  }
}

function arxivState(fetcher) {
  if (!arxivClients.has(fetcher))
    arxivClients.set(fetcher, { cache: new Map(), queue: Promise.resolve(), lastRequest: 0 })
  return arxivClients.get(fetcher)
}

async function arxivRequest(url, { signal, fetcher, timeoutMs, requestIntervalMs }) {
  const state = arxivState(fetcher)
  const task = state.queue
    .catch(() => {})
    .then(async () => {
      signal?.throwIfAborted()
      const delay = Math.max(0, requestIntervalMs - (Date.now() - state.lastRequest))
      if (delay) await wait(delay, undefined, { signal })
      signal?.throwIfAborted()
      state.lastRequest = Date.now()
      const timeout = AbortSignal.timeout(timeoutMs)
      return fetcher(url, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        text: true,
        maxBytes: 3_000_000,
      })
    })
  state.queue = task.catch(() => {})
  return task
}

async function arxivById(id, options) {
  let html
  try {
    html = await arxivRequest(`https://arxiv.org/abs/${id}`, options)
  } catch (error) {
    if (error.status === 404) return []
    throw error
  }
  const $ = load(html)
  const meta = (name) => cleanText($(`meta[name="${name}"]`).attr('content'))
  const actual = exactArxivId(meta('citation_arxiv_id'))
  const title = meta('citation_title')
  if (!title || !actual || actual.replace(/v\d+$/, '') !== id.replace(/v\d+$/, ''))
    throw new Error('arXiv did not return the requested paper metadata.')
  const authors = $('.authors a')
    .map((_, author) => cleanText($(author).text()))
    .get()
  return [
    arxivPaper(id, {
      title,
      authors: (authors.length
        ? authors
        : $('meta[name="citation_author"]')
            .map((_, author) => cleanText($(author).attr('content')))
            .get()
      ).join(', '),
      year: meta('citation_date').slice(0, 4),
      publishedAt: meta('citation_date').replaceAll('/', '-'),
      abstract:
        meta('citation_abstract') ||
        cleanText($('meta[property="og:description"]').attr('content')),
    }),
  ]
}

async function arxivApi(query, id, titleOnly, options) {
  const url = new URL('https://export.arxiv.org/api/query')
  if (id) url.searchParams.set('id_list', id)
  else
    url.searchParams.set(
      'search_query',
      query
        .match(/[\p{L}\p{N}]+/gu)
        ?.filter(
          (word) => !/^(?:a|an|the|of|in|on|for|to|and|or|with|by|at|from|is|are|as)$/i.test(word),
        )
        .map((word) => `${titleOnly ? 'ti' : 'all'}:"${word}"`)
        .join(' AND ') || `all:"${query.replace(/["\\:]/g, '')}"`,
    )
  url.searchParams.set('max_results', id ? '1' : '12')
  const data = parser.parse(await arxivRequest(url.href, options))
  if (!data.feed) throw new Error('arXiv returned an invalid search response.')
  const entries = data.feed.entry ? [data.feed.entry].flat() : []
  if (entries.some((entry) => /\/api\/errors/.test(entry.id)))
    throw new Error('arXiv could not complete this search.')
  return entries
    .filter((entry) => {
      const actual = exactArxivId(String(entry.id || ''))
      return (
        actual &&
        (!id || actual === id || (!/v\d+$/.test(id) && actual.replace(/v\d+$/, '') === id))
      )
    })
    .map((entry) =>
      arxivPaper(arxivId(entry.id), {
        title: cleanText(entry.title),
        authors: [entry.author]
          .flat()
          .map((author) => cleanText(author?.name))
          .filter(Boolean)
          .join(', '),
        year: String(entry.published || '').slice(0, 4),
        publishedAt: String(entry.published || '').slice(0, 10),
        abstract: cleanText(entry.summary),
      }),
    )
}

async function arxivWebSearch(query, titleOnly, options) {
  const url = new URL('https://arxiv.org/search/')
  url.search = new URLSearchParams({
    query,
    searchtype: titleOnly ? 'title' : 'all',
    abstracts: 'show',
    order: '-announced_date_first',
    size: '50',
  }).toString()
  const $ = load(await arxivRequest(url.href, options))
  const results = $('.arxiv-result')
    .map((_, element) => {
      const item = $(element)
      const id = exactArxivId(item.find('.list-title a').first().attr('href') || '')
      const title = cleanText(item.find('.title').text())
      if (!id || !title) return null
      const abstract = item.find('.abstract-full').clone()
      abstract.find('a').remove()
      const date = cleanText(item.find('p.is-size-7').text())
      return arxivPaper(id, {
        title,
        authors: item
          .find('.authors a')
          .map((_, author) => cleanText($(author).text()))
          .get()
          .join(', '),
        year:
          date.match(/originally announced\D*((?:19|20)\d{2})/i)?.[1] ||
          date.match(/\b(?:19|20)\d{2}\b/)?.[0] ||
          '',
        publishedAt: (() => {
          const submitted = date.match(/Submitted\s+(\d{1,2}\s+\w+,?\s+\d{4})/i)?.[1]
          const time = Date.parse(submitted ? `${submitted} UTC` : '')
          return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : ''
        })(),
        abstract: cleanText(abstract.text()),
      })
    })
    .get()
    .slice(0, 12)
  // A service error or challenge page is not a successful search with zero hits.
  if (!results.length && !/Sorry, your query|no results|0 results/i.test($('main').text()))
    throw new Error('arXiv returned an invalid search page.')
  return results
}

export async function searchArxiv(
  query,
  {
    signal,
    titleOnly = false,
    fetcher = fetchPublic,
    timeoutMs = 6000,
    requestIntervalMs = 3000,
  } = {},
) {
  query = query.trim().slice(0, 500)
  if (!query) return []
  signal?.throwIfAborted()
  const id = exactArxivId(query)
  const cacheKey = id ? `id:${id}` : `${titleOnly ? 'title' : 'all'}:${query}`
  const { cache } = arxivState(fetcher)
  if (cache.has(cacheKey) && Date.now() - cache.get(cacheKey).time < 300_000)
    return cache.get(cacheKey).value
  const options = { signal, fetcher, timeoutMs, requestIntervalMs }
  let results, primaryError
  try {
    results = id ? await arxivById(id, options) : await arxivApi(query, null, titleOnly, options)
  } catch (error) {
    signal?.throwIfAborted()
    primaryError = error
  }
  if (primaryError || (!id && !results.length)) {
    try {
      results = id
        ? await arxivApi(query, id, titleOnly, options)
        : await arxivWebSearch(query, titleOnly, options)
    } catch (error) {
      signal?.throwIfAborted()
      if (primaryError) throw error
      // The API already confirmed zero matches; a failed secondary lookup cannot erase that.
    }
  }
  if (results.length) {
    if (cache.size >= 100) cache.delete(cache.keys().next().value)
    cache.set(cacheKey, { time: Date.now(), value: results })
  }
  return results
}

export async function searchPapers(query, options = {}) {
  query = query.trim().slice(0, 500)
  if (!query) return { results: [] }
  const id = exactArxivId(query)
  let arxivError
  try {
    const results = await searchArxiv(query, options)
    if (results.length || id) return { results }
  } catch (error) {
    options.signal?.throwIfAborted()
    if (id)
      throw new Error(`Could not load arXiv:${id}. Check your connection and try again.`, {
        cause: error,
      })
    arxivError = error
  }
  const results = await searchCrossref(query, options).catch((error) => {
    options.signal?.throwIfAborted()
    if (arxivError)
      throw new Error('Paper search is temporarily unavailable. Please try again.', {
        cause: error,
      })
    return []
  })
  if (arxivError && !results.length)
    throw new Error(
      'arXiv search is temporarily unavailable. Try again, or enter an arXiv ID or URL.',
      { cause: arxivError },
    )
  return {
    results,
    notice: results.length
      ? arxivError
        ? 'arXiv search is temporarily unavailable. Showing Crossref results; arXiv papers may be missing. Try again, or enter an arXiv ID or URL.'
        : 'No arXiv matches. Showing Crossref results.'
      : '',
  }
}
async function searchCrossref(query, { fetcher = fetchPublic, signal, timeoutMs = 6000 } = {}) {
  const url = new URL('https://api.crossref.org/works')
  url.searchParams.set('query.bibliographic', query.slice(0, 700))
  url.searchParams.set('rows', '8')
  const timeout = AbortSignal.timeout(timeoutMs)
  const data = JSON.parse(
    await fetcher(url.href, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      text: true,
      maxBytes: 3_000_000,
    }),
  )
  return (data.message?.items || []).map((work) => ({
    id: work.DOI,
    title: work.title?.[0] || '',
    authors: (work.author || []).map((a) => `${a.given || ''} ${a.family || ''}`.trim()).join(', '),
    year: String(work.published?.['date-parts']?.[0]?.[0] || ''),
    abstract: String(work.abstract || '').replace(/<[^>]+>/g, ''),
    url: `https://doi.org/${work.DOI}`,
    pdfUrl: work.link?.find((link) => link['content-type'] === 'application/pdf')?.URL || '',
    source: 'Crossref',
    publishedAt: (work.published?.['date-parts']?.[0] || [])
      .map((part, i) => (i ? String(part).padStart(2, '0') : String(part)))
      .join('-'),
    ...(Number.isSafeInteger(work['is-referenced-by-count']) && work['is-referenced-by-count'] >= 0
      ? {
          citationCount: work['is-referenced-by-count'],
          citationSource: 'Crossref',
          citationUpdatedAt: Date.now(),
        }
      : {}),
  }))
}
