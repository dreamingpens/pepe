import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Research } from '../../electron/research.mjs'
import {
  highlightOptions,
  highlightPlan,
  highlightSections,
  summaryPoints,
} from '../../electron/highlight-plan.mjs'
import { aiHighlights } from '../../electron/annotations.mjs'

function fixture() {
  const texts = [
    'Abstract',
    'The method learns useful representations from unlabeled inputs.',
    '1 Introduction',
    'Existing approaches require expensive labels for every training example.',
    'Our aim is to learn representations with fewer human annotations.',
    '2 Method',
    'We train an encoder using two views of each input image.',
    'The loss aligns the representations while preserving their variance.',
    '2.1 Implementation',
    'Model',
    'Each training step evaluates two independently augmented views.',
    '3 Results',
    'The encoder improves the downstream benchmark with fewer labels.',
    'Evaluation covers multiple datasets and different encoder architectures.',
    'References',
    'A bibliography entry that must not be selected as a finding.',
  ]
  return {
    title: 'Test paper',
    pages: [
      {
        number: 1,
        width: 600,
        height: 1000,
        lines: texts.map((text, i) => ({
          id: `p1-l${i + 1}`,
          text,
          x: 0.1,
          y: 0.1 + i * 0.03,
          width: 0.75,
          height: [0, 2, 5, 11, 14].includes(i) ? 0.012 : 0.01,
        })),
      },
    ],
  }
}

test('sections use main headings, keep subsections, and exclude table headers and references', () => {
  const groups = highlightSections(fixture())
  assert.deepEqual(
    groups.map((g) => g.label),
    ['Abstract', '1 Introduction', '2 Method', '3 Results'],
  )
  assert.ok(groups[2].lines.some((l) => l.text === '2.1 Implementation'))
  assert.ok(!groups.flatMap((g) => g.lines).some((l) => /bibliography/.test(l.text)))
})

test('an unlabeled abstract is retained without treating affiliations as a section', () => {
  const index = fixture()
  index.pages[0].lines[0].text = '1 Example University 2 Research Institute'
  index.pages[0].lines[0].height = 0.01
  index.pages[0].lines[1].text =
    'This paper studies how to learn useful representations from unlabeled input images.'
  const groups = highlightSections(index)
  assert.equal(groups[0].label, 'Opening / abstract')
  assert.equal(groups[0].lines[0].id, 'p1-l2')
  assert.ok(!groups.some((group) => /University/.test(group.label)))
})

test('section quotas enforce group identity, exact bounds, overlap removal, and more than twelve highlights', () => {
  const index = fixture()
  const plan = highlightPlan(index, highlightOptions({ mode: 'sections', perSection: 1 }))
  const passage = (line, groupId) => ({
    groupId,
    page: 1,
    startLine: line.id,
    endLine: line.id,
    quote: line.text,
  })
  const lines = index.pages[0].lines
  const result = aiHighlights(
    JSON.stringify({
      highlights: [
        passage(lines[3], 'made-up-group'),
        passage(lines[6], 'section-2'), // Method cannot fill Introduction's quota.
        passage(lines[3], 'section-2'),
        passage(lines[4], 'section-2'), // One per section, even if the AI returns more.
        passage(lines[6], 'section-3'),
        passage(lines[6], 'section-3'),
      ],
    }),
    index,
    'green',
    plan.context,
    plan,
  )
  assert.equal(result.length, 2)
  assert.deepEqual(
    result.map((h) => h.basis.label),
    ['1 Introduction', '2 Method'],
  )

  const many = structuredClone(index)
  many.pages[0].lines = Array.from({ length: 16 }, (_, i) => ({
    ...lines[3],
    id: `p1-l${i + 1}`,
    text: `Verified sentence number ${i + 1} provides a distinct research finding.`,
  }))
  const context = many.pages[0].lines.map((l) => `[${l.id}] ${l.text}`).join('\n')
  const expanded = aiHighlights(
    JSON.stringify({ highlights: many.pages[0].lines.map((l) => passage(l)) }),
    many,
    'blue',
    context,
    { limit: 16 },
  )
  assert.equal(expanded.length, 16)
})

