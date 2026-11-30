// Real desktop smoke test against an already-translated PDF; never submits translation.
import { _electron as electron, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { mapFocusSentence, readingPages, readingSentences } from '../src/readingFocus.ts'

const source = process.argv[2]
if (!source)
  throw new Error('Usage: node scripts/validate-parallel-pdf.mjs SOURCE.pdf [Pepe executable]')
const digest = createHash('sha256')
  .update(await readFile(source))
  .digest('hex')
const origin = process.env.PEPE_TRANSLATION_API_URL || 'http://127.0.0.1:8090'
const response = await fetch(`${origin}/v1/translations/cached?sha256=${digest}`, {
  headers: process.env.PEPE_TRANSLATION_API_TOKEN
    ? { Authorization: `Bearer ${process.env.PEPE_TRANSLATION_API_TOKEN}` }
    : {},
  signal: AbortSignal.timeout(10_000),
})
assert.equal(
  response.status,
  200,
  'Translate this PDF with the API before running this smoke test.',
)
assert.equal((await response.json()).status, 'succeeded')
const temporary = await mkdtemp(join(tmpdir(), 'pepe-parallel-'))
const dataDir = join(temporary, 'data')
const root = join(temporary, 'papers')
await mkdir(dataDir)
await mkdir(root)
await copyFile(source, join(root, basename(source)))
await writeFile(
  join(dataDir, 'library.json'),
  JSON.stringify({
    version: 1,
    root,
    papers: [],
    chats: [],
    settings: {
      model: 'gpt-6-luna',
      effort: 'low',
      verbosity: 'medium',
      fast: false,
      summaryFormat: 'bullets',
      autoSummary: false,
    },
  }),
)
const env = {
  ...process.env,
  PEPE_DATA_DIR: dataDir,
  PEPE_LIBRARY_DIR: root,
  PEPE_CODEX_BIN: resolve('tests/fixtures/codex.cjs'),
}
delete env.ELECTRON_RUN_AS_NODE
delete env.PEPE_DEV_URL
const app = await electron.launch({
  ...(process.argv[3]
    ? { executablePath: resolve(process.argv[3]), args: [] }
    : { args: [resolve('.')] }),
  env,
})
const report = {
  generatedAt: new Date().toISOString(),
  source,
  executablePath: process.argv[3] ? resolve(process.argv[3]) : null,
  checks: [],
}
try {
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await expect(page.locator('.library-paper').first()).toBeVisible({ timeout: 30_000 })
  await page.locator('.library-paper').first().dblclick()
  const left = page.locator('.reader-panes > main.reader')
  await expect(left.locator('canvas').first()).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Open reading controls' }).click()
  await page.getByRole('button', { name: '원문 + 한국어 PDF', exact: true }).click()
  await page.keyboard.press('Escape')
  const right = page.locator('.korean-pdf-reader')
  try {
    await expect(right.locator('canvas').first()).toBeVisible({ timeout: 45_000 })
  } catch (error) {
    await page.screenshot({ path: resolve('artifacts/parallel-pdf-failure.png') })
    console.error(
      'Korean pane:',
      await page
        .locator('.korean-pdf-pane')
        .innerText()
        .catch(() => 'missing'),
    )
    console.error('Renderer errors:', errors)
    console.error(
      'Bridge state:',
      await page.evaluate(async () => {
        const library = await window.pepe.invoke('library/state')
        return window.pepe.invoke('paper/pdf-translation', { id: library.papers[0].id })
      }),
    )
    throw error
  }
  async function waitForPaint(pane, number) {
    const sheet = pane.locator(`[data-page-number="${number}"]`)
    const canvas = sheet.locator('canvas')
    await expect(canvas).toBeVisible({ timeout: 45_000 })
    await expect(sheet).toHaveAttribute('data-rendered', 'true')
    // Canvas existence alone can precede rendering after a page jump. Verify
    // opaque nonwhite pixels so an empty translated page cannot pass this check.
    await expect
      .poll(
        () =>
          canvas.evaluate((element) => {
            const context = element.getContext('2d')
            const { data } = context.getImageData(0, 0, element.width, element.height)
            let ink = 0,
              samples = 0
            const stride = Math.max(
              4,
              Math.floor(Math.sqrt((element.width * element.height) / 20000)),
            )
            for (let y = 0; y < element.height; y += stride)
              for (let x = 0; x < element.width; x += stride) {
                const i = (y * element.width + x) * 4
                samples++
                if (data[i + 3] > 32 && data[i] + data[i + 1] + data[i + 2] < 690) ink++
              }
            return ink / samples
          }),
        { timeout: 45_000 },
      )
      .toBeGreaterThan(0.002)
  }
  const [sourceIndex, translatedIndex] = await page.evaluate(async () => {
    const library = await window.pepe.invoke('library/state')
    const id = library.papers[0].id
    return Promise.all([
      window.pepe.invoke('paper/index', { id }),
      window.pepe.invoke('paper/pdf-translation-index', { id }),
    ])
  })
  const bodyPages = readingPages(sourceIndex.pages)
  const sentences = readingSentences(sourceIndex.pages)
  const leftBoxes = left.locator('.sentence-focus-box')
  const rightBoxes = right.locator('.sentence-focus-box')
  const leftBox = leftBoxes.first()
  const rightBox = rightBoxes.first()
  await expect(leftBox).toBeAttached()
  await expect(rightBox).toBeAttached()
  const firstLine = await leftBox.getAttribute('data-focus-line')
  const firstSentence = sentences.find((sentence) => sentence.id === firstLine)
  assert.ok(firstSentence?.rects.length > 1, 'First Gen3C sentence must span multiple rows')
  async function checkSentence(sentence) {
    const counterpart = mapFocusSentence(sentence, sourceIndex.pages, translatedIndex.pages)
    assert.ok(counterpart, `Expected a translated sentence for ${sentence.id}`)
    await expect(leftBoxes).toHaveCount(sentence.rects.length)
    await expect(rightBoxes).toHaveCount(counterpart.rects.length)
    assert.deepEqual(
      new Set(
        await leftBoxes.evaluateAll((boxes) =>
          boxes.map((box) => box.getAttribute('data-focus-line')),
        ),
      ),
      new Set([sentence.id]),
    )
    assert.deepEqual(
      new Set(
        await rightBoxes.evaluateAll((boxes) =>
          boxes.map((box) => box.getAttribute('data-source-focus-line')),
        ),
      ),
      new Set([sentence.id]),
    )
    await expect(leftBox).toHaveAttribute('data-focus-text', sentence.text)
    await expect(rightBox).toHaveAttribute('data-focus-text', counterpart.text)
    return counterpart
  }
  await checkSentence(firstSentence)
  report.checks.push('Cached PDFs show one complete sentence per pane across multiple rows')

  await right.focus()
  await page.keyboard.press('ArrowDown')
  const nextSentence = sentences[sentences.indexOf(firstSentence) + 1]
  await expect(leftBox).toHaveAttribute('data-focus-line', nextSentence.id)
  await checkSentence(nextSentence)
  await page.keyboard.press('ArrowUp')
  await expect(leftBox).toHaveAttribute('data-focus-line', firstLine)
  await checkSentence(firstSentence)
  report.checks.push('Arrow keys from Korean pane move exactly one whole source sentence')

  async function checkScroll() {
    await expect
      .poll(
        async () =>
          Number(await left.getAttribute('data-scroll-page')) -
          Number(await right.getAttribute('data-scroll-page')),
      )
      .toBe(0)
    await expect
      .poll(async () =>
        Math.abs(
          Number(await left.getAttribute('data-scroll-fraction')) -
            Number(await right.getAttribute('data-scroll-fraction')),
        ),
      )
      .toBeLessThan(0.012)
  }
  await left.evaluate((element) => {
    element.scrollTop = 2200
  })
  await checkScroll()
  await right.evaluate((element) => {
    element.scrollTop = 4100
  })
  await checkScroll()
  report.checks.push('Page/fraction scrolling follows both directions without a feedback loop')

  // Page jump, then real figure clicks and an inline formula in a wrapped sentence.
  await page.getByRole('button', { name: 'Open reading controls' }).click()
  await page.getByRole('spinbutton', { name: 'Page number' }).fill('4')
  await page.getByRole('button', { name: 'Go', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(left.locator('.sentence-focus-box[data-focus-page="4"]').first()).toBeAttached()
  await expect(right.locator('.sentence-focus-box[data-focus-page="4"]').first()).toBeAttached()
  await checkScroll()
  await Promise.all([waitForPaint(left, 4), waitForPaint(right, 4)])
  report.checks.push(
    'Page jump synchronizes both PDFs and body focus, with painted content on both pages',
  )

  async function clickAt(pane, number, x, y) {
    const sheet = pane.locator(`[data-page-number="${number}"]`)
    await sheet.evaluate((element, y) => {
      const reader = element.closest('.reader')
      const box = element.getBoundingClientRect(),
        view = reader.getBoundingClientRect()
      reader.scrollTop += box.top + box.height * y - view.top - view.height * 0.45
    }, y)
    await checkScroll()
    await waitForPaint(pane, number)
    const box = await sheet.boundingBox()
    await page.mouse.click(box.x + box.width * x, box.y + box.height * y)
  }
  const figure = sourceIndex.pages[3].visuals.find(
    (visual) => visual.kind === 'figure' && visual.x > 0.45,
  )
  assert.ok(figure, 'Expected a right-column figure on Gen3C page 4')
  const figurePoint = { x: figure.x + figure.width / 2, y: figure.y + figure.height / 3 }
  assert.ok(
    !bodyPages[3].lines.some(
      (line) =>
        figurePoint.x >= line.x &&
        figurePoint.x <= line.x + line.width &&
        figurePoint.y >= line.y &&
        figurePoint.y <= line.y + line.height,
    ),
    'Chosen figure point must be outside body focus rows',
  )
  const beforeFigureClick = await leftBox.getAttribute('data-focus-line')
  await clickAt(left, 4, figurePoint.x, figurePoint.y)
  await expect(leftBox).toHaveAttribute('data-focus-line', beforeFigureClick)
  await clickAt(right, 4, figurePoint.x, figurePoint.y)
  await expect(leftBox).toHaveAttribute('data-focus-line', beforeFigureClick)
  report.checks.push('Clicking the real page-4 figure from either PDF skips non-body content')

  const inline = bodyPages[3].lines
    .map((line) => ({
      line,
      fragments: line.lineIds.map((id) => sourceIndex.pages[3].lines.find((raw) => raw.id === id)),
    }))
    .find(
      ({ line, fragments }) =>
        fragments.length >= 3 &&
        (line.text.match(/\b[A-Za-z]{3,}\b/g) || []).length >= 5 &&
        fragments.some((fragment) => /^[A-Za-z](?:[′’*])?$/.test(fragment.text.trim())),
    )
  assert.ok(inline, 'Expected an inline-formula row assembled from at least three fragments')
  const inlineSentence = sentences.find((sentence) => sentence.lineIds.includes(inline.line.id))
  assert.ok(inlineSentence?.rects.length > 1, 'Inline formula must belong to a multi-row sentence')
  const variable = inline.fragments.find((fragment) =>
    /^[A-Za-z](?:[′’*])?$/.test(fragment.text.trim()),
  )
  await clickAt(left, 4, variable.x + variable.width / 2, variable.y + variable.height / 2)
  await expect(leftBox).toHaveAttribute('data-focus-line', inlineSentence.id)
  await checkSentence(inlineSentence)
  const rects = await leftBoxes.evaluateAll((elements) =>
    elements.map((element) => ({
      page: Number(element.getAttribute('data-focus-page')),
      x: Number(element.getAttribute('x')) / 1000,
      y: Number(element.getAttribute('y')) / 1000,
      width: Number(element.getAttribute('width')) / 1000,
      height: Number(element.getAttribute('height')) / 1000,
    })),
  )
  for (const fragment of inline.fragments) {
    assert.ok(
      rects.some(
        (rect) =>
          rect.page === 4 &&
          rect.x <= fragment.x + 0.002 &&
          rect.x + rect.width >= fragment.x + fragment.width - 0.002 &&
          rect.y <= fragment.y + 0.002 &&
          rect.y + rect.height >= fragment.y + fragment.height - 0.002,
      ),
      'Sentence rectangles must include every inline text/math fragment',
    )
  }
  report.inlineFormula = {
    sentenceId: inlineSentence.id,
    text: inlineSentence.text,
    pages: [...new Set(inlineSentence.rects.map((rect) => rect.page))],
    rects: inlineSentence.rects.length,
    fragments: inline.line.lineIds,
  }
  report.checks.push(
    'Clicking an inline formula selects the entire sentence, including its continuation on the next page',
  )
  await Promise.all([waitForPaint(left, 4), waitForPaint(right, 4)])
  await page.screenshot({ path: resolve('artifacts/parallel-pdf-gen3c.png') })

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(960, 800))
  await checkScroll()
  await right.focus()
  await page.keyboard.press('ArrowDown')
  const following = sentences[sentences.indexOf(inlineSentence) + 1]
  await expect(leftBox).toHaveAttribute('data-focus-line', following.id)
  await checkSentence(following)
  report.checks.push('Resize keeps both pane positions and sentence navigation usable')
  assert.deepEqual(errors, [])
  report.errors = errors
  await writeFile(
    resolve('artifacts/parallel-pdf-validation.json'),
    JSON.stringify(report, null, 2),
  )
  console.log(JSON.stringify(report, null, 2))
} finally {
  await app.close()
  await rm(temporary, { recursive: true, force: true })
}
