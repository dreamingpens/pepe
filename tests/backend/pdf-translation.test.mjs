import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PdfTranslations } from '../../electron/pdf-translation.mjs'

const PDF = Buffer.from('%PDF-1.7\nsource fixture\n%%EOF')
const RESULT = Buffer.from('%PDF-1.7\ntranslated fixture\n%%EOF')
const JOB = 'a'.repeat(32)
const page = (width = 612, height = 792) => ({
  number: 1,
  width,
  height,
  lines: [],
  visuals: [],
  links: [],
})

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'pepe-pdf-translation-'))
  const input = join(directory, 'source.pdf')
  await writeFile(input, PDF)
  const paper = { id: 'paper', path: input, signature: 'v1' }
  const source = { pages: [page()], references: [] }
  let translated = { pages: [page()], references: [] }
  const requests = []
  let status = options.status || 'succeeded'
  let result = options.result || RESULT
  let cached = options.cached || false
  let partial = options.partial || false
  let sourceHash = createHash('sha256').update(PDF).digest('hex')
  let indexed = 0
  const server = createServer(async (request, response) => {
    const parts = []
    for await (const part of request) parts.push(part)
    requests.push({
      method: request.method,
      url: request.url,
      authorization: request.headers.authorization,
      body: Buffer.concat(parts),
    })
    if (request.method === 'POST')
      sourceHash = createHash('sha256').update(Buffer.concat(parts)).digest('hex')
    const job = {
      id: JOB,
      status,
      progress: status === 'succeeded' ? 1 : 0.4,
      pages: partial ? '1' : null,
      source_sha256: options.wrongHash ? 'f'.repeat(64) : sourceHash,
      // A server-provided download URL must never be followed.
      links: { pdf: 'https://untrusted.invalid/steal' },
      error: status === 'failed' ? 'Fixture translation failed.' : null,
    }
    if (request.url.startsWith('/v1/translations/cached?')) {
      response.writeHead(cached ? 200 : 404, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify(cached ? job : { detail: 'Not found' }))
    } else if (request.url === `/v1/translations/${JOB}/pdf`) {
      response.writeHead(200, { 'Content-Type': 'application/pdf' })
      response.end(result)
    } else {
      response.writeHead(request.method === 'POST' ? 202 : 200, {
        'Content-Type': 'application/json',
      })
      response.end(JSON.stringify(job))
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  const library = {
    dataDir: directory,
    data: { papers: [paper] },
    record(id) {
      if (id !== paper.id || !this.data.papers.length) throw new Error('Paper unavailable')
      return paper
    },
    async index() {
      return source
    },
    pool: {
      async run(operation, path) {
        indexed++
        assert.equal(operation, 'index')
        assert.ok((await readFile(path)).subarray(0, 5).equals(Buffer.from('%PDF-')))
        return translated
      },
    },
  }
  const settings = { baseUrl, pollMs: 5, requestTimeoutMs: 1000, token: 'fixture-secret' }
  let bridge = await new PdfTranslations(library, settings).init()
  t.after(async () => {
    await bridge.close()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await rm(directory, { recursive: true, force: true })
  })
  return {
    directory,
    paper,
    requests,
    settings,
    library,
    get bridge() {
      return bridge
    },
    get indexed() {
      return indexed
    },
    set status(value) {
      status = value
    },
    set result(value) {
      result = value
    },
    set cached(value) {
      cached = value
    },
    set translated(value) {
      translated = value
    },
    async restart() {
      await bridge.close()
      bridge = await new PdfTranslations(library, settings).init()
      return bridge
    },
  }
}

async function done(bridge) {
  for (let count = 0; count < 50; count++) {
    const tasks = [...bridge.tasks.values()]
    if (!tasks.length) return
    await Promise.allSettled(tasks)
  }
  throw new Error('Bridge did not finish')
}

test('uploads once, validates geometry, caches a PDF/index, and never exposes filesystem paths', async (t) => {
  const f = await fixture(t)
  const [first, second] = await Promise.all([f.bridge.start('paper'), f.bridge.start('paper')])
  assert.equal(first.status, 'working')
  assert.equal(second.status, 'working')
  await done(f.bridge)
  const ready = await f.bridge.get('paper')
  assert.equal(ready.status, 'ready')
  assert.equal(ready.progress, 1)
  assert.equal(ready.pageCount, 1)
  assert.ok(ready.url.startsWith('pepe://translated/paper?v='))
  assert.ok(!JSON.stringify(ready).includes(f.directory))
  assert.equal(f.requests.filter((r) => r.method === 'POST').length, 1)
  const request = f.requests.find((r) => r.method === 'POST')
  assert.deepEqual(request.body, PDF)
  assert.equal(request.authorization, 'Bearer fixture-secret')
  assert.ok(f.requests.every((r) => r.url.startsWith('/v1/translations')))
  const version = new URL(ready.url).searchParams.get('v')
  assert.deepEqual(await readFile(await f.bridge.file('paper', version)), RESULT)
  assert.equal((await f.bridge.index('paper')).pages.length, 1)
  assert.equal((await f.bridge.start('paper')).status, 'ready')
  assert.equal(f.requests.filter((r) => r.method === 'POST').length, 1)
  await assert.rejects(f.bridge.file('paper', '../source'), /사용할 수 없습니다/)
  await assert.rejects(f.bridge.file('../../source', version), /unavailable/)
})

test('opening the pane can reuse a completed cached API job without a POST', async (t) => {
  const f = await fixture(t, { cached: true })
  assert.equal((await f.bridge.get('paper')).status, 'working')
  await done(f.bridge)
  assert.equal((await f.bridge.get('paper')).status, 'ready')
  assert.equal(f.requests.filter((r) => r.method === 'POST').length, 0)
  const hash = createHash('sha256').update(PDF).digest('hex')
  assert.equal(f.requests[0].url, `/v1/translations/cached?sha256=${hash}`)
})

test('a validated local PDF remains available across restart without API access', async (t) => {
  const f = await fixture(t)
  await f.bridge.start('paper')
  await done(f.bridge)
  const count = f.requests.length
  await f.restart()
  assert.equal((await f.bridge.get('paper')).status, 'ready')
  assert.equal((await f.bridge.index('paper')).pages.length, 1)
  assert.equal(f.requests.length, count)
  assert.equal(f.indexed, 1)
})

test('a pending persisted API job resumes after app restart without another upload', async (t) => {
  const f = await fixture(t, { status: 'running' })
  await f.bridge.start('paper')
  while (!f.bridge.states.get('paper').jobId) await new Promise((resolve) => setTimeout(resolve, 5))
  await f.bridge.close()
  f.status = 'succeeded'
  await f.restart()
  await done(f.bridge)
  assert.equal((await f.bridge.get('paper')).status, 'ready')
  assert.equal(f.requests.filter((r) => r.method === 'POST').length, 1)
})

test('failed translation reports an error and explicit retry can start a new job', async (t) => {
  const f = await fixture(t, { status: 'failed' })
  await f.bridge.start('paper')
  await done(f.bridge)
  assert.equal((await f.bridge.get('paper')).status, 'error')
  assert.match((await f.bridge.get('paper')).error, /Fixture translation failed/)
  f.status = 'succeeded'
  await f.bridge.start('paper')
  await done(f.bridge)
  assert.equal((await f.bridge.get('paper')).status, 'ready')
  assert.equal(f.requests.filter((r) => r.method === 'POST').length, 2)
})

test('rejects non-PDF output before indexing or publishing its URL', async (t) => {
  const f = await fixture(t, { result: Buffer.from('<html>login</html>') })
  await f.bridge.start('paper')
  await done(f.bridge)
  const value = await f.bridge.get('paper')
  assert.equal(value.status, 'error')
  assert.equal(value.url, undefined)
  assert.equal(f.indexed, 0)
})

test('rejects a translated PDF with changed page dimensions', async (t) => {
  const f = await fixture(t)
  f.translated = { pages: [page(800)], references: [] }
  await f.bridge.start('paper')
  await done(f.bridge)
  const value = await f.bridge.get('paper')
  assert.equal(value.status, 'error')
  assert.match(value.error, /페이지 수 또는 크기/)
  assert.equal(value.url, undefined)
})

test('changed source bytes invalidate both the cached URL and ready status', async (t) => {
  const f = await fixture(t)
  await f.bridge.start('paper')
  await done(f.bridge)
  const old = await f.bridge.get('paper')
  await writeFile(
    f.paper.path,
    Buffer.from('%PDF-1.7\nnew source content with different bytes\n%%EOF'),
  )
  f.paper.signature = 'v2'
  const value = await f.bridge.get('paper')
  assert.equal(value.status, 'idle')
  await assert.rejects(f.bridge.file('paper', new URL(old.url).searchParams.get('v')))
  await f.bridge.start('paper')
  await done(f.bridge)
  assert.notEqual((await f.bridge.get('paper')).url, old.url)
})

test('rejects partial-page output and cached discovery never starts translation', async (t) => {
  const f = await fixture(t, { cached: true, partial: true })
  assert.equal((await f.bridge.get('paper')).status, 'idle')
  assert.equal(f.requests.filter((r) => r.method === 'POST').length, 0)
  await f.bridge.start('paper')
  await done(f.bridge)
  assert.equal((await f.bridge.get('paper')).status, 'error')
  assert.equal(f.indexed, 0)
})

test('forget removes local artifacts and persisted state', async (t) => {
  const f = await fixture(t)
  await f.bridge.start('paper')
  await done(f.bridge)
  const state = f.bridge.states.get('paper')
  const path = await f.bridge.file('paper', state.sourceHash)
  await f.bridge.forget('paper')
  await assert.rejects(stat(path), { code: 'ENOENT' })
  assert.equal(f.bridge.states.has('paper'), false)
})

test('only a loopback origin can be configured, never a renderer-supplied remote endpoint', () => {
  for (const baseUrl of [
    'https://example.com',
    'http://127.0.0.1:8090/path',
    'file:///tmp/api',
    'http://user:secret@localhost:8090',
  ])
    assert.throws(() => new PdfTranslations({ dataDir: '/tmp' }, { baseUrl }), /loopback/)
})

test('cached discovery and submission reject a different source hash', async (t) => {
  const f = await fixture(t, { cached: true, wrongHash: true })
  assert.equal((await f.bridge.get('paper')).status, 'idle')
  assert.equal(f.requests.filter((r) => r.method === 'POST').length, 0)
  await f.bridge.start('paper')
  await done(f.bridge)
  assert.equal((await f.bridge.get('paper')).status, 'error')
  assert.match((await f.bridge.get('paper')).error, /다른 원본/)
  assert.equal(f.indexed, 0)
})

for (const corruption of ['missing', 'malformed']) {
  test(`repairs a ${corruption} cached index from the local PDF without API requests`, async (t) => {
    const f = await fixture(t)
    await f.bridge.start('paper')
    await done(f.bridge)
    const state = f.bridge.states.get('paper')
    const path = join(f.directory, 'pdf-translations', state.sourceHash + '.json')
    if (corruption === 'missing') await rm(path)
    else await writeFile(path, '{bad json')
    const requests = f.requests.length
    await f.restart()
    const [first, second] = await Promise.all([f.bridge.index('paper'), f.bridge.index('paper')])
    assert.equal(first.pages.length, 1)
    assert.deepEqual(first, second)
    assert.equal(f.indexed, 2)
    assert.equal(f.requests.length, requests)
    assert.equal((await f.bridge.get('paper')).status, 'ready')
    assert.equal(JSON.parse(await readFile(path, 'utf8')).pages.length, 1)
  })
}
