import { expect, test, type Page } from '@playwright/test'

async function setup(
  page: Page,
  initial: 'ready' | 'idle' | 'error' = 'ready',
  indexDelay = 0,
  translatedRows = 6,
  crossPageSentence = false,
) {
  await page.addInitScript(
    ({ initial, indexDelay, translatedRows, crossPageSentence }) => {
      const makeLines = (number: number, korean = false) => [
        {
          id: `p${number}-caption`,
          text: korean
            ? '그림 1. 시각적 결과를 보여 주는 그림 설명입니다.'
            : 'Figure 1. This caption describes a visual result outside body text.',
          x: 0.12,
          y: 0.25,
          width: 0.76,
          height: 0.0126,
          citations: [],
        },
        ...Array.from({ length: korean ? translatedRows : 6 }, (_, row) => {
          const line = {
            id: `p${number}-body${row}`,
            x: 0.12,
            y: 0.4 + row * 0.016,
            width: 0.76,
            height: 0.0126,
            citations: [],
            text: korean
              ? row % 2
                ? `새로운 시점의 영상을 생성하고 원래 장면의 구조와 결과를 비교합니다 ${row}.`
                : `이 방법은 장면의 구조를 보존하면서 여러 시점의 영상에 적용하며`
              : row % 2
                ? `while generating images at a new camera view and comparing the resulting geometry ${row}.`
                : `The proposed model preserves scene geometry for the new camera view`,
          }
          if (crossPageSentence && number === 1 && row === 5)
            line.text = line.text.replace(/\.$/, '')
          if (row) return [line]
          // A superscript emitted separately must remain in the same sentence bbox.
          return [
            { ...line, width: 0.32 },
            { ...line, id: `p${number}-inline`, text: 'x', x: 0.45, width: 0.015 },
            {
              ...line,
              id: `p${number}-superscript`,
              text: '2',
              x: 0.465,
              y: 0.395,
              width: 0.012,
              height: 0.0063,
            },
            {
              ...line,
              id: `p${number}-after-inline`,
              text: korean
                ? '좌표를 이용하여 장면의 구조를 보존하고'
                : 'using the coordinates of the original scene',
              x: 0.49,
              width: 0.39,
            },
          ]
        }).flat(),
        {
          id: `p${number}-formula`,
          text: 'L = x + y = 0',
          x: 0.3,
          y: 0.7,
          width: 0.3,
          height: 0.0126,
          citations: [],
        },
      ]
      const index = (korean = false) => ({
        title: 'Parallel paper',
        author: '',
        references: [],
        elapsedMs: 1,
        pages: Array.from({ length: 15 }, (_, i) => ({
          number: i + 1,
          width: 612,
          height: 792,
          lines: makeLines(i + 1, korean),
          visuals: [
            {
              id: `visual-${i}`,
              kind: 'figure',
              label: 'Figure 1',
              page: i + 1,
              x: 0.1,
              y: 0.1,
              width: 0.8,
              height: 0.18,
              line: `p${i + 1}-caption`,
              text: 'figure',
            },
          ],
          links: [],
        })),
      })
      const record = (id: string) => ({
        id,
        title: id === 'one' ? 'Parallel paper' : 'Second paper',
        saved: true,
        folder: '',
        citedBy: [],
        author: '',
        addedAt: 1,
        url: '/attention-is-all-you-need.pdf',
        filename: `${id}.pdf`,
        summary: {},
        status: 'ready',
        documentVersion: id,
      })
      ;(window as any).pdfTranslationStarts = 0
      ;(window as any).pdfTranslationStatus = initial
      ;(window as any).pepe = {
        onEvent: () => () => {},
        onCommand: () => () => {},
        invoke: async (method: string, data: any) => {
          if (method === 'library/state')
            return {
              root: '',
              folders: [],
              papers: [record('one'), record('two')],
              settings: { autoSummary: false },
            }
          if (method === 'paper/get') return record(data.id)
          if (method === 'paper/index') return index()
          if (method === 'paper/pdf-translation') {
            if (data.id === 'two') return { status: 'idle', progress: 0 }
            const status = (window as any).pdfTranslationStatus
            return {
              status,
              progress: status === 'ready' ? 1 : 0.35,
              url: status === 'ready' ? '/attention-is-all-you-need.pdf' : undefined,
              error: status === 'error' ? 'Translation API unavailable' : undefined,
            }
          }
          if (method === 'paper/translate-pdf') {
            ;(window as any).pdfTranslationStarts++
            ;(window as any).pdfTranslationStatus = 'working'
            setTimeout(() => {
              ;(window as any).pdfTranslationStatus = 'ready'
            }, 700)
            return { status: 'working', progress: 0.35 }
          }
          if (method === 'paper/pdf-translation-index') {
            ;(window as any).pdfIndexRequested = true
            if (indexDelay) await new Promise((resolve) => setTimeout(resolve, indexDelay))
            return index(true)
          }
          if (method === 'chat/list') return []
          return {}
        },
      }
    },
    { initial, indexDelay, translatedRows, crossPageSentence },
  )
  await page.goto('/')
  await page.getByText('Parallel paper', { exact: true }).first().dblclick()
  await expect(page.locator('main.reader canvas').first()).toBeVisible()
  await page.getByRole('button', { name: 'Open reading controls' }).click()
  await page.getByRole('button', { name: '원문 + 한국어 PDF', exact: true }).click()
}

