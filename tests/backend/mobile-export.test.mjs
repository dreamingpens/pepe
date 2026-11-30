import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exportMobileLibrary } from '../../electron/mobile-export.mjs'

test('iPhone export copies only saved PDFs and portable metadata, preserving user files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pepe-mobile-'))
  try {
    const source = join(root, 'source.pdf')
    await writeFile(source, '%PDF-1.7 fixture')
    await mkdir(join(root, 'private'))
    const output = join(root, 'export')
    await mkdir(output)
    await writeFile(join(output, 'personal.txt'), 'keep')
    const paper = {
      id: 'abc-123',
      path: source,
      saved: true,
      title: 'Paper',
      author: 'Author',
      folder: 'AI',
      citationCount: 0,
      summary: { bullets: { status: 'ready', text: '- Finding' } },
      review: 'Useful',
      secret: 'never export',
      searchText: 'private index',
    }
    const library = {
      dataDir: join(root, 'private'),
      data: { papers: [paper, { ...paper, id: 'temporary', saved: false }] },
      publicRecord: (p) => p,
    }
    const result = await exportMobileLibrary(library, output)
    assert.equal(result.count, 1)
    const snapshot = JSON.parse(await readFile(join(output, 'pepe-library.json'), 'utf8'))
    assert.equal(snapshot.version, 1)
    assert.equal(snapshot.papers.length, 1)
    assert.equal(snapshot.papers[0].citationCount, 0)
    assert.equal(snapshot.papers[0].summary, '- Finding')
    assert.equal(snapshot.papers[0].file, 'papers/abc-123.pdf')
    for (const key of ['path', 'secret', 'searchText', 'saved'])
      assert.equal(snapshot.papers[0][key], undefined)
    assert.equal(await readFile(join(output, snapshot.papers[0].file), 'utf8'), '%PDF-1.7 fixture')
    assert.equal(await readFile(join(output, 'personal.txt'), 'utf8'), 'keep')
    paper.title = 'Updated'
    await exportMobileLibrary(library, output)
    assert.equal(
      JSON.parse(await readFile(join(output, 'pepe-library.json'), 'utf8')).papers[0].title,
      'Updated',
    )
    await assert.rejects(exportMobileLibrary(library, join(root, 'private')), /outside Pepe/)
    paper.id = '../escape'
    await assert.rejects(exportMobileLibrary(library, output), /identifier/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
