import { exportMobileLibrary } from './mobile-export.mjs'
import { PaperMetrics, rankPapers } from './paper-metrics.mjs'
import { Library } from './library.mjs'
import { Codex } from './codex.mjs'
import { Translations } from './translation.mjs'
import { PdfTranslations } from './pdf-translation.mjs'
import { Research } from './research.mjs'
import { searchPapers } from './network.mjs'
import { ReferenceResolver } from './reference-resolver.mjs'
import { join } from 'node:path'
import { createTrashItem } from './trash.mjs'

export async function createServices({ dataDir, root, sample, publish, dialog, shell, getWindow }) {
  const library = await new Library(dataDir, root).init()
  const codex = new Codex(join(dataDir, 'codex-workspace'))
  const resolver = new ReferenceResolver({ cacheFile: join(dataDir, 'reference-matches.json') })
  const research = new Research(library, codex, publish, resolver)
  const translations = new Translations(library, codex)
  const pdfTranslations = await new PdfTranslations(library).init()
  const trashItem = createTrashItem({ shell })
  library.on('change', () => publish({ type: 'library' }))
  library.on('problem', (error) => publish({ type: 'problem', error }))
  const metrics = new PaperMetrics()
  const discovered = new Map()
  const applyMetrics = (paper, result) => {
    for (const key of ['citationCount', 'citationSource', 'citationUpdatedAt', 'publishedAt'])
      if (result[key] !== undefined) paper[key] = result[key]
  }
  let metricsRefresh
  const refreshMetrics = () => {
    if (metricsRefresh) return metricsRefresh
    const papers = [...library.data.papers]
    metricsRefresh = metrics
      .enrich(papers)
      .then((results) => {
        results.forEach((result, i) => {
          if (library.data.papers.includes(papers[i])) applyMetrics(papers[i], result)
        })
        library.changed()
      })
      .finally(() => {
        metricsRefresh = null
      })
    return metricsRefresh
  }
  void refreshMetrics()
  const actions = {
    'link/open': async (data) => {
      let url
      try {
        url = new URL(data.url)
      } catch {
        throw new Error('Invalid website link.')
      }
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
        throw new Error('Only HTTP and HTTPS website links can be opened.')
      await shell.openExternal(url.href)
    },
    'library/export-mobile': async () => {
      const choice = await dialog.showOpenDialog(getWindow(), {
        title: 'Export for iPhone — choose an iCloud Drive folder',
        properties: ['openDirectory', 'createDirectory'],
      })
      if (choice.canceled) return null
      return exportMobileLibrary(library, choice.filePaths[0])
    },
    'library/state': () => library.snapshot(),
    'library/refresh': async () => {
      await library.scan()
      await refreshMetrics()
      return library.snapshot()
    },
    'library/root': async () => {
      const choice = await dialog.showOpenDialog(getWindow(), {
        title: 'Choose your paper library',
        properties: ['openDirectory', 'createDirectory'],
      })
      return choice.canceled ? library.snapshot() : library.setRoot(choice.filePaths[0])
    },
    'library/folder': (data) => library.folder(data.operation, data.name, data.next),
    'paper/sample': () => library.register(sample, { title: 'Attention Is All You Need' }),
    'paper/get': (data) => library.publicRecord(library.record(data.id)),
    'paper/index': (data) => library.index(data.id),
    'paper/save': (data) => library.save(data.id, data.folder),
    'paper/move': (data) => library.move(data.id, data.folder),
    'paper/trash': (data) => library.trash(data.id),
    'paper/restore': (data) => library.restore(data.id),
    'library/empty-trash': () => library.emptyTrash(trashItem, (id) => pdfTranslations.forget(id)),
    'paper/download': async (data) => {
      const paper = await library.download(data)
      const metadata = discovered.get(paper.sourceUrl)
      if (metadata) applyMetrics(paper, metadata)
      const [result] = await metrics.enrich([paper])
      applyMetrics(library.record(paper.id), result)
      library.changed()
      return library.publicRecord(library.record(paper.id))
    },
    'paper/search': async (data) => {
      const search = await searchPapers(String(data.query || ''))
      for (const result of search.results) {
        const saved = library.paperForSource(result.pdfUrl || result.url)
        if (saved && result.citationCount === undefined) {
          for (const key of ['citationCount', 'citationSource', 'citationUpdatedAt'])
            if (saved[key] !== undefined) result[key] = saved[key]
        }
      }
      search.results = rankPapers(await metrics.enrich(search.results))
      for (const result of search.results) {
        discovered.set(result.pdfUrl || result.url, result)
        if (discovered.size > 500) discovered.delete(discovered.keys().next().value)
      }
      for (const result of search.results) {
        const saved = library.paperForSource(result.pdfUrl || result.url)
        if (saved) applyMetrics(saved, result)
      }
      library.changed()
      return {
        ...search,
        results: search.results.map((result) => ({
          ...result,
          paperId: library.paperForSource(result.pdfUrl || result.url)?.id,
        })),
      }
    },
    'paper/resolve': async (data) => {
      const index = await library.index(data.paperId)
      const reference = index.references.find((r) => r.id === data.referenceId)
      if (!reference) throw new Error('Reference not found.')
      return resolver.resolve(reference, { refresh: data.refresh === true })
    },
    'paper/translation': (data) => translations.get(data.id),
    'paper/translate': (data) => translations.start(data.id),
    'paper/pdf-translation': (data) => pdfTranslations.get(data.id),
    'paper/translate-pdf': (data) => pdfTranslations.start(data.id),
    'paper/pdf-translation-index': (data) => pdfTranslations.index(data.id),
    'paper/summary': (data) => research.summarize(data.id, data.format, data.force === true),
    'paper/review': (data) => library.review(data.id, data),
    'paper/highlight/add': (data) => library.addHighlight(data.id, data),
    'paper/highlight/edit': (data) => library.editHighlight(data.id, data.highlightId, data.color),
    'paper/highlight/remove': (data) => library.removeHighlight(data.id, data.highlightId),
    'paper/highlight/visibility': (data) =>
      library.highlightVisibility(data.id, data.color, data.visible),
    'paper/highlight/ai': (data) =>
      research.highlight(data.id, {
        ...data.options,
        color: data.color || data.options?.color || 'blue',
      }),
    'settings/save': (data) => {
      const settings = library.settings(data)
      if (settings.autoSummary) research.resumeSummaries()
      return settings
    },
    'ai/status': async () => {
      const status = await codex.status()
      if (status.connected) research.resumeSummaries()
      return status
    },
    'ai/reconnect': async () => {
      const status = await codex.reconnect()
      if (status.connected) research.resumeSummaries()
      return status
    },
    'ai/runtime': () => codex.runtime(),
    'ai/update': async () => {
      const status = await codex.reconnect(true)
      if (status.connected) research.resumeSummaries()
      return status
    },
    'ai/login': async () => {
      const login = await codex.login()
      const url = new URL(login.authUrl)
      if (
        url.protocol !== 'https:' ||
        !['auth.openai.com', 'chatgpt.com', 'auth0.openai.com'].includes(url.hostname)
      )
        throw new Error('Codex returned an unexpected sign-in URL.')
      await shell.openExternal(url.href)
      return { loginId: login.loginId }
    },
    'ai/cancelLogin': (data) => codex.cancelLogin(data.loginId),
    'chat/list': (data) => research.chats(data.query, data.paperId),
    'chat/new': (data) => research.newChat(data.paperId, data.fromId),
    'chat/get': (data) => research.chat(data.id),
    'chat/send': (data) => research.send(data),
    'chat/stop': (data) => research.stop(data.requestId),
  }
  return {
    library,
    codex,
    research,
    pdfTranslations,
    async invoke(method, data = {}) {
      if (!Object.hasOwn(actions, method)) throw new Error('Unknown reader action.')
      return actions[method](data)
    },
    async close() {
      await metricsRefresh
      research.close()
      await pdfTranslations.close()
      await codex.close()
      await resolver.close()
      await library.close()
    },
  }
}
