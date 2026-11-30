import { _electron as electron, expect, test } from '@playwright/test'
import { resolve, join } from 'node:path'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'

test('the built desktop app opens offline and handles native shortcuts', async () => {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  )
  delete env.ELECTRON_RUN_AS_NODE
  delete env.PEPE_DEV_URL
  const data = await mkdtemp(join(tmpdir(), 'pepe-desktop-'))
  env.PEPE_DATA_DIR = join(data, 'data')
  env.PEPE_LIBRARY_DIR = join(data, 'papers')
  const app = await electron.launch({ args: [resolve('.')], env })
  try {
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.getByRole('button', { name: 'Read the sample paper' }).click()
    await expect(page.locator('.pdf-page').first().locator('canvas')).toBeVisible()
    expect(page.url()).toBe('pepe://reader/index.html')
    await expect(page.getByRole('button')).toHaveCount(1)
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
    await page.keyboard.press(`${modifier}+l`)
    await expect(page.getByRole('textbox', { name: 'Ask about this paper' })).toBeVisible()
    await page.keyboard.press(`${modifier}+l`)
    await expect(page.getByRole('complementary')).toHaveCount(0)
    await page.keyboard.press(`${modifier}+Shift+l`)
    await expect(page.getByRole('tabpanel', { name: 'Paper', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button')).toHaveCount(1)
    // Exercise Electron's native input path as well as Playwright's direct DOM events.
    const pressNativeToggle = () =>
      app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0]
        window.focus()
        const modifiers: ('meta' | 'control')[] = [
          process.platform === 'darwin' ? 'meta' : 'control',
        ]
        window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'L', modifiers })
        window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'L', modifiers })
      })
    await pressNativeToggle()
    await expect(page.getByRole('textbox', { name: 'Ask about this paper' })).toBeVisible()
    await pressNativeToggle()
    await expect(page.getByRole('complementary')).toHaveCount(0)
    await expect(page.getByRole('main')).toBeFocused()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(720, 700))
    const paper = page.locator('[data-page-number="1"]')
    await expect.poll(async () => (await paper.boundingBox())!.width).toBeLessThan(720)
    const initialWidth = (await paper.boundingBox())!.width
    const nativeZoom = (keyCode: string) =>
      app.evaluate(({ BrowserWindow }, keyCode) => {
        const window = BrowserWindow.getAllWindows()[0]
        const modifiers: ('meta' | 'control')[] = [
          process.platform === 'darwin' ? 'meta' : 'control',
        ]
        window.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
        window.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
      }, keyCode)
    await nativeZoom('-')
    await expect
      .poll(async () => (await paper.boundingBox())!.width)
      .toBeCloseTo(initialWidth * 0.9, 0)
    await nativeZoom('=')
    await expect.poll(async () => (await paper.boundingBox())!.width).toBeCloseTo(initialWidth, 0)
    await nativeZoom('=')
    await expect
      .poll(async () => (await paper.boundingBox())!.width)
      .toBeCloseTo(initialWidth * 1.1, 0)
    await nativeZoom('0')
    await expect.poll(async () => (await paper.boundingBox())!.width).toBeCloseTo(initialWidth, 0)
    const nativeFocus = () =>
      app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0]
        const modifiers: ('meta' | 'control' | 'shift')[] = [
          process.platform === 'darwin' ? 'meta' : 'control',
          'shift',
        ]
        window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F', modifiers })
        window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'F', modifiers })
      })
    await nativeFocus()
    const band = page.locator('.focus-band')
    await expect(band).toHaveAttribute('data-focus-line', 'p1-l26')
    await pressNativeToggle()
    await expect(page.locator('.selected-passage blockquote')).toHaveText(
      (await band.getAttribute('data-focus-text'))!,
    )
    await pressNativeToggle()
    await expect(page.getByRole('complementary')).toHaveCount(0)
    await expect(page.getByRole('main')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(band).toHaveAttribute('data-focus-line', 'p1-l27')
    await nativeFocus()
    await expect(band).toHaveCount(0)
    const fileChooser = page.waitForEvent('filechooser')
    await page.keyboard.press(`${modifier}+o`)
    await (await fileChooser).setFiles(resolve('public/attention-is-all-you-need.pdf'))
    await expect(page.locator('.pdf-page').first().locator('canvas')).toBeVisible()
    await page.screenshot({ path: 'artifacts/desktop.png', animations: 'disabled' })
    const tabs = page.getByRole('tablist', { name: 'Open papers' })
    await expect(tabs.getByRole('tab')).toHaveCount(3)
    const nativeTabCommand = (keyCode: string, alt = false) =>
      app.evaluate(
        ({ BrowserWindow }, { keyCode, alt }) => {
          const window = BrowserWindow.getAllWindows()[0]
          const modifiers: ('meta' | 'control' | 'alt')[] = [
            process.platform === 'darwin' ? 'meta' : 'control',
          ]
          if (alt) modifiers.push('alt')
          window.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
          window.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
        },
        { keyCode, alt },
      )
    await nativeTabCommand('N')
    const composer = page.getByRole('textbox', { name: 'Ask about this paper' })
    await expect(composer).toBeFocused()
    await composer.fill('Discard this draft')
    const previousChats = await page.evaluate(() =>
      window.pepe!.invoke<{ id: string }[]>('chat/list', {}),
    )
    await nativeTabCommand('N')
    await expect(composer).toHaveValue('')
    await expect(composer).toBeFocused()
    const refreshedChats = await page.evaluate(() =>
      window.pepe!.invoke<{ id: string }[]>('chat/list', {}),
    )
    expect(refreshedChats).toHaveLength(previousChats.length + 1)
    expect(refreshedChats.map((chat) => chat.id)).toEqual(
      expect.arrayContaining(previousChats.map((chat) => chat.id)),
    )
    await page.keyboard.press('Escape')
    await nativeTabCommand('F')
    const find = page.getByRole('search', { name: 'Find in paper' })
    await expect(find.getByRole('textbox')).toBeFocused()
    await find.getByRole('textbox').fill('attention')
    await expect(find.getByRole('status')).toHaveText(/^1 \/ \d+$/)
    await page.keyboard.press('Escape')
    await expect(find).toHaveCount(0)
    await nativeTabCommand('Left', true)
    await expect(tabs.getByRole('tab').nth(1)).toHaveAttribute('aria-selected', 'true')
    await nativeTabCommand('Left', true)
    await expect(tabs.getByRole('tab', { name: 'Home', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await nativeTabCommand('Right', true)
    await expect(tabs.getByRole('tab').nth(1)).toHaveAttribute('aria-selected', 'true')
    await nativeTabCommand('W')
    await expect(tabs.getByRole('tab')).toHaveCount(2)
    await nativeTabCommand('W')
    await expect(tabs.getByRole('tab')).toHaveCount(1)
    expect(app.windows()).toHaveLength(1)
    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
})
