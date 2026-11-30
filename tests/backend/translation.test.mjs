import test from 'node:test'
import assert from 'node:assert/strict'
import { paperSentences } from '../../shared/sentences.mjs'
import {
  Translations,
  parseSectionTranslation,
  TRANSLATION_MODEL,
} from '../../electron/translation.mjs'
const line = (id, text, y = 0.1) => ({ id, text, x: 0.1, y, width: 0.8, height: 0.02 })

test('sentences span lines/pages, split within a line, and preserve decimals and abbreviations', () => {
  const sentences = paperSentences([
    {
      number: 1,
      lines: [
        line('a', 'See Fig. 2 for a score of 3.14. Another sentence'),
        line('b', 'continues on', 0.125),
      ],
    },
    { number: 2, lines: [line('c', 'the next page. Last one.')] },
  ])
  assert.deepEqual(
    sentences.map((s) => s.text),
    [
      'See Fig. 2 for a score of 3.14.',
      'Another sentence continues on the next page.',
      'Last one.',
    ],
  )
  assert.deepEqual(
    sentences[1].rects.map((r) => r.page),
    [1, 1, 2],
  )
  assert.ok(sentences[1].rects[0].x > sentences[0].rects[0].x)
  assert.equal(new Set(sentences.map((s) => s.id)).size, 3)
})

function fixture(count = 8) {
  const paper = { id: 'paper', signature: 'v1', title: 'Test paper' }
  const pages = [
    {
      number: 1,
      lines: Array.from({ length: count }, (_, i) => [
        { ...line(`h${i}`, `${i + 1} Section`, i * 0.1), height: 0.03 },
        line(
          `b${i}`,
          'A full paragraph of research text with equations and technical details.',
          i * 0.1 + 0.03,
        ),
      ]).flat(),
    },
  ]
  const library = {
    data: { papers: [paper], settings: {} },
    record: () => paper,
    index: async () => ({ pages }),
    changed() {},
  }
  let calls = 0
  const codex = {
    status: async () => ({
      connected: true,
      models: [{ id: TRANSLATION_MODEL, efforts: ['low'] }],
    }),
    answer: async ({ settings, instructions, text }) => {
      calls++
      assert.equal(settings.model, 'gpt-6-luna')
      assert.equal(settings.effort, 'low')
      assert.ok(instructions.includes('Do not return JSON'))
      assert.ok(text.includes('<source>'))
      const ids = [...text.split('</source>')[0].matchAll(/\[\[([^\]]+)\]\]/g)].map(
        (match) => match[1],
      )
      return {
        text:
          ids.map((id) => `[[${id}]]\n번역된 문장입니다.`).join('\n\n') +
          '\n[[TRANSLATION_COMPLETE]]',
      }
    },
  }
  return { paper, library, codex, pages, calls: () => calls }
}

