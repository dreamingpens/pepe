import { expect, test } from '@playwright/test'

test('modified wheel zooms the PDF around the pointer while ordinary wheel scrolls', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 900 })
  await page.goto('/?sample=1')
  const sheet = page.locator('[data-page-number="1"]')
  const reader = page.locator('.reader')
  await expect(sheet.locator('canvas')).toBeVisible()
  const initial = (await sheet.boundingBox())!.width
  await reader.evaluate((el) => {
    el.scrollTop = 220
  })
  const pointer = { x: 380, y: 420 }
  const coordinates = async () => {
    const box = (await sheet.boundingBox())!
    return { x: (pointer.x - box.x) / box.width, y: (pointer.y - box.y) / box.height }
  }
  const anchor = await coordinates()
  await reader.dispatchEvent('wheel', {
    ctrlKey: true,
    deltaY: -100,
    clientX: pointer.x,
    clientY: pointer.y,
  })
  await expect.poll(async () => (await sheet.boundingBox())!.width).toBeCloseTo(initial * 1.162, 0)
  expect((await coordinates()).x).toBeCloseTo(anchor.x, 2)
  expect((await coordinates()).y).toBeCloseTo(anchor.y, 2)
  expect(await page.evaluate(() => window.visualViewport!.scale)).toBe(1)
  await reader.dispatchEvent('wheel', {
    metaKey: true,
    deltaX: 100,
    deltaY: 0,
    clientX: pointer.x,
    clientY: pointer.y,
  })
  await expect.poll(async () => (await sheet.boundingBox())!.width).toBeCloseTo(initial, 0)
  await reader.dispatchEvent('wheel', {
    ctrlKey: true,
    deltaY: -3,
    deltaMode: 1,
    clientX: pointer.x,
    clientY: pointer.y,
  })
  await expect.poll(async () => (await sheet.boundingBox())!.width).toBeGreaterThan(initial)
  const width = (await sheet.boundingBox())!.width
  const top = await reader.evaluate((el) => el.scrollTop)
  await page.mouse.move(pointer.x, pointer.y)
  await page.mouse.wheel(0, 200)
  await expect.poll(() => reader.evaluate((el) => el.scrollTop)).toBeGreaterThan(top + 100)
  expect((await sheet.boundingBox())!.width).toBeCloseTo(width, 0)
  await page.keyboard.press('Control+0')
  await expect.poll(async () => (await sheet.boundingBox())!.width).toBeCloseTo(initial, 0)
  await page.keyboard.press('Control+=')
  await expect.poll(async () => (await sheet.boundingBox())!.width).toBeCloseTo(initial * 1.1, 0)
})