test('summary mode uses saved nested bullet claims and prioritizes their cited evidence', () => {
  const summary = {
    text: '- **Method**\n  - Two views per image. [p. 1](paper://page/1#line=p1-l7)\n    - Preserve variance.\n- **Findings**\n  - Better benchmark results. [p. 1](paper://page/1#line=p1-l13)\n- Coverage is limited to 10 supplied pages.',
  }
  const points = summaryPoints(summary)
  assert.equal(points.length, 3)
  const plan = highlightPlan(
    fixture(),
    highlightOptions({ mode: 'summary', focus: 'Focus on the training objective' }),
    summary,
  )
  assert.match(plan.instructions, /Two views per image/)
  assert.match(plan.instructions, /Focus on the training objective/)
  assert.match(plan.context, /\[p1-l7\]/)
  assert.equal(plan.limit, 3)
  assert.equal(plan.perGroup, 1)
  assert.deepEqual(points[0].sourceLines, ['p1-l7'])
  assert.throws(() => summaryPoints({ text: 'No bullets' }), /bullet point summary/)
})

test('a limited context preserves excerpts in every main section and reports partial line coverage', () => {
  const index = fixture()
  index.pages[0].lines = []
  for (let section = 1; section <= 3; section++) {
    const offset = index.pages[0].lines.length
    index.pages[0].lines.push({
      id: `p1-l${offset + 1}`,
      text: `${section} Section`,
      x: 0.1,
      y: 0.1,
      height: 0.012,
      width: 0.8,
    })
    for (let i = 0; i < 100; i++)
      index.pages[0].lines.push({
        id: `p1-l${offset + i + 2}`,
        text: `Research evidence ${section}-${i}. `.repeat(3),
        x: 0.1,
        y: 0.2,
        height: 0.01,
        width: 0.8,
      })
  }
  const plan = highlightPlan(index, highlightOptions({ mode: 'sections' }), null, 10_000)
  for (const group of plan.groups)
    assert.ok(group.lines.some((l) => plan.context.includes(`[${l.id}]`)))
  assert.match(plan.coverage, /of 303 main-text lines/)
  assert.ok(plan.context.length < 11_000)
})

test('highlight preferences validate quantities and freeform focus before generating', () => {
  for (const input of [
    { mode: 'unknown' },
    { perSection: 0 },
    { perSection: 6 },
    { count: 0 },
    { count: 25 },
    { focus: 'x'.repeat(1201) },
    { color: 'red' },
  ])
    assert.throws(() => highlightOptions(input))
  assert.equal(highlightOptions().mode, 'important')
})

test('AI highlighting retries only unfilled groups and preserves manual annotations', async () => {
  const index = fixture()
  const paper = {
    id: 'paper',
    signature: 'current',
    highlights: [{ id: 'manual', origin: 'manual', signature: 'current' }],
  }
  const library = Object.assign(new EventEmitter(), {
    data: {
      papers: [paper],
      chats: [],
      settings: { model: 'test-model', effort: 'medium', autoSummary: false },
    },
    record: () => paper,
    index: async () => index,
    changed: () => {},
    publicRecord: (record) => structuredClone(record),
  })
  let calls = 0
  const codex = Object.assign(new EventEmitter(), {
    status: async () => ({ connected: true, models: [{ id: 'test-model', efforts: ['medium'] }] }),
    answer: async ({ text }) => {
      calls++
      const groups = JSON.parse(text.match(/<highlight-groups>(.*?)<\/highlight-groups>/s)[1])
      if (calls === 2)
        assert.deepEqual(
          groups.map((group) => group.id),
          ['section-3'],
        )
      return {
        text: JSON.stringify({
          highlights: groups.map((group) => {
            const start = index.pages[0].lines.findIndex((line) => line.id === group.startLine)
            const line = index.pages[0].lines[start + 1]
            return {
              groupId: group.id,
              page: 1,
              startLine: line.id,
              endLine: line.id,
              quote:
                calls === 1 && group.id === 'section-3'
                  ? 'An invented sentence that the source cannot verify.'
                  : line.text,
            }
          }),
        }),
      }
    },
  })
  const research = new Research(library, codex, () => {})
  try {
    const result = await research.highlight('paper', { mode: 'sections', perSection: 1 })
    assert.equal(calls, 2)
    assert.equal(result.aiHighlights.count, 4)
    assert.ok(result.aiHighlights.groups.every((group) => group.count === 1))
    assert.equal(result.highlights[0].id, 'manual')
  } finally {
    research.close()
  }
})