test('section parser preserves every source line and detects top-level headings', async () => {
  const { paperSections } = await import('../../shared/sections.mjs')
  const f = fixture(3)
  const sections = paperSections(f.pages)
  assert.equal(sections.length, 3)
  assert.equal(sections[1].title, '2 Section')
  assert.equal(
    sections.map((s) => s.text).join('\n'),
    f.pages[0].lines.map((l) => l.text).join('\n'),
  )
})
test('sentence alignment requires exact IDs, order, all sentences and completion', () => {
  const sentences = [{ id: 'a' }, { id: 'b' }]
  const parsed = parseSectionTranslation(
    '[[a]]\n첫 문장.\n[[b]]\n두 번째 문장.\n[[TRANSLATION_COMPLETE]]',
    sentences,
  )
  assert.deepEqual(parsed.aligned, { a: '첫 문장.', b: '두 번째 문장.' })
  for (const text of [
    '[[a]]\n문장.',
    '[[a]]\n문장.\n[[TRANSLATION_COMPLETE]]',
    '[[b]]\n문장.\n[[a]]\n문장.\n[[TRANSLATION_COMPLETE]]',
    '[[a]]\n문장.\n[[a]]\n문장.\n[[TRANSLATION_COMPLETE]]',
  ])
    assert.throws(() => parseSectionTranslation(text, sentences))
})
test('Luna translates sections once, shares jobs, caches results, and invalidates changed PDFs', async () => {
  const f = fixture(),
    service = new Translations(f.library, f.codex)
  const [result] = await Promise.all([service.start('paper'), service.start('paper')])
  assert.equal(result.status, 'ready')
  assert.equal(result.completed, 8)
  assert.equal(result.sections.length, 8)
  assert.equal(f.calls(), 8)
  await service.start('paper')
  assert.equal(f.calls(), 8)
  f.paper.signature = 'v2'
  assert.deepEqual((await service.get('paper')).translations, {})
})
test('failed sections retain completed results and resume without repeating completed sections', async () => {
  const f = fixture(4),
    answer = f.codex.answer
  f.codex.answer = async (args) => {
    if (args.text.includes('Section: "2 Section"')) throw new Error('Disconnected')
    return answer(args)
  }
  await assert.rejects(new Translations(f.library, f.codex).start('paper'), /Disconnected/)
  assert.ok(f.paper.translation.completed > 0)
  const completed = f.paper.translation.completed
  const calls = f.calls()
  f.codex.answer = answer
  const result = await new Translations(f.library, f.codex).start('paper')
  assert.equal(result.completed, 4)
  assert.equal(f.calls() - calls, 4 - completed)
})
test('incomplete responses are retried but never cached as completed', async () => {
  const f = fixture(1)
  let calls = 0
  f.codex.answer = async () => {
    calls++
    return { text: 'partial' }
  }
  await assert.rejects(new Translations(f.library, f.codex).start('paper'), /incomplete/)
  assert.equal(calls, 3)
  assert.equal(f.paper.translation.completed, 0)
})
test('document replacement prevents an in-flight section from being saved', async () => {
  const f = fixture(1),
    answer = f.codex.answer
  f.codex.answer = async (args) => {
    f.paper.signature = 'v2'
    return answer(args)
  }
  await assert.rejects(new Translations(f.library, f.codex).start('paper'), /changed/)
  assert.deepEqual((await new Translations(f.library, f.codex).get('paper')).translations, {})
})
test('unavailable Luna fails explicitly without silently switching models', async () => {
  const f = fixture()
  f.codex.status = async () => ({ connected: true, models: [] })
  await assert.rejects(new Translations(f.library, f.codex).start('paper'), /not available/)
  assert.equal(f.calls(), 0)
})
test('concurrency is bounded and progress is saved while other sections are pending', async () => {
  const f = fixture(8),
    answer = f.codex.answer
  let active = 0,
    peak = 0
  f.codex.answer = async (args) => {
    peak = Math.max(peak, ++active)
    await new Promise((resolve) => setTimeout(resolve, 5))
    active--
    return answer(args)
  }
  const result = await new Translations(f.library, f.codex).start('paper')
  assert.equal(peak, 3)
  assert.equal(result.completed, 8)
})

test('subsections have source-line membership for bilingual focus and preserve every line', async () => {
  const { paperSections } = await import('../../shared/sections.mjs')
  const heading = (id, text) => ({ ...line(id, text), height: 0.03 })
  const pages = [
    {
      number: 1,
      lines: [
        heading('h5', '5 Experiments'),
        heading('h51', '5.1 Prediction'),
        line('b51', 'Long research paragraph. '.repeat(600)),
        heading('h52', '5.2 Generalization'),
        line('b52', 'More research text.'),
      ],
    },
  ]
  const sections = paperSections(pages)
  assert.ok(sections.some((s) => s.title === '5.1 Prediction'))
  assert.ok(sections.find((s) => s.lineIds.includes('b52')).title === '5.2 Generalization')
  assert.deepEqual(
    sections.flatMap((s) => s.lineIds),
    pages[0].lines.map((l) => l.id),
  )
  assert.equal(
    sections.map((s) => s.text).join('\n'),
    pages[0].lines.map((l) => l.text.trim()).join('\n'),
  )
})

for (const format of [3, 5])
  test(`cached Markdown format ${format} remains readable but must obtain updated alignment`, async () => {
    const f = fixture(1)
    f.paper.translation = {
      version: 'v1',
      format,
      model: TRANSLATION_MODEL,
      status: 'ready',
      translations: { 'section-h0': '기존 번역' },
      aligned: { 'h0-s0': 'Older sentence boundary' },
    }
    const service = new Translations(f.library, f.codex)
    const before = await service.get('paper')
    assert.equal(before.needsAlignment, true)
    assert.equal(before.translations['section-h0'], '기존 번역')
    assert.deepEqual(before.aligned, {})
    const after = await service.start('paper')
    assert.equal(after.status, 'ready')
    assert.equal(after.format, 6)
    assert.ok(after.sections[0].sentences.every((sentence) => after.aligned[sentence.id]))
  })

test('missing sentence markers retry only missing entries without discarding valid alignment', async () => {
  const f = fixture(1)
  let requests = []
  f.codex.answer = async ({ text }) => {
    const ids = [...text.split('</source>')[0].matchAll(/\[\[([^\]]+)\]\]/g)].map((m) => m[1])
    requests.push(ids)
    return { text: `[[${ids[0]}]]\n번역.\n[[TRANSLATION_COMPLETE]]` }
  }
  const result = await new Translations(f.library, f.codex).start('paper')
  assert.equal(result.status, 'ready')
  assert.equal(requests.length, 2)
  assert.equal(requests[1].length, 1)
  assert.notEqual(requests[0][0], requests[1][0])
})
