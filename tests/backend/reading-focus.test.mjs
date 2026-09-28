import test from 'node:test'
import assert from 'node:assert/strict'
import { indexPdf } from '../../electron/pdf-worker.mjs'
import { bodyFontSize, readingLines } from '../../src/readingFocus.ts'

const index = await indexPdf('public/attention-is-all-you-need.pdf')
const font = bodyFontSize(index.pages)

test('reading focus starts in body prose and skips authors, headings and footnotes', () => {
  const lines = readingLines(index.pages[0], font)
  assert.equal(lines[0].id, 'p1-l26')
  assert.equal(lines.at(-1).id, 'p1-l43')
  assert.ok(
    lines.every((line) => !line.text.includes('@') && !line.text.includes('Equal contribution')),
  )
})

test('reading focus skips figures, wrapped captions, displayed equations and bottom notes', () => {
  const figures = readingLines(index.pages[2], font)
  assert.equal(figures[0].id, 'p3-l3')
  const lines = readingLines(index.pages[3], font)
  assert.equal(lines[0].id, 'p4-l6')
  assert.equal(lines.at(-1).id, 'p4-l41')
  const beforeEquation = lines.findIndex((line) => line.id === 'p4-l14')
  assert.equal(lines[beforeEquation + 1].id, 'p4-l21')
  assert.ok(!lines.some((line) => captionOrNote(line.text)))
})
const captionOrNote = (text) =>
  /^(?:Figure 2|attention layers running in parallel|4 To illustrate)/.test(text)

test('inline math fragments stay attached to their body-text row without losing adjacent lines', () => {
  const lines = readingLines(index.pages[3], font)
  assert.ok(lines.some((line) => line.id === 'p4-l7'))
  const inline = lines.find((line) => line.id === 'p4-l8')
  assert.deepEqual(inline.lineIds, ['p4-l8', 'p4-l9', 'p4-l10'])
  assert.match(inline.text, /√ d k/)
  assert.deepEqual(lines.find((line) => line.id === 'p4-l23').lineIds, [
    'p4-l23',
    'p4-l24',
    'p4-l25',
  ])
})

test('interleaved PDF objects are read down the left column before the right column', () => {
  const page = { number: 2, width: 600, height: 800, lines: [] }
  for (let i = 0; i < 4; i++)
    for (let col = 0; col < 2; col++)
      page.lines.push({
        id: `p2-l${i * 2 + col + 1}`,
        text: `The ${col === 0 ? 'left' : 'right'} column provides evidence about the proposed method.`,
        x: col === 0 ? 0.1 : 0.55,
        y: 0.1 + i * 0.016,
        width: 0.35,
        height: 10 / 800,
      })
  page.lines.unshift({
    id: 'plot-title',
    text: 'Inet10 – LeJEPA pretrained, frozen backbone, linear eval – 50 architectures',
    x: 0.1,
    y: 0.07,
    width: 0.8,
    height: 10 / 800,
  })
  const lines = readingLines(page, 10)
  assert.deepEqual(
    lines.map((line) => line.id),
    ['p2-l1', 'p2-l3', 'p2-l5', 'p2-l7', 'p2-l2', 'p2-l4', 'p2-l6', 'p2-l8'],
  )
})

test('image-only pages and isolated diagram labels do not create focus targets', () => {
  const page = { number: 1, width: 600, height: 800, lines: [] }
  assert.deepEqual(readingLines(page, 10), [])
  page.lines = ['Input sequence', 'Scaled Dot-Product Attention', 'Output probabilities'].map(
    (text, i) => ({
      id: `p1-l${i + 1}`,
      text,
      x: 0.4,
      y: 0.2 + i * 0.1,
      width: 0.2,
      height: 10 / 800,
    }),
  )
  assert.deepEqual(readingLines(page, 10), [])
})