const source = (page: Page) => page.locator('main.reader')
const korean = (page: Page) => page.locator('.korean-pdf-reader')
async function aligned(page: Page) {
  await expect
    .poll(async () => {
      const a = await source(page).getAttribute('data-scroll-page')
      const b = await korean(page).getAttribute('data-scroll-page')
      return a === b
    })
    .toBe(true)
  await expect
    .poll(async () =>
      Math.abs(
        Number(await source(page).getAttribute('data-scroll-fraction')) -
          Number(await korean(page).getAttribute('data-scroll-fraction')),
      ),
    )
    .toBeLessThan(0.02)
}

test('parallel PDFs synchronize both panes and advance whole multiline body sentences including inline math', async ({
  page,
}) => {
  await setup(page)
  await expect(korean(page).locator('canvas').first()).toBeVisible()
  expect(await page.evaluate(() => (window as any).pdfTranslationStarts)).toBe(0)
  const originalBoxes = source(page).locator('.sentence-focus-box')
  const translatedBoxes = korean(page).locator('.sentence-focus-box')
  const originalBox = originalBoxes.first()
  const translatedBox = translatedBoxes.first()
  await expect(originalBoxes).toHaveCount(2)
  await expect(translatedBoxes).toHaveCount(2)
  await expect(originalBox).toHaveAttribute('data-focus-sentence', 'p1-body0-s0')
  await expect(translatedBox).toHaveAttribute('data-source-focus-line', 'p1-body0-s0')
  await expect(originalBox).toHaveAttribute('data-focus-text', /x 2.*while generating/)
  expect(Number(await originalBox.getAttribute('height'))).toBeGreaterThanOrEqual(21.5)
  expect(Number(await translatedBox.getAttribute('height'))).toBeGreaterThanOrEqual(21.5)
  expect(
    await originalBoxes.evaluateAll((boxes) =>
      boxes.every((box) => Number(box.getAttribute('height')) < 25),
    ),
  ).toBe(true)
  await source(page).focus()
  await page.keyboard.press('ArrowDown')
  await expect(originalBox).toHaveAttribute('data-focus-sentence', 'p1-body2-s0')

  await page.getByRole('button', { name: 'Open reading controls' }).click()
  await expect(page.getByLabel('Focus unit')).toBeDisabled()
  await expect(page.getByLabel('Focus unit')).toHaveValue('sentence')
  await page.getByLabel('Focus style').selectOption('dim')
  await expect(page.getByLabel('Focus unit')).toHaveValue('sentence')
  await expect(source(page).locator('.sentence-focus-window')).toHaveCount(2)
  await expect(korean(page).locator('.sentence-focus-window')).toHaveCount(2)
  await page.getByLabel('Focus style').selectOption('box')
  await expect(page.getByLabel('Focus unit')).toHaveValue('sentence')
  await expect(originalBoxes).toHaveCount(2)
  await page.getByRole('button', { name: 'Open reading controls' }).click()
  await expect(translatedBox).toHaveAttribute('data-source-focus-line', 'p1-body2-s0')
  await expect(originalBoxes).toHaveCount(2)
  await korean(page).focus()
  await page.keyboard.press('ArrowDown')
  await expect(originalBox).toHaveAttribute('data-focus-sentence', 'p1-body4-s0')
  await expect(translatedBox).toHaveAttribute('data-source-focus-line', 'p1-body4-s0')
  await page.keyboard.press('ArrowUp')
  await expect(originalBox).toHaveAttribute('data-focus-sentence', 'p1-body2-s0')

  await source(page).evaluate((el) => {
    el.scrollTop = 1800
  })
  await aligned(page)
  await korean(page).evaluate((el) => {
    el.scrollTop = 3600
  })
  await aligned(page)
  await expect.poll(() => source(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(3000)
  await page.setViewportSize({ width: 1100, height: 800 })
  await aligned(page)
  if (!(await page.getByLabel('Page number').isVisible()))
    await page.getByRole('button', { name: 'Open reading controls' }).click()
  await page.getByLabel('Page number').fill('3')
  await page.getByRole('button', { name: 'Go', exact: true }).click()
  await aligned(page)
  await expect(originalBox).toHaveAttribute('data-focus-page', '3')
  await expect(translatedBox).toHaveAttribute('data-focus-page', '3')

  // The continuation row selects its complete sentence; figures and display math are skipped.
  const sheet = korean(page).locator('[data-page-number="3"]')
  const box = (await sheet.boundingBox())!
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.453)
  await expect(originalBox).toHaveAttribute('data-focus-sentence', 'p3-body2-s0')
  await expect(translatedBoxes).toHaveCount(2)
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.255)
  await expect(originalBox).toHaveAttribute('data-focus-sentence', 'p3-body2-s0')
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.705)
  await expect(originalBox).toHaveAttribute('data-focus-sentence', 'p3-body2-s0')
  const oldWidth = await korean(page)
    .locator('.pdf-page')
    .first()
    .evaluate((el) => el.getBoundingClientRect().width)
  await korean(page).evaluate((el) => {
    const rect = el.getBoundingClientRect()
    el.dispatchEvent(
      new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        deltaY: -80,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      }),
    )
  })
  await expect
    .poll(() =>
      korean(page)
        .locator('.pdf-page')
        .first()
        .evaluate((el) => el.getBoundingClientRect().width),
    )
    .toBeGreaterThan(oldWidth)
  await aligned(page)
  await page.screenshot({ path: 'artifacts/parallel-pdf.png' })
})

