import { expect, test, type Page } from '@playwright/test'
import { resolve } from 'node:path'

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
const panel = (page: Page) => page.getByRole('complementary', { name: 'Reading panel' })

async function start(page: Page) {
  await page.goto('/?sample=1')
  await expect(page.locator('.pdf-page').first().locator('canvas')).toBeVisible()
  await expect(page.locator('.textLayer').first().locator('span').first()).toBeAttached()
}

async function clickPaperPoint(page: Page, number: number, x: number, y: number) {
  const sheet = page.locator(`[data-page-number="${number}"]`)
  await sheet.evaluate((sheet, y) => {
    const reader = sheet.closest('.reader')!
    const box = sheet.getBoundingClientRect(),
      view = reader.getBoundingClientRect()
    reader.scrollTop += box.top + box.height * y - view.top - view.height / 2
  }, y)
  const box = (await sheet.boundingBox())!
  await page.mouse.click(box.x + box.width * x, box.y + box.height * y)
}

test('focus mode moves by body-text line, skips non-prose, and supplies the focused passage to chat', async ({
  page,
}) => {
  await start(page)
  await page.getByRole('button', { name: 'Open reading controls' }).click()
  await page.getByRole('switch', { name: 'Focus mode' }).click()
  const band = page.locator('.focus-band')
  await expect(band).toHaveAttribute('data-focus-line', 'p1-l26')
  await expect(page.getByRole('main')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(band).toHaveAttribute('data-focus-line', 'p1-l27')
  await page.keyboard.press('ArrowUp')
  await expect(band).toHaveAttribute('data-focus-line', 'p1-l26')
  const sheet = page.locator('[data-page-number="1"]')
  expect((await band.boundingBox())!.width).toBeCloseTo((await sheet.boundingBox())!.width, 0)
  await clickPaperPoint(page, 1, 0.4, 0.724)
  await expect(band).toHaveAttribute('data-focus-line', 'p1-l42')
  await page.keyboard.press('ArrowDown')
  await expect(band).toHaveAttribute('data-focus-line', 'p1-l43')
  await page.keyboard.press('ArrowDown')
  await expect(band).toHaveAttribute('data-focus-page', '2')
  await page.keyboard.press('ArrowUp')
  await expect(band).toHaveAttribute('data-focus-line', 'p1-l43')

  await page.keyboard.press(`${modifier}+Shift+l`)
  await page.getByRole('spinbutton', { name: 'Page number' }).fill('4')
  await page.getByRole('button', { name: 'Go', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(band).toHaveAttribute('data-focus-line', 'p4-l6')
  await clickPaperPoint(page, 4, 0.5, 0.35) // Figure caption is not a focus target.
  await expect(band).toHaveAttribute('data-focus-line', 'p4-l6')
  await clickPaperPoint(page, 4, 0.3, 0.52)
  await expect(band).toHaveAttribute('data-focus-line', 'p4-l14')
  await clickPaperPoint(page, 4, 0.5, 0.562) // Displayed formula is not a focus target.
  await expect(band).toHaveAttribute('data-focus-line', 'p4-l14')
  await page.keyboard.press('ArrowDown')
  await expect(band).toHaveAttribute('data-focus-line', 'p4-l21')
  const focused = await band.getAttribute('data-focus-text')
  await page.keyboard.press(`${modifier}+l`)
  await expect(page.locator('.selected-passage blockquote')).toHaveText(focused!)
  const ask = page.getByRole('textbox', { name: 'Ask about this paper' })
  await ask.fill('Explain this line.')
  await ask.press('ArrowDown')
  await expect(band).toHaveAttribute('data-focus-line', 'p4-l21')
  await page.keyboard.press(`${modifier}+l`)
  await expect(page.getByRole('main')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(band).toHaveAttribute('data-focus-line', 'p4-l22')
  await page.keyboard.press(`${modifier}+l`)
  await expect(page.locator('.selected-passage blockquote')).toHaveText(
    (await band.getAttribute('data-focus-text'))!,
  )
  await expect(ask).toHaveValue('Explain this line.')
  await page.keyboard.press('Escape')
  await page.screenshot({ path: 'artifacts/focus-mode.png' })
  await page.getByRole('button', { name: 'Turn off focus mode' }).click()
  await expect(page.locator('.reading-focus-mask')).toHaveCount(0)
})

test('focus mode persists, tracks zoom in narrow windows, and can be toggled by shortcut', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 740 })
  await start(page)
  await page.keyboard.press(`${modifier}+Shift+f`)
  const band = page.locator('.focus-band')
  await expect(band).toHaveAttribute('data-focus-line', 'p1-l26')
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown')
  await expect(band).toHaveAttribute('data-focus-line', 'p1-l31')
  await page.keyboard.press(`${modifier}+=`)
  await page.keyboard.press(`${modifier}+=`)
  await expect(band).toHaveAttribute('data-focus-line', 'p1-l31')
  await expect(band).toBeInViewport()
  await page.reload()
  await expect(band).toBeVisible()
  await expect(page.getByRole('button', { name: 'Turn off focus mode' })).toBeVisible()
  await page.keyboard.press(`${modifier}+Shift+f`)
  await expect(band).toHaveCount(0)
  await page.reload()
  await expect(page.locator('.pdf-page canvas').first()).toBeVisible()
  await expect(page.locator('.reading-focus-mask')).toHaveCount(0)
})

test('reading mode keeps paper tabs and reading controls stable on hover', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await start(page)
  const controls = page.getByRole('button', { name: 'Open reading controls' })
  const tabs = page.getByRole('tablist', { name: 'Open papers' })
  await expect(controls).toBeVisible()
  await expect(tabs.getByRole('tab', { name: 'Home', exact: true })).toBeVisible()
  await expect(
    tabs.getByRole('tab', { name: 'Attention Is All You Need', exact: true }),
  ).toHaveAttribute('aria-selected', 'true')
  await expect(panel(page)).toHaveCount(0)
  await expect(page.getByRole('button', { name: '영어 + 한국어', exact: true })).toHaveCount(0)
  await page.mouse.move(1437, 450)
  await page.mouse.move(700, 45)
  await expect(controls).toBeVisible()
  await expect(panel(page)).toHaveCount(0)
  await expect(
    tabs.getByRole('tab', { name: 'Attention Is All You Need', exact: true }),
  ).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('.textLayer').first()).toContainText('Attention Is All You Need')
  await page.screenshot({ path: 'artifacts/reading.png', animations: 'disabled' })
  await controls.click()
  await expect(panel(page)).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Paper', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(page.getByRole('button', { name: '영어 + 한국어', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '원문 + 한국어 PDF', exact: true })).toBeVisible()
  expect(errors).toEqual([])
})

