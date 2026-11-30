import { expect, test } from '@playwright/test'

test('sentence boxes preserve the background, navigate sentences, and switch to dim focus', async ({
  page,
}) => {
  await page.goto('/?sample=1')
  await expect(page.locator('.pdf-page canvas').first()).toBeVisible()
  const background = await page
    .locator('.reader')
    .evaluate((el) => getComputedStyle(el).backgroundColor)
  await page.getByRole('button', { name: 'Open reading controls' }).click()
  await page.getByLabel('Focus style').selectOption('box')
  const boxes = page.locator('.sentence-focus-box')
  await expect(boxes.first()).toBeVisible()
  expect(await page.locator('.reader').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
    background,
  )
  await expect(page.locator('.focus-shade')).toHaveCount(0)
  const first = await boxes.first().getAttribute('data-focus-line')
  await page.locator('.reader').focus()
  await page.keyboard.press('ArrowDown')
  await expect(boxes.first()).not.toHaveAttribute('data-focus-line', first!)
  await page.keyboard.press('ArrowUp')
  await expect(boxes.first()).toHaveAttribute('data-focus-line', first!)
  await page.getByLabel('Focus style').selectOption('dim')
  await expect(page.locator('.sentence-focus-window').first()).toBeVisible()
  await page.getByRole('button', { name: '영어 + 한국어' }).click()
  await expect(page.getByRole('complementary', { name: '한국어 논문' })).toBeVisible()
  await expect(page.getByLabel('Focus unit')).toBeDisabled()
  await page.screenshot({ path: 'artifacts/sentence-focus-bilingual.png' })
})