test('translation starts explicitly, reports progress, and ready output loads without reopening', async ({
  page,
}) => {
  await setup(page, 'idle')
  await expect(page.getByRole('button', { name: '한국어 PDF 만들기', exact: true })).toBeVisible()
  expect(await page.evaluate(() => (window as any).pdfTranslationStarts)).toBe(0)
  await page.getByRole('button', { name: '한국어 PDF 만들기', exact: true }).click()
  await expect(page.getByRole('progressbar', { name: '한국어 PDF 번역 진행률' })).toHaveAttribute(
    'value',
    '35',
  )
  await expect(korean(page).locator('canvas').first()).toBeVisible()
  expect(await page.evaluate(() => (window as any).pdfTranslationStarts)).toBe(1)
})

test('service errors offer retry without removing the original PDF', async ({ page }) => {
  await setup(page, 'error')
  await expect(page.getByRole('alert')).toHaveText('Translation API unavailable')
  await expect(source(page).locator('canvas').first()).toBeVisible()
  await page.getByRole('button', { name: '한국어 PDF 다시 시도', exact: true }).click()
  await expect(korean(page).locator('canvas').first()).toBeVisible()
})

test('switching papers cancels a pending translated PDF load without leaking it into the next paper', async ({
  page,
}) => {
  await setup(page, 'ready', 1200)
  await expect.poll(() => page.evaluate(() => (window as any).pdfIndexRequested)).toBe(true)
  await page.getByRole('tab', { name: 'Home', exact: true }).click()
  await page.getByText('Second paper', { exact: true }).first().dblclick()
  await expect(source(page).locator('canvas').first()).toBeVisible()
  await expect(page.getByRole('button', { name: '한국어 PDF 만들기', exact: true })).toBeVisible()
  await page.waitForTimeout(1400)
  await expect(korean(page).locator('canvas')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '한국어 PDF 만들기', exact: true })).toBeVisible()
  expect(await page.evaluate(() => (window as any).pdfTranslationStarts)).toBe(0)
})

