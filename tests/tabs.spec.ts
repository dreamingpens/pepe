import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
test('paper tabs survive home, retain drafts and pages, and close with the shortcut', async ({
  page,
}) => {
  await page.goto('/?sample=1')
  const tabs = page.getByRole('tablist', { name: 'Open papers' })
  await expect(tabs.getByRole('tab')).toHaveCount(2)
  await expect(page.locator('.pdf-page canvas').first()).toBeVisible()
  await page.keyboard.press(`${modifier}+Shift+l`)
  await page.getByRole('spinbutton', { name: 'Page number' }).fill('4')
  await page.getByRole('button', { name: 'Go', exact: true }).click()
  await page.keyboard.press('Escape')
  await page.keyboard.press(`${modifier}+l`)
  await page.getByRole('textbox', { name: 'Ask about this paper' }).fill('Keep this question')
  await tabs.getByRole('tab', { name: 'Home', exact: true }).click()
  await expect(tabs.getByRole('tab')).toHaveCount(2)
  await page.locator('input[type=file]').setInputFiles({
    name: 'Another paper.pdf',
    mimeType: 'application/pdf',
    buffer: await readFile('public/attention-is-all-you-need.pdf'),
  })
  await expect(tabs.getByRole('tab')).toHaveCount(3)
  await expect(tabs.getByRole('tab', { name: 'Another paper', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await page.keyboard.press(`${modifier}+Alt+ArrowLeft`)
  await expect(
    tabs.getByRole('tab', { name: 'Attention Is All You Need', exact: true }),
  ).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('textbox', { name: 'Ask about this paper' })).toHaveValue(
    'Keep this question',
  )
  await page.keyboard.press(`${modifier}+Shift+l`)
  await expect(page.getByRole('spinbutton', { name: 'Page number' })).toHaveValue('4')
  await page.keyboard.press(`${modifier}+w`)
  await expect(tabs.getByRole('tab')).toHaveCount(2)
  await expect(tabs.getByRole('tab', { name: 'Another paper', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await page.keyboard.press(`${modifier}+w`)
  await expect(tabs.getByRole('tab')).toHaveCount(1)
  await expect(tabs.getByRole('tab', { name: 'Home', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
})

test('paper tabs reorder by dragging and close individually by click', async ({ page }) => {
  await page.goto('/?sample=1')
  const bar = page.getByRole('tablist', { name: 'Open papers' })
  const original = bar.getByRole('tab', { name: 'Attention Is All You Need' })
  await expect(original).toBeVisible()
  await bar.getByRole('tab', { name: 'Home' }).click()
  await page.locator('input[type=file]').setInputFiles({
    name: 'Second.pdf',
    mimeType: 'application/pdf',
    buffer: await readFile('public/attention-is-all-you-need.pdf'),
  })
  const second = bar.getByRole('tab', { name: 'Second' })
  await second.dragTo(original)
  await expect(bar.getByRole('tab').nth(1)).toHaveText('Second')
  await expect(second).toHaveAttribute('aria-selected', 'true')
  await bar.getByRole('button', { name: 'Close Attention Is All You Need' }).click()
  await expect(second).toHaveAttribute('aria-selected', 'true')
  await bar.getByRole('button', { name: 'Close Second' }).click()
  await expect(bar.getByRole('tab')).toHaveCount(1)
  await expect(bar.getByRole('tab', { name: 'Home' })).toHaveAttribute('aria-selected', 'true')
})

test('mouse Back retraces tab and Home visits, skipping closed papers', async ({ page }) => {
  const cdp = await page.context().newCDPSession(page)
  const mouseBack = async () => {
    for (const type of ['mousePressed', 'mouseReleased'] as const) {
      await cdp.send('Input.dispatchMouseEvent', {
        type,
        x: 10,
        y: 50,
        button: 'back',
        clickCount: 1,
      })
    }
  }
  await page.goto('/?sample=1')
  const bar = page.getByRole('tablist', { name: 'Open papers' })
  const first = bar.getByRole('tab', { name: 'Attention Is All You Need' })
  const home = bar.getByRole('tab', { name: 'Home' })
  const back = bar.getByRole('button', { name: 'Go back' })
  await expect(first).toHaveAttribute('aria-selected', 'true')
  await mouseBack()
  await expect(home).toHaveAttribute('aria-selected', 'true')
  await expect(back).toBeDisabled()
  await page.locator('input[type=file]').setInputFiles({
    name: 'Second.pdf',
    mimeType: 'application/pdf',
    buffer: await readFile('public/attention-is-all-you-need.pdf'),
  })
  const second = bar.getByRole('tab', { name: 'Second' })
  await expect(second).toHaveAttribute('aria-selected', 'true')
  await first.click()
  await first.click()
  await mouseBack()
  await expect(second).toHaveAttribute('aria-selected', 'true')
  await first.click()
  await bar.getByRole('button', { name: 'Close Second' }).click()
  await page.keyboard.press('Alt+ArrowLeft')
  await expect(home).toHaveAttribute('aria-selected', 'true')
  await expect(back).toBeDisabled()
})

test('Command Left goes back outside text fields on macOS', async ({ page }) => {
  test.skip(process.platform !== 'darwin')
  await page.goto('/?sample=1')
  const home = page.getByRole('tab', { name: 'Home', exact: true })
  const paper = page.getByRole('tab', { name: 'Attention Is All You Need' })
  await expect(paper).toHaveAttribute('aria-selected', 'true')
  await home.click()
  const search = page.getByRole('textbox', { name: 'Search library' })
  await search.fill('paper')
  await search.press('End')
  await search.press('Meta+ArrowLeft')
  await expect(home).toHaveAttribute('aria-selected', 'true')
  await expect(search).toHaveJSProperty('selectionStart', 0)
  await home.focus()
  await page.keyboard.press('Meta+ArrowLeft')
  await expect(paper).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Meta+ArrowLeft')
  await expect(home).toHaveAttribute('aria-selected', 'true')
})