test('section translation is explicit, shows progress, and renders readable Markdown', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const lines = [
      {
        id: 'p1-l1',
        text: 'First sentence.',
        x: 0.15,
        y: 0.2,
        width: 0.6,
        height: 0.02,
        citations: [],
      },
      {
        id: 'p1-l2',
        text: 'Second sentence.',
        x: 0.15,
        y: 0.23,
        width: 0.6,
        height: 0.02,
        citations: [],
      },
    ]
    const record = {
      id: 'sample',
      title: 'Test',
      saved: true,
      folder: '',
      citedBy: [],
      author: '',
      addedAt: 1,
      url: '/attention-is-all-you-need.pdf',
      filename: 'sample.pdf',
      summary: {},
      status: 'ready',
    }
    const sections = [
      {
        id: 'section-1',
        title: '1 Introduction',
        text: 'Source text',
        page: 1,
        endPage: 1,
        y: 0.2,
        lineIds: ['p1-l1', 'p1-l2'],
        sentences: [
          { id: 'p1-l1-s0', text: 'First sentence.' },
          { id: 'p1-l2-s0', text: 'Second sentence.' },
        ],
      },
      {
        id: 'section-2',
        title: '2 Method',
        text: 'More source text',
        page: 1,
        endPage: 1,
        y: 0.23,
        lineIds: ['p2-l1'],
        sentences: [{ id: 'p2-l1-s0', text: 'Third sentence.' }],
      },
    ]
    ;(window as any).translationCalls = 0
    ;(window as any).pepe = {
      onEvent: () => () => {},
      onCommand: () => () => {},
      invoke: async (method: string) => {
        if (method === 'paper/sample' || method === 'paper/get') return record
        if (method === 'library/state')
          return { root: '', folders: [], papers: [record], settings: { autoSummary: false } }
        if (method === 'paper/index')
          return {
            pages: [{ number: 1, width: 612, height: 792, lines, links: [], visuals: [] }],
            references: [],
          }
        if (method === 'paper/translation' || method === 'paper/translate') {
          if (method === 'paper/translate') {
            ;(window as any).translationCalls++
            await new Promise((resolve) => setTimeout(resolve, 1200))
          }
          return {
            completed: (window as any).translationCalls ? 1 : 0,
            total: 2,
            status: method === 'paper/translation' ? 'idle' : 'ready',
            sections,
            aligned: (window as any).translationCalls
              ? {
                  'p1-l1-s0': '첫 번째 문장입니다.' + ' 긴 문장'.repeat(400),
                  'p1-l2-s0': '두 번째 문장입니다.',
                  'p2-l1-s0': '세 번째 문장입니다.',
                }
              : {},
            translations: (window as any).translationCalls
              ? {
                  'section-1':
                    '## 소개\n첫 번째 섹션입니다.' + '\n\n긴 번역 문단입니다.'.repeat(80),
                  'section-2': '두 번째 섹션입니다.',
                }
              : {},
          }
        }
        if (method === 'chat/list') return []
        return {}
      },
    }
  })
  await page.goto('/')
  await page.getByText('Test', { exact: true }).first().dblclick()
  await expect(page.locator('.pdf-page canvas').first()).toBeVisible()
  await expect(page.getByLabel('Focus style')).toHaveCount(0)
  await page.getByRole('button', { name: 'Open reading controls' }).click()
  await page.getByRole('button', { name: '영어 + 한국어' }).click()
  await expect(page.getByRole('button', { name: '전체 번역', exact: true })).toBeEnabled()
  expect(await page.evaluate(() => (window as any).translationCalls)).toBe(0)
  await page.getByRole('button', { name: '전체 번역', exact: true }).click()
  await expect(page.getByRole('progressbar')).toHaveAttribute('value', '50')
  await expect(page.getByText('번역 완료 · 100%', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => (window as any).translationCalls)).toBe(1)
  await expect(page.locator('.translated-section')).toHaveCount(2)
  const firstSentence = page.locator('[data-sentence-id="p1-l1-s0"]')
  const secondSentence = page.locator('[data-sentence-id="p1-l2-s0"]')
  const firstSection = page.locator('[data-section-id="section-1"]')
  await expect(firstSection.locator('.translated-sentence')).toHaveCount(2)
  await expect(page.locator('.translated-sentence')).toHaveCount(3)
  await page.getByLabel('Focus style').selectOption('box')
  await expect(firstSentence).toHaveAttribute('data-active', 'true')
  await expect(firstSentence).toHaveCSS('border-top-color', 'rgb(223, 52, 52)')
  await expect(firstSection).not.toHaveAttribute('data-active')
  await expect(firstSection).toHaveCSS('outline-style', 'none')
  await page.locator('.reader').focus()
  await page.keyboard.press('ArrowDown')
  await expect(secondSentence).toHaveAttribute('data-active', 'true')
  await expect(firstSentence).not.toHaveAttribute('data-active')
  await expect(page.locator('.translated-sentence[data-active="true"]')).toHaveCount(1)
  await expect
    .poll(() => page.locator('.korean-reader').evaluate((el) => el.scrollTop))
    .toBeGreaterThan(100)
  await page.locator('.korean-reader').focus()
  await page.keyboard.press('ArrowUp')
  await expect(firstSentence).toHaveAttribute('data-active', 'true')
  await expect(page.locator('.sentence-focus-box').first()).toHaveAttribute(
    'data-focus-line',
    'p1-l1-s0',
  )
  await secondSentence.click()
  await expect(page.locator('.sentence-focus-box').first()).toHaveAttribute(
    'data-focus-line',
    'p1-l2-s0',
  )
  await page.getByLabel('Focus style').selectOption('dim')
  await expect(firstSentence).toHaveCSS('opacity', '0.35')
  await expect(secondSentence).toHaveCSS('opacity', '1')
  await page.getByRole('button', { name: 'Turn off focus mode' }).click()
  await expect(page.locator('.translated-sentence[data-active="true"]')).toHaveCount(0)
  await expect(firstSentence).toHaveCSS('opacity', '1')
  await secondSentence.press('Enter')
  await expect(secondSentence).toHaveAttribute('data-active', 'true')
})
