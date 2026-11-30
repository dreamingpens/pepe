import test from 'node:test'
import assert from 'node:assert/strict'
import { passageReferences, citationContext } from '../../electron/citation-context.mjs'
const references = [1, 2, 3].map((number) => ({
  id: `r${number}`,
  key: String(number),
  number,
  title: `Paper ${number}`,
  text: `Bibliography ${number}`,
}))
const index = {
  references,
  pages: [
    {
      number: 1,
      lines: [
        { text: 'An earlier approach [1, 2] works.', citations: [{ referenceIds: ['r1', 'r2'] }] },
        { text: 'Unrelated work [3].', citations: [{ referenceIds: ['r3'] }] },
      ],
    },
  ],
}
test('selected citations are deduplicated and exclude unrelated lines', () => {
  assert.deepEqual(
    passageReferences(index, { page: 1, text: 'An earlier approach [1,\n2] works.' }).map(
      (r) => r.id,
    ),
    ['r1', 'r2'],
  )
  assert.deepEqual(passageReferences(index, null), [])
  assert.deepEqual(passageReferences(index, { page: 1, text: 'No citation.' }), [])
})
test('citation context loads cited full text and discloses unavailable sources', async () => {
  const downloads = []
  const context = await citationContext({
    index,
    passage: { page: 1, text: 'An earlier approach [1, 2] works.' },
    paperId: 'parent',
    resolver: {
      resolve: async (ref) =>
        ref.id === 'r1' ? { pdfUrl: 'https://example.org/paper.pdf', title: ref.title } : null,
    },
    library: {
      download: async (args) => {
        downloads.push(args)
        return { id: 'child' }
      },
      index: async () => ({
        pages: [{ number: 1, lines: [{ text: 'Evidence from the cited paper.' }] }],
      }),
    },
    cancelled: () => false,
  })
  assert.match(context, /Evidence from the cited paper/)
  assert.match(context, /Paper 2[\s\S]*Full text unavailable/)
  assert.doesNotMatch(context, /Paper 3/)
  assert.equal(downloads[0].save, false)
  assert.equal(downloads[0].citedBy, 'parent')
})
test('stopping before citation resolution prevents downloads', async () => {
  await assert.rejects(
    citationContext({ index, passage: { page: 1, text: '[1]' }, cancelled: () => true }),
    /Response stopped/,
  )
})