test('reading controls navigate, resize, and return to a clean paper', async ({ page }) => {
  await start(page)
  await page.getByRole('button', { name: 'Open reading controls' }).click()
  await expect(panel(page)).toBeVisible()
  await page.getByRole('tab', { name: 'Paper', exact: true }).focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('tab', { name: /Assistant/ })).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByRole('tab', { name: 'Paper', exact: true })).toBeFocused()
  await page.screenshot({ path: 'artifacts/reading-controls.png', animations: 'disabled' })
  await page.getByRole('spinbutton', { name: 'Page number' }).fill('4')
  await page.getByRole('button', { name: 'Go', exact: true }).click()
  await expect(page.locator('[data-page-number="4"] canvas')).toBeVisible()
  await expect(page.getByRole('spinbutton', { name: 'Page number' })).toHaveValue('4')
  const before = await page.locator('[data-page-number="4"]').boundingBox()
  await page.getByRole('button', { name: 'Compact', exact: true }).click()
  await expect(page.locator('[data-page-number="4"]')).toHaveCSS('width', '720px')
  await expect(page.getByRole('spinbutton', { name: 'Page number' })).toHaveValue('4')
  const after = await page.locator('[data-page-number="4"]').boundingBox()
  expect(Math.abs(after!.y - before!.y)).toBeLessThan(6)
  await page.keyboard.press('Escape')
  await expect(panel(page)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Open reading controls' })).toBeVisible()
  await expect(
    page
      .getByRole('tablist', { name: 'Open papers' })
      .getByRole('tab', { name: 'Attention Is All You Need', exact: true }),
  ).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('main')).toBeFocused()
})

