import { EventEmitter } from 'node:events'
import {
  mkdir,
  readdir,
  readFile,
  writeFile,
  rename,
  copyFile,
  lstat,
  stat,
  realpath,
  rmdir,
  access,
  unlink,
} from 'node:fs/promises'
import { constants } from 'node:fs'
import { dirname, basename, resolve, join, relative, sep } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { PdfPool } from './pdf-pool.mjs'
import { exactArxivId, fetchPublic, paperUrl, validatePdf } from './network.mjs'
import { enrichIndex, CITATION_INDEX_VERSION } from './citations.mjs'
import { checkedColor, manualHighlight } from './annotations.mjs'

const folderMutation = Symbol('library folders')
const restoreMarker = (id) => 'Pepe restore reservation ' + id

async function jsonFile(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return fallback
    throw new Error(`Could not read ${basename(path)}: ${error.message}`)
  }
}
export class Library extends EventEmitter {
  constructor(dataDir, defaultRoot) {
    super()
    this.dataDir = dataDir
    this.defaultRoot = defaultRoot
    this.pool = new PdfPool()
    this.indexing = new Map()
    this.writeQueue = Promise.resolve()
    this.downloads = new Map()
    this.mutations = new Map()
  }
  async init() {
    await mkdir(this.dataDir, { recursive: true })
    for (const folder of ['cache', 'indexes', 'images', 'codex-workspace'])
      await mkdir(join(this.dataDir, folder), { recursive: true })
    this.file = join(this.dataDir, 'library.json')
    this.data = await jsonFile(this.file, {
      version: 1,
      root: this.defaultRoot,
      papers: [],
      chats: [],
      settings: {
        model: 'gpt-6-astra',
        effort: 'medium',
        verbosity: 'medium',
        fast: false,
        summaryFormat: 'bullets',
        autoSummary: true,
      },
    })
    await mkdir(join(this.data.root, 'citations'), { recursive: true })
    this.data.root = await realpath(this.data.root)
    this.data.trash ||= []
    await this.recoverTrash()
    await this.scan()
    return this
  }
  persist() {
    const snapshot = JSON.stringify(this.data)
    this.writeQueue = this.writeQueue
      .catch(() => {})
      .then(async () => {
        await writeFile(this.file + '.tmp', snapshot, { mode: 0o600 })
        await rename(this.file + '.tmp', this.file)
      })
    return this.writeQueue
  }
  changed() {
    this.emit('change')
    void this.persist().catch((error) => this.emit('problem', error.message))
  }
  record(id) {
    const paper = this.data.papers.find((p) => p.id === id)
    if (!paper) throw new Error('This paper is no longer available. Refresh the library.')
    return paper
  }
  publicRecord(paper) {
    const { path, signature, ...visible } = paper
    return {
      ...visible,
      documentVersion: paper.documentVersion || signature,
      highlights: (paper.highlights || []).map(({ signature: version, ...highlight }) => ({
        ...highlight,
        stale: version !== (paper.documentVersion || signature),
      })),
      filename: basename(path),
      folder: paper.saved ? dirname(relative(this.data.root, path)).replace(/^\.$/, '') : '',
      url: `pepe://paper/${paper.id}`,
    }
  }
  async snapshot() {
    return {
      root: this.data.root,
      folders: await this.folders(),
      papers: this.data.papers.map((p) => this.publicRecord(p)),
      trash: this.data.trash
        .filter((entry) => entry.root === this.data.root)
        .map(({ paper }) => ({
          id: paper.id,
          title: paper.title,
          folder: dirname(relative(this.data.root, paper.path)).replace(/^\.$/, ''),
        })),
      settings: this.data.settings,
    }
  }
  async review(id, input) {
    const paper = this.record(id)
    if (
      input.rating !== undefined &&
      (!Number.isInteger(input.rating) || input.rating < 0 || input.rating > 5)
    )
      throw new Error('Choose a rating between 0 and 5 stars.')
    if (
      input.review !== undefined &&
      (typeof input.review !== 'string' || input.review.length > 1000)
    )
      throw new Error('Keep your review under 1,000 characters.')
    if (input.rating !== undefined) paper.rating = input.rating
    if (input.review !== undefined) paper.review = input.review.trim()
    this.changed()
    await this.writeQueue
    return this.publicRecord(paper)
  }
  async addHighlight(id, input) {
    const index = await this.index(id)
    const paper = this.record(id)
    const version = paper.documentVersion || paper.signature
    if (input.documentVersion !== version)
      throw new Error('The PDF changed. Reopen it before highlighting.')
    if ((paper.highlights?.length || 0) >= 1000)
      throw new Error('This paper already has 1,000 highlights.')
    const highlight = {
      ...manualHighlight(input, index.pages.length),
      signature: version,
    }
    paper.highlights ||= []
    paper.highlights.push(highlight)
    this.changed()
    await this.writeQueue
    return this.publicRecord(paper)
  }
  async editHighlight(id, highlightId, color) {
    const paper = this.record(id)
    const highlight = paper.highlights?.find((item) => item.id === highlightId)
    if (!highlight) throw new Error('Highlight not found.')
    highlight.color = checkedColor(color)
    this.changed()
    await this.writeQueue
    return this.publicRecord(paper)
  }
  async removeHighlight(id, highlightId) {
    const paper = this.record(id)
    paper.highlights = (paper.highlights || []).filter((item) => item.id !== highlightId)
    this.changed()
    await this.writeQueue
    return this.publicRecord(paper)
  }
  async highlightVisibility(id, color, visible) {
    const paper = this.record(id)
    checkedColor(color)
    if (typeof visible !== 'boolean') throw new Error('Choose whether to show this color.')
    paper.highlightVisibility = {
      ...paper.highlightVisibility,
      [color]: visible,
    }
    this.changed()
    await this.writeQueue
    return this.publicRecord(paper)
  }
  async folders() {
    const results = ['']
    const visit = async (folder) => {
      for (const entry of await readdir(join(this.data.root, folder), {
        withFileTypes: true,
      }))
        if (entry.isDirectory() && !entry.isSymbolicLink() && !entry.name.startsWith('.')) {
          const next = join(folder, entry.name)
          results.push(next)
          await visit(next)
        }
    }
    await visit('')
    return results
  }
  async safeFolder(folder = '') {
    if (typeof folder !== 'string' || folder.includes('\0')) throw new Error('Invalid folder name.')
    const target = resolve(this.data.root, folder)
    if (target !== this.data.root && !target.startsWith(this.data.root + sep))
      throw new Error('Choose a folder inside your paper library.')
    if (relative(this.data.root, target).split(sep)[0] === '.pepe-trash')
      throw new Error('This folder is reserved for Trash.')
    // Check all existing ancestors, so symlinks cannot escape the chosen root.
    let ancestor = target
    while (true) {
      try {
        const actual = await realpath(ancestor)
        if (actual !== this.data.root && !actual.startsWith(this.data.root + sep))
          throw new Error('This folder points outside your library.')
        break
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
        ancestor = dirname(ancestor)
      }
    }
    return target
  }
  scan() {
    return this.mutate(folderMutation, () => this.scanFiles())
  }
  async scanFiles() {
    const known = new Map(this.data.papers.map((p) => [p.path, p])),
      found = new Set()
    const visit = async (folder) => {
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue
        const path = join(folder, entry.name)
        if (entry.isDirectory()) await visit(path)
        else if (/\.pdf$/i.test(entry.name)) {
          found.add(path)
          const info = await stat(path),
            signature = `${info.size}:${info.mtimeMs}`
          let record = known.get(path)
          if (!record) {
            record = {
              id: randomUUID(),
              path,
              title: basename(path, '.pdf'),
              author: '',
              saved: true,
              addedAt: Date.now(),
              status: 'queued',
              summary: {},
              citedBy: [],
            }
            this.data.papers.push(record)
          }
          record.saved = true
          if (record.signature !== signature || record.status !== 'ready') {
            if (record.signature && record.signature !== signature) await this.invalidate(record)
            record.signature = signature
            this.queueIndex(record)
          }
        }
      }
    }
    await visit(this.data.root)
    this.data.papers = this.data.papers.filter((paper) => !paper.saved || found.has(paper.path))
    this.changed()
  }
  async register(path, extra = {}) {
    path = await realpath(path)
    if (relative(this.data.root, path).split(sep)[0] === '.pepe-trash')
      throw new Error('Restore this paper from Trash before opening it.')
    const existing = this.data.papers.find((p) => p.path === path)
    if (existing) {
      if (extra.sourceUrl) existing.sourceUrl = extra.sourceUrl
      if (extra.downloaded) existing.downloaded = true
      existing.citedBy = [...new Set([...existing.citedBy, ...(extra.citedBy || [])])]
      this.changed()
      return this.publicRecord(existing)
    }
    const info = await stat(path)
    if (info.size > 100 * 1024 * 1024) throw new Error('Choose a PDF smaller than 100 MB.')
    const handle = await import('node:fs/promises').then((fs) => fs.open(path, 'r'))
    try {
      const header = Buffer.alloc(1024)
      await handle.read(header, 0, 1024, 0)
      validatePdf(header)
    } finally {
      await handle.close()
    }
    const paper = {
      id: randomUUID(),
      path,
      title: basename(path, '.pdf'),
      author: '',
      saved: path.startsWith(this.data.root + sep),
      addedAt: Date.now(),
      status: 'queued',
      summary: {},
      citedBy: [],
      signature: `${info.size}:${info.mtimeMs}`,
      ...extra,
    }
    this.data.papers.push(paper)
    this.queueIndex(paper)
    this.changed()
    return this.publicRecord(paper)
  }
  queueIndex(paper) {
    if (this.indexing.has(paper.id)) return this.indexing.get(paper.id)
    paper.status = 'indexing'
    paper.error = ''
    const promise = this.pool
      .run('index', paper.path)
      .then(async (index) => {
        await writeFile(join(this.dataDir, 'indexes', paper.id + '.json'), JSON.stringify(index))
        paper.searchText = index.pages
          .map((page) => page.lines.map((l) => l.text).join(' '))
          .join(' ')
          .slice(0, 60_000)
        paper.title = index.title?.trim() || paper.title
        paper.author = index.author || paper.author
        paper.pageCount = index.pages.length
        paper.referenceCount = index.references.length
        paper.status = 'ready'
        this.changed()
        this.emit('indexed', paper.id)
        return index
      })
      .catch((error) => {
        paper.status = 'error'
        paper.error = error.message
        this.changed()
        throw error
      })
      .finally(() => this.indexing.delete(paper.id))
    this.indexing.set(paper.id, promise)
    promise.catch(() => {})
    return promise
  }
  async index(id) {
    const paper = this.record(id)
    if (this.indexing.has(id)) return this.indexing.get(id)
    const cached = await jsonFile(join(this.dataDir, 'indexes', id + '.json'), null)
    if (cached?.version === 2) {
      enrichIndex(cached)
      cached.version = CITATION_INDEX_VERSION
      await writeFile(join(this.dataDir, 'indexes', id + '.json'), JSON.stringify(cached))
    }
    return cached?.version === CITATION_INDEX_VERSION ? cached : this.queueIndex(paper)
  }
  async image(id, page) {
    const index = await this.index(id)
    if (!Number.isInteger(page) || page < 1 || page > index.pages.length)
      throw new Error('Invalid paper page.')
    const path = join(this.dataDir, 'images', `${id}-${page}.png`)
    try {
      await access(path)
      return path
    } catch {
      /* Render the complete page to preserve figures and formulas. */
    }
    const image = await this.pool.run('render', this.record(id).path, page)
    await writeFile(path, image)
    return path
  }
  paperForSource(input) {
    if (!input) return undefined
    const url = paperUrl(input)
    const id = exactArxivId(url)
    const matches = (paper) => {
      if (!paper.sourceUrl) return false
      const source = paperUrl(paper.sourceUrl)
      if (source === url) return true
      const storedId = exactArxivId(source)
      return (
        id &&
        storedId &&
        id.replace(/v\d+$/, '') === storedId.replace(/v\d+$/, '') &&
        (!/v\d+$/.test(id) || !/v\d+$/.test(storedId))
      )
    }
    return (
      this.data.papers.find((paper) => paper.saved && matches(paper)) ||
      this.data.papers.find(matches)
    )
  }
  async download({ url, title, folder = '', save = true, citedBy }) {
    if (typeof url !== 'string' || !url.trim())
      throw new Error('Enter a direct PDF URL or arXiv ID.')
    if (citedBy) this.record(citedBy)
    url = paperUrl(url)
    let paper = this.paperForSource(url)
    if (!paper) {
      if (!this.downloads.has(url)) {
        const promise = (async () => {
          const bytes = await fetchPublic(url)
          validatePdf(bytes)
          const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
          const path = join(this.dataDir, 'cache', hash + '.pdf')
          await writeFile(path, bytes)
          return this.register(path, {
            ...(title ? { title: String(title).slice(0, 300) } : {}),
            sourceUrl: url,
            downloaded: true,
          })
        })().finally(() => this.downloads.delete(url))
        this.downloads.set(url, promise)
      }
      paper = this.record((await this.downloads.get(url)).id)
    }
    if (citedBy && !paper.citedBy.includes(citedBy)) {
      paper.citedBy.push(citedBy)
      this.changed()
    }
    if (save && (!paper.saved || citedBy)) await this.save(paper.id, citedBy ? 'citations' : folder)
    return this.publicRecord(paper)
  }
  mutate(id, action) {
    const task = (this.mutations.get(id) || Promise.resolve()).catch(() => {}).then(action)
    this.mutations.set(id, task)
    void task
      .finally(() => {
        if (this.mutations.get(id) === task) this.mutations.delete(id)
      })
      .catch(() => {})
    return task
  }
  async invalidate(paper) {
    await this.indexing.get(paper.id)?.catch(() => {})
    paper.summary = {}
    delete paper.documentVersion
    delete paper.aiHighlights
    await unlink(join(this.dataDir, 'indexes', paper.id + '.json')).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
    for (const filename of await readdir(join(this.dataDir, 'images')))
      if (filename.startsWith(paper.id + '-')) await unlink(join(this.dataDir, 'images', filename))
  }
  save(id, folder = '') {
    return this.mutate(id, () => this.savePaper(id, folder))
  }
  async savePaper(id, folder) {
    const paper = this.record(id)
    if (paper.citedBy.length) folder = 'citations'
    const directory = await this.safeFolder(folder)
    if (paper.saved && dirname(paper.path) === directory) return this.publicRecord(paper)
    await mkdir(directory, { recursive: true })
    const filename =
      paper.title
        .replace(/[^\p{L}\p{N} _.,()-]/gu, '')
        .trim()
        .slice(0, 120) || 'Paper'
    let target = join(directory, filename + '.pdf'),
      suffix = 1
    if (paper.path === target) return this.publicRecord(paper)
    while (true) {
      try {
        await copyFile(paper.path, target, constants.COPYFILE_EXCL)
        break
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
        target = join(directory, `${filename} (${++suffix}).pdf`)
      }
    }
    paper.path = target
    paper.saved = true
    const info = await stat(target)
    paper.documentVersion ||= paper.signature
    paper.signature = `${info.size}:${info.mtimeMs}`
    this.changed()
    this.emit('saved', id)
    return this.publicRecord(paper)
  }
  move(id, folder) {
    return this.mutate(id, () => this.movePaper(id, folder))
  }
  async movePaper(id, folder) {
    const paper = this.record(id)
    if (!paper.saved) return this.savePaper(id, folder)
    if (paper.citedBy.length) throw new Error('Cited papers stay in the managed citations folder.')
    const directory = await this.safeFolder(folder)
    const destination = relative(this.data.root, directory)
    if (destination === 'citations' || destination.startsWith('citations' + sep))
      throw new Error('The citations folder is managed automatically.')
    await mkdir(directory, { recursive: true })
    const target = join(directory, basename(paper.path))
    if (target === paper.path) return this.publicRecord(paper)
    try {
      await access(target)
      throw new Error('A paper with that filename already exists in this folder.')
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    await rename(paper.path, target)
    paper.path = target
    this.changed()
    return this.publicRecord(paper)
  }
  async trashPath(entry) {
    const directory = join(entry.root, '.pepe-trash')
    await mkdir(directory, { recursive: true, mode: 0o700 })
    if ((await realpath(directory)) !== directory || basename(entry.paper.id) !== entry.paper.id)
      throw new Error('Invalid library Trash location.')
    return join(directory, entry.paper.id + '.pdf')
  }
  async recoverTrash() {
    for (const entry of [...this.data.trash]) {
      if (!entry.pending) continue
      const stored = await this.trashPath(entry)
      const info = await lstat(stored).catch((error) => {
        if (error.code !== 'ENOENT') throw error
      })
      if (entry.pending === 'restore' && info) {
        const restored = await lstat(entry.destination).catch((error) => {
          if (error.code !== 'ENOENT') throw error
        })
        const marker = restoreMarker(entry.paper.id)
        if (
          restored?.isFile() &&
          restored.size === Buffer.byteLength(marker) &&
          (await readFile(entry.destination, 'utf8')) === marker
        )
          await unlink(entry.destination)
        delete entry.pending
        delete entry.destination
        continue
      }
      if (!info || entry.pending === 'restore') {
        if (entry.destination) entry.paper.path = entry.destination
        this.data.trash = this.data.trash.filter((item) => item !== entry)
        this.data.papers.push(entry.paper)
      }
      delete entry.pending
      delete entry.destination
    }
  }
  trash(id) {
    return this.mutate(folderMutation, () =>
      this.mutate(id, async () => {
        const paper = this.record(id)
        if (!paper.saved)
          throw new Error('Only papers saved in your library can be moved to Trash.')
        await this.safeFolder(dirname(relative(this.data.root, paper.path)))
        if ((await realpath(paper.path)) !== paper.path || !(await lstat(paper.path)).isFile())
          throw new Error('Choose a regular PDF inside the library.')
        await this.indexing.get(id)?.catch(() => {})
        const entry = { root: this.data.root, paper, pending: 'trash' }
        const stored = await this.trashPath(entry)
        this.data.trash.push(entry)
        this.data.papers = this.data.papers.filter((item) => item !== paper)
        try {
          await this.persist()
          await rename(paper.path, stored)
        } catch (error) {
          this.data.trash = this.data.trash.filter((item) => item !== entry)
          this.data.papers.push(paper)
          await this.persist()
          throw error
        }
        delete entry.pending
        this.changed()
        await this.writeQueue
      }),
    )
  }
  restore(id) {
    return this.mutate(folderMutation, async () => {
      const entry = this.data.trash.find(
        (item) => item.root === this.data.root && item.paper.id === id,
      )
      if (!entry) return
      const paper = entry.paper
      const stored = await this.trashPath(entry)
      if (!(await lstat(stored)).isFile()) throw new Error('The PDF in Trash is unavailable.')
      const directory = await this.safeFolder(dirname(relative(entry.root, paper.path)))
      await mkdir(directory, { recursive: true })
      const filename = basename(paper.path)
      for (let n = 1; ; n++) {
        const destination = join(
          directory,
          n === 1 ? filename : filename.slice(0, -4) + ' (' + n + ').pdf',
        )
        entry.pending = 'restore'
        entry.destination = destination
        await this.persist()
        try {
          // Reserve the name without overwriting an existing PDF, including on cloud volumes.
          await writeFile(destination, restoreMarker(id), {
            flag: 'wx',
            mode: 0o600,
          })
        } catch (error) {
          delete entry.pending
          delete entry.destination
          if (error.code === 'EEXIST') continue
          await this.persist()
          throw error
        }
        try {
          await rename(stored, destination)
        } catch (error) {
          await unlink(destination)
          delete entry.pending
          delete entry.destination
          await this.persist()
          throw error
        }
        paper.path = destination
        this.data.trash = this.data.trash.filter((item) => item !== entry)
        this.data.papers.push(paper)
        this.changed()
        await this.writeQueue
        return
      }
    })
  }
  emptyTrash(trashItem, forget = async () => {}) {
    return this.mutate(folderMutation, async () => {
      for (const entry of [...this.data.trash].filter((item) => item.root === this.data.root)) {
        const { paper } = entry
        const stored = await this.trashPath(entry)
        const info = await lstat(stored).catch((error) => {
          if (error.code !== 'ENOENT') throw error
        })
        if (info) {
          if (!info.isFile()) throw new Error('Invalid PDF in Trash.')
          await trashItem(stored)
        }
        this.data.trash = this.data.trash.filter((item) => item !== entry)
        this.data.chats = this.data.chats.filter((chat) => chat.paperId !== paper.id)
        for (const item of [...this.data.papers, ...this.data.trash.map((entry) => entry.paper)])
          item.citedBy = item.citedBy.filter((parent) => parent !== paper.id)
        this.emit('removed', paper.id)
        this.changed()
        await this.writeQueue
        await this.invalidate(paper)
        await forget(paper.id)
      }
    })
  }
  folder(operation, name, next) {
    return this.mutate(folderMutation, () => this.changeFolder(operation, name, next))
  }
  async changeFolder(operation, name, next) {
    if (!name || name === 'citations' || name.startsWith('citations/'))
      throw new Error('The citations folder is managed automatically.')
    const path = await this.safeFolder(name)
    const local = relative(this.data.root, path)
    if (!local || local === 'citations' || local.startsWith('citations' + sep))
      throw new Error('Choose an ordinary subfolder of your library.')
    if (operation === 'create') await mkdir(path, { recursive: true })
    else if (operation === 'remove')
      await rmdir(path) // Empty folders only; never remove papers.
    else if (operation === 'rename') {
      if (!next || next === 'citations' || next.startsWith('citations/'))
        throw new Error('Choose another folder name.')
      const target = await this.safeFolder(next)
      const localTarget = relative(this.data.root, target)
      if (!localTarget || localTarget === 'citations' || localTarget.startsWith('citations' + sep))
        throw new Error('Choose an ordinary subfolder of your library.')
      try {
        await access(target)
        throw new Error('That folder already exists.')
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
      await rename(path, target)
      for (const paper of [
        ...this.data.papers,
        ...this.data.trash
          .filter((entry) => entry.root === this.data.root)
          .map((entry) => entry.paper),
      ])
        if (paper.path.startsWith(path + sep)) paper.path = target + paper.path.slice(path.length)
    } else throw new Error('Unknown folder action.')
    this.changed()
    return this.snapshot()
  }
  setRoot(root) {
    return this.mutate(folderMutation, () => this.changeRoot(root))
  }
  async changeRoot(root) {
    await mkdir(root, { recursive: true })
    const next = await realpath(root)
    await mkdir(join(next, 'citations'), { recursive: true })
    this.data.root = next
    for (const paper of this.data.papers) paper.saved = false
    await this.scanFiles()
    return this.snapshot()
  }
  settings(value) {
    for (const key of ['model', 'effort', 'verbosity', 'summaryFormat'])
      if (typeof value?.[key] === 'string' && value[key].length < 100)
        this.data.settings[key] = value[key]
    for (const key of ['fast', 'autoSummary'])
      if (typeof value?.[key] === 'boolean') this.data.settings[key] = value[key]
    if (!['low', 'medium', 'high'].includes(this.data.settings.verbosity))
      this.data.settings.verbosity = 'medium'
    if (!['bullets', 'paragraph'].includes(this.data.settings.summaryFormat))
      this.data.settings.summaryFormat = 'bullets'
    this.changed()
    return this.data.settings
  }
  async close() {
    this.pool.close()
    await Promise.allSettled([...this.indexing.values(), ...this.mutations.values()])
    await this.writeQueue
  }
}
