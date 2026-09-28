import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, copyFile, rm, stat, utimes } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { EventEmitter } from 'node:events'
import { Library } from '../../electron/library.mjs'
import { Research } from '../../electron/research.mjs'
import { aiHighlights, manualHighlight } from '../../electron/annotations.mjs'

const selection = {
  color: 'yellow',
  text: 'A selected passage',
  parts: [{ page: 1, rects: [{ x: 0.1, y: 0.2, width: 0.4, height: 0.02 }] }],
}

test('highlight validation rejects invalid geometry, colors and page ranges', () => {
  assert.equal(manualHighlight(selection, 2).origin, 'manual')
  assert.throws(() => manualHighlight({ ...selection, color: 'red' }, 2), /color/)
  assert.throws(() => manualHighlight({ ...selection, text: '' }, 2), /passage/)
  for (const rect of [
    { x: NaN, y: 0, width: 0.1, height: 0.1 },
    { x: 0.9, y: 0, width: 0.5, height: 0.1 },
    { x: -1, y: 0, width: 0.5, height: 0.1 },
  ])
    assert.throws(
      () => manualHighlight({ ...selection, parts: [{ page: 1, rects: [rect] }] }, 2),
      /inside/,
    )
  assert.throws(() => manualHighlight(selection, 0), /page/)
})

test('AI highlights require verified quotes and supplied line IDs, including wrapped words', () => {
  const index = {
    pages: [
      {
        number: 1,
        lines: [
          { id: 'p1-l1', text: 'Our method uses self-', x: 0.1, y: 0.1, width: 0.4, height: 0.02 },
          {
            id: 'p1-l2',
            text: 'supervision to learn useful representations.',
            x: 0.1,
            y: 0.13,
            width: 0.4,
            height: 0.02,
          },
        ],
      },
    ],
  }
  const passage = {
    page: 1,
    startLine: 'p1-l1',
    endLine: 'p1-l2',
    quote: 'Our method uses selfsupervision to learn useful representations.',
    reason: 'Main method',
  }
  const context = '[p1-l1] [p1-l2]'
  const highlights = aiHighlights(
    JSON.stringify({
      highlights: [
        passage,
        passage,
        { ...passage, quote: 'Invented claims never mentioned in this PDF.' },
      ],
    }),
    index,
    'blue',
    context,
  )
  assert.equal(highlights.length, 1)
  assert.equal(highlights[0].parts[0].rects.length, 2)
  assert.equal(highlights[0].origin, 'ai')
  assert.throws(
    () => aiHighlights(JSON.stringify({ highlights: [passage] }), index, 'blue', '[p1-l1]'),
    /verified/,
  )
  assert.throws(
    () =>
      aiHighlights(
        JSON.stringify({ highlights: [{ ...passage, endLine: 'p1-l99' }] }),
        index,
        'blue',
        context,
      ),
    /verified/,
  )
  assert.throws(() => aiHighlights('not JSON', index, 'blue', context), /valid highlights/)
})

test('reviews and highlights survive saving, moves and restarts; changed PDFs retain old marks safely', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'pepe-annotations-'))
  let library = await new Library(join(base, 'data'), join(base, 'papers')).init()
  t.after(async () => {
    await library.close()
    await rm(base, { recursive: true, force: true })
  })
  const original = join(base, 'original.pdf')
  await copyFile(resolve('public/attention-is-all-you-need.pdf'), original)
  const paper = await library.register(original)
  await library.index(paper.id)
  await library.review(paper.id, { rating: 5, review: 'Useful ideas for my next experiment.' })
  await assert.rejects(library.review(paper.id, { rating: 6 }), /rating/)
  await assert.rejects(library.review(paper.id, { review: 'a'.repeat(1001) }), /1,000/)
  await assert.rejects(
    library.addHighlight(paper.id, { ...selection, documentVersion: 'old' }),
    /changed/,
  )
  const highlighted = await library.addHighlight(paper.id, {
    ...selection,
    documentVersion: paper.documentVersion,
  })
  const highlightId = highlighted.highlights[0].id
  await library.editHighlight(paper.id, highlightId, 'pink')
  await library.highlightVisibility(paper.id, 'pink', false)
  await library.save(paper.id, 'Read')
  await library.move(paper.id, 'Reviewed')
  let record = library.publicRecord(library.record(paper.id))
  assert.equal(record.documentVersion, paper.documentVersion)
  assert.equal(record.highlights[0].stale, false)
  await library.close()
  library = await new Library(join(base, 'data'), join(base, 'papers')).init()
  record = library.publicRecord(library.record(paper.id))
  assert.equal(record.rating, 5)
  assert.match(record.review, /next experiment/)
  assert.equal(record.highlights[0].color, 'pink')
  assert.equal(record.highlightVisibility.pink, false)
  const path = library.record(paper.id).path,
    info = await stat(path)
  await utimes(path, info.atime, new Date(info.mtimeMs + 5000))
  await library.scan()
  await library.index(paper.id)
  record = library.publicRecord(library.record(paper.id))
  assert.equal(record.highlights.length, 1)
  assert.equal(record.highlights[0].stale, true)
  assert.equal(record.rating, 5)
  await library.removeHighlight(paper.id, highlightId)
  assert.equal(library.record(paper.id).highlights.length, 0)
})

test('AI highlighting deduplicates requests, preserves manual marks and retains suggestions on failure', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'pepe-ai-highlights-'))
  const library = await new Library(join(base, 'data'), join(base, 'papers')).init()
  t.after(async () => {
    await library.close()
    await rm(base, { recursive: true, force: true })
  })
  const paper = await library.register(resolve('public/attention-is-all-you-need.pdf'))
  const index = await library.index(paper.id)
  const line = index.pages[0].lines.find((line) => line.text.length > 65)
  const codex = new EventEmitter()
  let calls = 0,
    finish
  codex.status = async () => ({
    connected: true,
    models: [{ id: library.data.settings.model, efforts: ['medium'], defaultEffort: 'medium' }],
  })
  codex.answer = async () => {
    calls++
    return new Promise((resolve) => {
      finish = resolve
    })
  }
  const research = new Research(library, codex, () => {})
  t.after(() => research.close())
  const first = research.highlight(paper.id),
    second = research.highlight(paper.id)
  await library.addHighlight(paper.id, { ...selection, documentVersion: paper.documentVersion })
  while (!finish) await new Promise((resolve) => setTimeout(resolve, 5))
  finish({
    text: JSON.stringify({
      highlights: [
        {
          page: 1,
          startLine: line.id,
          endLine: line.id,
          quote: line.text,
          reason: 'Main contribution.',
        },
      ],
    }),
  })
  await Promise.all([first, second])
  assert.equal(calls, 1)
  assert.deepEqual(
    library.record(paper.id).highlights.map((item) => item.origin),
    ['manual', 'ai'],
  )
  const before = JSON.stringify(library.record(paper.id).highlights)
  codex.answer = async () => {
    throw new Error('Service unavailable')
  }
  await assert.rejects(research.highlight(paper.id), /unavailable/)
  assert.equal(JSON.stringify(library.record(paper.id).highlights), before)
  assert.equal(library.record(paper.id).aiHighlights.status, 'error')
})
