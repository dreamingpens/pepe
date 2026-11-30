import { expect, test } from '@playwright/test'
const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
test('find searches the entire PDF, navigates matches, and closes without losing the page', async ({
  page,
}) => {
  await page.goto('/?sample=1')
  await expect(page.locator('.pdf-page canvas').first()).toBeVisible()
  await page.keyboard.press(`${modifier}+f`)
  const search = page.getByRole('search', { name: 'Find in paper' })
  const input = search.getByRole('textbox', { name: 'Find in paper' })
  await expect(input).toBeFocused()
  await input.fill('attention')
  await expect(search.getByRole('status')).toHaveText(/^1 \/ \d+$/)
  await expect(page.locator('.find-highlight.active').first()).toBeVisible()
  await input.press('Enter')
  await expect(search.getByRole('status')).toHaveText(/^2 \/ \d+$/)
  await input.press('Shift+Enter')
  await expect(search.getByRole('status')).toHaveText(/^1 \/ \d+$/)
  await input.press('Shift+Enter')
  await expect
    .poll(async () => {
      const [current, total] = (await search.getByRole('status').innerText()).split(' / ')
      return Number(current) === Number(total) && Number(total) > 2
    })
    .toBe(true)
  await expect(page.locator('.find-highlight.active').first()).toBeVisible()
  await expect
    .poll(() => page.locator('.reader').evaluate((el) => el.scrollTop))
    .toBeGreaterThan(2000)
  await input.fill('zzzz-not-in-this-paper')
  await expect(search.getByRole('status')).toHaveText('No matches')
  await expect(search.getByRole('button', { name: 'Next match' })).toBeDisabled()
  await input.fill('ATTENTION')
  await expect(search.getByRole('status')).toHaveText(/^1 \/ \d+$/)
  await page.keyboard.press(`${modifier}+f`)
  await expect(input).toBeFocused()
  await expect
    .poll(() => input.evaluate((el: HTMLInputElement) => el.selectionEnd! - el.selectionStart!))
    .toBe(9)
  await input.press('Escape')
  await expect(search).toHaveCount(0)
  await expect(page.locator('.find-highlight')).toHaveCount(0)
  await expect(page.getByRole('main')).toBeFocused()
})