test('clicking a Korean sentence keeps all its exact rows highlighted when sentence counts differ', async ({
  page,
}) => {
  await setup(page, 'ready', 0, 12)
  await expect(korean(page).locator('canvas').first()).toBeVisible()
  const originalBox = source(page).locator('.sentence-focus-box').first()
  const translatedBoxes = korean(page).locator('.sentence-focus-box')
  const translatedBox = translatedBoxes.first()
  const sheet = korean(page).locator('[data-page-number="1"]')
  const box = (await sheet.boundingBox())!
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.42)
  await expect(originalBox).toHaveAttribute('data-focus-sentence', 'p1-body0-s0')
  await expect(translatedBox).toHaveAttribute('data-focus-sentence', 'p1-body0-s0')
  await expect(translatedBoxes).toHaveCount(2)
  await korean(page).focus()
  await page.keyboard.press('ArrowDown')
  await expect(originalBox).toHaveAttribute('data-focus-sentence', 'p1-body2-s0')
  await expect(translatedBox).not.toHaveAttribute('data-focus-sentence', 'p1-body0-s0')
})

test('a sentence spanning pages keeps every row and selecting its continuation stays on that page', async ({
  page,
}) => {
  await setup(page, 'ready', 0, 6, true)
  await expect(korean(page).locator('canvas').first()).toBeVisible()
  await page.getByRole('button', { name: 'Open reading controls' }).click()
  await page.getByLabel('Page number').fill('2')
  await page.getByRole('button', { name: 'Go', exact: true }).click()
  const sourceContinuation = source(page).locator('.sentence-focus-box[data-focus-page="2"]')
  const targetContinuation = korean(page).locator('.sentence-focus-box[data-focus-page="2"]')
  await expect(sourceContinuation).toHaveCount(2)
  await expect(targetContinuation).toHaveCount(2)
  await expect(sourceContinuation.first()).toHaveAttribute('data-focus-sentence', 'p1-body4-s0')
  await aligned(page)
  await expect(source(page)).toHaveAttribute('data-scroll-page', '2')

  const sheet = korean(page).locator('[data-page-number="2"]')
  const box = (await sheet.boundingBox())!
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.42)
  await expect(targetContinuation.first()).toHaveAttribute('data-focus-sentence', 'p1-body4-s0')
  await expect(sourceContinuation.first()).toHaveAttribute('data-focus-sentence', 'p1-body4-s0')
  await aligned(page)
  await expect(source(page)).toHaveAttribute('data-scroll-page', '2')
  await korean(page).focus()
  await page.keyboard.press('ArrowDown')
  await expect(source(page).locator('.sentence-focus-box').first()).toHaveAttribute(
    'data-focus-sentence',
    'p2-body2-s0',
  )
  await expect(korean(page).locator('.sentence-focus-box').first()).toHaveAttribute(
    'data-source-focus-line',
    'p2-body2-s0',
  )
})
