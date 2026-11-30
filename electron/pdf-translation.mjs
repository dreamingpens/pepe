import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { validatePdf } from './network.mjs'

const MAX_INPUT = 50 * 1024 * 1024
const MAX_OUTPUT = 100 * 1024 * 1024
const hashPattern = /^[a-f0-9]{64}$/
const jobPattern = /^[a-f0-9]{32}$/
const idle = () => ({ status: 'idle', progress: 0, stage: '' })

function apiUrl(value) {
  const url = new URL(value)
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  )
    throw new Error('The PDF translation API must be a loopback HTTP(S) origin.')
  return url.origin
}

function geometryMatches(source, translated) {
  return (
    source.pages?.length > 0 &&
    source.pages.length === translated.pages?.length &&
    source.pages.every(
      (page, i) =>
        Math.abs(page.width - translated.pages[i].width) < 1 &&
        Math.abs(page.height - translated.pages[i].height) < 1,
    )
  )
}

/** Host-side bridge. Renderer requests name a library paper, never a file or URL. */
export class PdfTranslations {
  constructor(
    library,
    {
      baseUrl = process.env.PEPE_TRANSLATION_API_URL || 'http://127.0.0.1:8090',
      token = process.env.PEPE_TRANSLATION_API_TOKEN || '',
      fetcher = fetch,
      pollMs = 1500,
      requestTimeoutMs = 120_000,
    } = {},
  ) {
    this.library = library
    this.root = join(library.dataDir, 'pdf-translations')
    this.baseUrl = apiUrl(baseUrl)
    this.token = token
    this.fetcher = fetcher
    this.pollMs = pollMs
    this.requestTimeoutMs = requestTimeoutMs
    this.states = new Map()
    this.tasks = new Map()
    this.starts = new Map()
    this.identities = new Map()
    this.discovery = new Map()
    this.discoveries = new Map()
    this.indexes = new Map()
    this.indexing = new Map()
    this.writes = Promise.resolve()
    this.controller = new AbortController()
    this.closed = false
  }
  async init() {
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    try {
      const data = JSON.parse(await readFile(join(this.root, 'state.json'), 'utf8'))
      for (const [id, value] of Object.entries(data)) {
        if (
          !this.library.data.papers.some((paper) => paper.id === id) &&
          !this.library.data.trash?.some((entry) => entry.paper.id === id)
        )
          continue
        if (
          !hashPattern.test(value.sourceHash || '') ||
          !['working', 'ready', 'error'].includes(value.status)
        )
          continue
        if (value.jobId && !jobPattern.test(value.jobId)) continue
        this.states.set(id, value)
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    for (const [id, state] of this.states) {
      if (state.status === 'working') this.launch(id, state)
    }
    return this
  }
  persist() {
    const snapshot = JSON.stringify(Object.fromEntries(this.states))
    this.writes = this.writes
      .catch(() => {})
      .then(async () => {
        const path = join(this.root, 'state.json')
        await writeFile(path + '.tmp', snapshot, { mode: 0o600 })
        await rename(path + '.tmp', path)
      })
    return this.writes
  }
  async source(id, bytesRequired = false) {
    const paper = this.library.record(id)
    const info = await stat(paper.path)
    if (!info.isFile() || info.size > MAX_INPUT)
      throw new Error('한국어 PDF 번역은 50 MiB 이하의 PDF를 지원합니다.')
    const fingerprint = `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}`
    const version = paper.documentVersion || paper.signature || fingerprint
    const known = this.identities.get(id) || this.states.get(id)
    if (!bytesRequired && known?.fingerprint === fingerprint && known?.documentVersion === version)
      return { ...known, path: paper.path }
    const bytes = await readFile(paper.path)
    validatePdf(bytes)
    const after = await stat(paper.path)
    if (after.size !== info.size || after.mtimeMs !== info.mtimeMs)
      throw new Error('원본 PDF가 변경되었습니다. 논문을 다시 열어 주세요.')
    const identity = {
      sourceHash: createHash('sha256').update(bytes).digest('hex'),
      fingerprint,
      documentVersion: version,
    }
    this.identities.set(id, identity)
    return { ...identity, path: paper.path, ...(bytesRequired ? { bytes } : {}) }
  }
  current(id, state) {
    return (
      !this.closed &&
      this.states.get(id) === state &&
      this.library.data.papers.some((paper) => paper.id === id)
    )
  }
  public(state) {
    if (!state) return idle()
    return {
      status: state.status,
      progress: state.progress,
      stage: state.stage,
      ...(state.error ? { error: state.error } : {}),
      documentVersion: state.documentVersion,
      ...(state.status === 'ready'
        ? {
            url: `pepe://translated/${encodeURIComponent(state.paperId)}?v=${state.sourceHash}`,
            pageCount: state.pageCount,
          }
        : {}),
    }
  }
  async request(path, options = {}, timeoutMs = this.requestTimeoutMs) {
    try {
      return await this.fetcher(this.baseUrl + path, {
        ...options,
        redirect: 'error',
        headers: {
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
          ...options.headers,
        },
        signal: AbortSignal.any([this.controller.signal, AbortSignal.timeout(timeoutMs)]),
      })
    } catch (error) {
      if (this.closed) throw error
      throw new Error(
        `한국어 PDF API에 연결할 수 없습니다. ${this.baseUrl} 서버를 확인한 뒤 다시 시도하세요.`,
      )
    }
  }
  async job(response) {
    if (!response.ok) {
      if (response.status === 401) throw new Error('한국어 PDF API 인증 토큰을 확인해 주세요.')
      if (response.status === 429)
        throw new Error('한국어 PDF 번역 대기열이 가득 찼습니다. 잠시 후 다시 시도해 주세요.')
      if (response.status === 413)
        throw new Error('한국어 PDF API의 업로드 크기 제한을 초과했습니다.')
      throw new Error(`한국어 PDF API 요청에 실패했습니다 (HTTP ${response.status}).`)
    }
    const value = await response.json()
    if (
      !jobPattern.test(value.id || '') ||
      !['queued', 'running', 'succeeded', 'failed'].includes(value.status)
    )
      throw new Error('한국어 PDF API 응답이 올바르지 않습니다.')
    return value
  }
  async get(id) {
    const source = await this.source(id)
    let state = this.states.get(id)
    if (state && source.sourceHash !== state.sourceHash) {
      this.states.delete(id)
      await this.persist()
      state = null
    }
    if (state?.status === 'ready') {
      try {
        await stat(join(this.root, state.sourceHash + '.pdf'))
      } catch {
        state.status = 'error'
        state.stage = ''
        state.error = '저장된 한국어 PDF를 찾을 수 없습니다. 다시 불러와 주세요.'
        await this.persist()
      }
    }
    if (!state && Date.now() - (this.discovery.get(source.sourceHash) || 0) > 15_000) {
      // Discovery never submits work. An already-completed API job can be reused
      // when opening the pane, including papers translated outside Pepe.
      if (!this.discoveries.has(id)) {
        const lookup = this.discover(id, source).finally(() => this.discoveries.delete(id))
        this.discoveries.set(id, lookup)
      }
      await this.discoveries.get(id)
      state = this.states.get(id)
    }
    return this.public(state)
  }
  async discover(id, source) {
    this.discovery.set(source.sourceHash, Date.now())
    try {
      const response = await this.request(
        `/v1/translations/cached?sha256=${source.sourceHash}`,
        {},
        Math.min(5000, this.requestTimeoutMs),
      )
      if (!response.ok) return
      const job = await this.job(response)
      if (
        job.status !== 'succeeded' ||
        job.pages != null ||
        job.source_sha256 !== source.sourceHash ||
        this.states.has(id) ||
        this.closed
      )
        return
      if ((await this.source(id)).sourceHash !== source.sourceHash) return
      const state = this.makeState(id, source, job)
      this.states.set(id, state)
      await this.persist()
      this.launch(id, state)
    } catch {
      // Offline reading still works; explicit Translate reports connection errors.
    }
  }
  makeState(id, source, job = null) {
    return {
      paperId: id,
      sourceHash: source.sourceHash,
      fingerprint: source.fingerprint,
      documentVersion: source.documentVersion,
      apiUrl: this.baseUrl,
      status: 'working',
      progress: 0,
      stage: job?.status === 'succeeded' ? '한국어 PDF 다운로드 중…' : '번역 준비 중…',
      ...(job ? { jobId: job.id } : {}),
    }
  }
  async start(id) {
    if (this.closed) throw new Error('Reader closed')
    this.library.record(id)
    if (this.starts.has(id)) return this.starts.get(id)
    const task = (async () => {
      const source = await this.source(id)
      const existing = this.states.get(id)
      if (
        existing?.sourceHash === source.sourceHash &&
        ['ready', 'working'].includes(existing.status)
      ) {
        const current = await this.get(id)
        if (current.status === 'ready' || current.status === 'working') return current
      }
      const state = this.makeState(id, source)
      // Retry a download/temporary connection failure without creating more work.
      if (
        existing?.sourceHash === source.sourceHash &&
        existing.apiUrl === this.baseUrl &&
        existing.jobId &&
        !existing.jobFailed
      )
        state.jobId = existing.jobId
      this.states.set(id, state)
      await this.persist()
      this.launch(id, state)
      return this.public(state)
    })().finally(() => this.starts.delete(id))
    this.starts.set(id, task)
    return task
  }
  launch(id, state) {
    if (this.tasks.has(id) || this.closed) return
    const promise = this.run(id, state)
      .catch(async (error) => {
        if (!this.current(id, state)) return
        state.status = 'error'
        state.stage = ''
        state.error = error.message || '한국어 PDF 번역에 실패했습니다. 다시 시도해 주세요.'
        await this.persist()
      })
      .finally(() => {
        this.tasks.delete(id)
        const next = this.states.get(id)
        if (next?.status === 'working' && next !== state) this.launch(id, next)
      })
    this.tasks.set(id, promise)
    // Persist failures must not become an unhandled rejection during shutdown.
    void promise.catch(() => {})
  }
  async run(id, state) {
    let source = await this.source(id, !state.jobId)
    if (source.sourceHash !== state.sourceHash || !this.current(id, state)) return
    let job
    if (state.jobId && state.apiUrl === this.baseUrl) {
      const response = await this.request(`/v1/translations/${state.jobId}`)
      if (response.status === 404) {
        delete state.jobId
        source = await this.source(id, true)
      } else job = await this.job(response)
    }
    if (!job) {
      source = source.bytes ? source : await this.source(id, true)
      job = await this.job(
        await this.request('/v1/translations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/pdf' },
          body: source.bytes,
        }),
      )
      if (job.pages != null)
        throw new Error('한국어 PDF API가 일부 페이지만 번역한 결과를 반환했습니다.')
      state.jobId = job.id
      state.apiUrl = this.baseUrl
      await this.persist()
    }
    while (this.current(id, state)) {
      if (job.source_sha256 && job.source_sha256 !== state.sourceHash)
        throw new Error('한국어 PDF API가 다른 원본의 번역 결과를 반환했습니다.')
      if (job.pages != null)
        throw new Error('한국어 PDF API가 일부 페이지만 번역한 결과를 반환했습니다.')
      if (job.status === 'failed') {
        state.jobFailed = true
        throw new Error(
          String(job.error || '한국어 PDF API에서 번역에 실패했습니다. 다시 시도해 주세요.').slice(
            0,
            500,
          ),
        )
      }
      if (job.status === 'succeeded') {
        state.stage = '한국어 PDF 다운로드 중…'
        state.progress = 0.99
        await this.persist()
        await this.download(id, state)
        return
      }
      state.stage = job.status === 'queued' ? '번역 대기 중…' : '한국어 PDF 번역 중…'
      const fraction = Number(job.progress)
      state.progress = Math.max(
        state.progress,
        Math.min(0.98, Number.isFinite(fraction) ? fraction : 0),
      )
      await this.persist()
      await delay(this.pollMs, undefined, { signal: this.controller.signal })
      if (!this.current(id, state)) return
      job = await this.job(await this.request(`/v1/translations/${state.jobId}`))
    }
  }
  async download(id, state) {
    const response = await this.request(`/v1/translations/${state.jobId}/pdf`)
    if (!response.ok)
      throw new Error(`한국어 PDF 다운로드에 실패했습니다 (HTTP ${response.status}).`)
    const declared = Number(response.headers.get('content-length'))
    if (declared > MAX_OUTPUT) throw new Error('한국어 PDF가 지원하는 파일 크기를 초과했습니다.')
    let total = 0
    const chunks = []
    for await (const chunk of response.body) {
      total += chunk.length
      if (total > MAX_OUTPUT) throw new Error('한국어 PDF가 지원하는 파일 크기를 초과했습니다.')
      chunks.push(chunk)
    }
    const bytes = Buffer.concat(chunks)
    validatePdf(bytes)
    if (!this.current(id, state)) return
    const temp = join(this.root, `${state.sourceHash}-${randomUUID()}.tmp.pdf`)
    const tempIndex = temp.replace(/\.pdf$/, '.json')
    try {
      await writeFile(temp, bytes, { mode: 0o600 })
      state.stage = '한국어 PDF 확인 중…'
      const [original, translated] = await Promise.all([
        this.library.index(id),
        this.library.pool.run('index', temp),
      ])
      if (!geometryMatches(original, translated))
        throw new Error('한국어 PDF의 페이지 수 또는 크기가 원문과 다릅니다.')
      const source = await this.source(id)
      if (source.sourceHash !== state.sourceHash || !this.current(id, state)) return
      const path = join(this.root, state.sourceHash + '.pdf')
      const indexPath = join(this.root, state.sourceHash + '.json')
      await writeFile(tempIndex, JSON.stringify(translated), { mode: 0o600 })
      await rename(temp, path)
      await rename(tempIndex, indexPath)
      this.indexes.set(state.sourceHash, translated)
      state.status = 'ready'
      state.progress = 1
      state.stage = '한국어 PDF 준비 완료'
      state.pageCount = translated.pages.length
      delete state.error
      await this.persist()
    } finally {
      await unlink(temp).catch((error) => {
        if (error.code !== 'ENOENT') throw error
      })
      await unlink(tempIndex).catch((error) => {
        if (error.code !== 'ENOENT') throw error
      })
    }
  }
  async file(id, version) {
    const paper = this.library.record(id)
    const state = this.states.get(paper.id)
    if (!state || state.status !== 'ready' || version !== state.sourceHash)
      throw new Error('한국어 PDF를 사용할 수 없습니다.')
    const source = await this.source(id)
    if (source.sourceHash !== state.sourceHash) throw new Error('원본 PDF가 변경되었습니다.')
    return join(this.root, state.sourceHash + '.pdf')
  }
  async index(id) {
    const state = this.states.get(id)
    const path = await this.file(id, state?.sourceHash)
    if (this.indexes.has(state.sourceHash)) return this.indexes.get(state.sourceHash)
    if (!this.indexing.has(state.sourceHash)) {
      const task = (async () => {
        const original = await this.library.index(id)
        const indexPath = join(this.root, state.sourceHash + '.json')
        let index
        try {
          index = JSON.parse(await readFile(indexPath, 'utf8'))
          if (
            !geometryMatches(original, index) ||
            !index.pages.every(
              (page) =>
                Array.isArray(page.lines) &&
                Array.isArray(page.visuals) &&
                Array.isArray(page.links),
            )
          )
            index = null
        } catch {
          index = null
        }
        if (!index) {
          // The PDF is already local. Repair a missing/corrupt sidecar offline.
          index = await this.library.pool.run('index', path)
          if (!geometryMatches(original, index))
            throw new Error('저장된 한국어 PDF의 페이지 정보가 원문과 다릅니다.')
          await this.file(id, state.sourceHash)
          const temp = indexPath + '.' + randomUUID() + '.tmp'
          await writeFile(temp, JSON.stringify(index), { mode: 0o600 })
          await rename(temp, indexPath)
        }
        this.indexes.set(state.sourceHash, index)
        return index
      })()
        .catch(async (error) => {
          if (this.current(id, state)) {
            state.status = 'error'
            state.stage = ''
            state.error = '한국어 PDF의 본문 정보를 읽을 수 없습니다. 다시 불러와 주세요.'
            await this.persist()
          }
          throw error
        })
        .finally(() => this.indexing.delete(state.sourceHash))
      this.indexing.set(state.sourceHash, task)
    }
    return this.indexing.get(state.sourceHash)
  }
  async forget(id) {
    const state = this.states.get(id)
    this.states.delete(id)
    this.identities.delete(id)
    await this.persist()
    if (
      state &&
      ![...this.states.values()].some((other) => other.sourceHash === state.sourceHash)
    ) {
      this.indexes.delete(state.sourceHash)
      await Promise.all(
        ['.pdf', '.json'].map(async (suffix) => {
          await unlink(join(this.root, state.sourceHash + suffix)).catch((error) => {
            if (error.code !== 'ENOENT') throw error
          })
        }),
      )
    }
  }
  async close() {
    this.closed = true
    this.controller.abort()
    await Promise.allSettled([
      ...this.starts.values(),
      ...this.tasks.values(),
      ...this.discoveries.values(),
      ...this.indexing.values(),
    ])
    await this.writes
  }
}