test('selected PDF text goes into the assistant and draft survives closing', async ({ page }) => {
  await start(page)
  const selected = await page
    .locator('.textLayer')
    .first()
    .evaluate((layer) => {
      const element = Array.from(layer.querySelectorAll('span')).find((span) =>
        span.textContent!.includes('Attention Is All You Need'),
      )!
      const range = document.createRange()
      range.selectNodeContents(element)
      const selection = window.getSelection()!
      selection.removeAllRanges()
      selection.addRange(range)
      return selection.toString()
    })
  await page.keyboard.press(`${modifier}+l`)
  await expect(page.getByRole('tabpanel', { name: /Assistant/ })).toBeVisible()
  await expect(page.locator('.selected-passage blockquote')).toHaveText(selected)
  await page
    .getByRole('textbox', { name: 'Ask about this paper' })
    .fill('How does self-attention work?')
  await expect(page.getByRole('button', { name: /Send message/ })).toBeDisabled()
  await page.screenshot({ path: 'artifacts/assistant-preview.png', animations: 'disabled' })
  await page.keyboard.press(`${modifier}+l`)
  await expect(panel(page)).toHaveCount(0)
  await expect(page.getByRole('main')).toBeFocused()
  await page.keyboard.press(`${modifier}+l`)
  await expect(page.getByRole('textbox', { name: 'Ask about this paper' })).toHaveValue(
    'How does self-attention work?',
  )
  await expect(page.locator('.selected-passage blockquote')).toHaveText(selected)
  await page.getByRole('button', { name: 'Remove selected passage' }).click()
  await expect(page.locator('.selected-passage')).toHaveCount(0)
})

test('opening a local PDF resets context and handles invalid files without losing the paper', async ({
  page,
}) => {
  await start(page)
  await page.keyboard.press(`${modifier}+l`)
  await page
    .getByRole('textbox', { name: 'Ask about this paper' })
    .fill('A question from the previous paper')
  await page
    .locator('input[type="file"]')
    .setInputFiles(resolve('public/attention-is-all-you-need.pdf'))
  await expect(panel(page)).toHaveCount(0)
  await expect(page.locator('.pdf-page').first().locator('canvas')).toBeVisible()
  await page.keyboard.press(`${modifier}+l`)
  await expect(page.getByRole('textbox', { name: 'Ask about this paper' })).toHaveValue('')
  await page.locator('input[type="file"]').setInputFiles({
    name: 'broken.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('not a PDF'),
  })
  await expect(page.getByRole('alert')).toContainText('couldn’t be opened')
  await expect(page.locator('.pdf-page').first().locator('canvas')).toBeVisible()
  await page.getByRole('button', { name: 'Dismiss error' }).click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') })
  await expect(page.getByRole('alert')).toContainText('Choose a PDF')
})

test('small windows keep controls usable and preferences persist', async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 640 })
  await start(page)
  await page.getByRole('button', { name: 'Open reading controls' }).click()
  await page.getByRole('button', { name: 'Night', exact: true }).click()
  await page.getByRole('button', { name: 'Close panel' }).click()
  await expect(page.locator('.app')).toHaveAttribute('data-tone', 'night')
  await page.reload()
  await expect(page.locator('.pdf-page').first().locator('canvas')).toBeVisible()
  await expect(page.locator('.app')).toHaveAttribute('data-tone', 'night')
  await page.keyboard.press(`${modifier}+l`)
  await expect(page.getByRole('textbox', { name: 'Ask about this paper' })).toBeInViewport()
  await page.screenshot({ path: 'artifacts/compact-window.png', animations: 'disabled' })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
})

test('half-screen paper zoom responds to the first shortcut and keeps both edges reachable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 740 })
  await start(page)
  const paper = page.locator('[data-page-number="1"]')
  const initial = (await paper.boundingBox())!.width
  await page.keyboard.press(`${modifier}+-`)
  await expect.poll(async () => (await paper.boundingBox())!.width).toBeCloseTo(initial * 0.9, 0)
  await page.keyboard.press(`${modifier}+=`)
  await expect.poll(async () => (await paper.boundingBox())!.width).toBeCloseTo(initial, 0)
  for (let i = 0; i < 4; i++) await page.keyboard.press(`${modifier}+=`)
  await expect.poll(async () => (await paper.boundingBox())!.width).toBeCloseTo(initial * 1.4, 0)
  const reader = page.getByRole('main')
  expect(await reader.evaluate((root) => root.scrollWidth > root.clientWidth)).toBe(true)
  await reader.evaluate((root) => {
    root.scrollLeft = 0
  })
  expect((await paper.boundingBox())!.x).toBeGreaterThanOrEqual(0)
  await reader.evaluate((root) => {
    root.scrollLeft = root.scrollWidth
  })
  const right = (await paper.boundingBox())!
  expect(right.x + right.width).toBeLessThanOrEqual(720)
  await page.reload()
  await expect(paper.locator('canvas')).toBeVisible()
  await expect.poll(async () => (await paper.boundingBox())!.width).toBeCloseTo(initial * 1.4, 0)
  await page.keyboard.press(`${modifier}+0`)
  await expect.poll(async () => (await paper.boundingBox())!.width).toBeCloseTo(initial, 0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
})
