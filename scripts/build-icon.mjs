import { createCanvas } from '@napi-rs/canvas'
import { mkdir, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { resolve, join } from 'node:path'

// Match the reader's warm canvas, green accent, and serif wordmark.
const directory = resolve('build')
const iconset = join(directory, 'icon.iconset')
await mkdir(iconset, { recursive: true })
const source = createCanvas(1024, 1024)
const context = source.getContext('2d')
context.shadowColor = '#26312b26'
context.shadowBlur = 30
context.shadowOffsetY = 10
context.fillStyle = '#f3f2ef'
context.beginPath()
context.roundRect(60, 60, 904, 904, 205)
context.fill()
context.shadowColor = 'transparent'
context.strokeStyle = '#e5e4de'
context.lineWidth = 4
context.stroke()
context.font = 'italic 820px Georgia'
context.fillStyle = '#536b56'
const metrics = context.measureText('p')
const x =
  (1024 - metrics.actualBoundingBoxLeft - metrics.actualBoundingBoxRight) / 2 +
  metrics.actualBoundingBoxLeft
const y = (1024 + metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2
context.fillText('p', x, y - 8)
await writeFile(join(directory, 'icon.png'), source.toBuffer('image/png'))
for (const size of [16, 32, 128, 256, 512]) {
  for (const scale of [1, 2]) {
    const image = createCanvas(size * scale, size * scale)
    image.getContext('2d').drawImage(source, 0, 0, image.width, image.height)
    await writeFile(
      join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`),
      image.toBuffer('image/png'),
    )
  }
}
execFileSync('iconutil', ['--convert', 'icns', '--output', join(directory, 'icon.icns'), iconset])
console.log('Created build/icon.icns')
