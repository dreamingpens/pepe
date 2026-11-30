import test from 'node:test'
import assert from 'node:assert/strict'
import {
  readingLines,
  readingPages,
  readingSentences,
  mapFocusLine,
  mapFocusSentence,
} from '../../src/readingFocus.ts'
import { paperSentences } from '../../shared/sentences.mjs'

const line = (id, text, x, y, width = 0.35, height = 0.0125) => ({
  id,
  text,
  x,
  y,
  width,
  height,
  citations: [],
})
const page = (number, lines) => ({ number, width: 600, height: 800, lines })
const english = 'The proposed model preserves detailed geometry and consistent video generation.'
const korean = '제안한 모델은 정밀한 기하 구조와 일관된 비디오 생성을 유지한다.'

// Font-height differences inside a single visual baseline must not split focus.
test('superscripts, subscripts and inline math form one full bounding box', () => {
  const p = page(2, [
    line('start', 'Our model uses the value', 0.1, 0.2, 0.2),
    line('symbol', 'x', 0.305, 0.2, 0.012),
    line('sup', '2', 0.32, 0.193, 0.008, 0.007),
    line('sub', 'i', 0.32, 0.208, 0.008, 0.007),
    line('end', 'to compute the next frame', 0.34, 0.2, 0.2),
    line('next', 'and retains every term in the mathematical description.', 0.1, 0.218, 0.44),
    line('body', english, 0.1, 0.236, 0.44),
    line('display', 'y = ∑ x² + z (1)', 0.22, 0.3, 0.2),
  ])
  const rows = readingLines(p, 10)
  assert.deepEqual(rows[0].lineIds, ['start', 'symbol', 'sup', 'sub', 'end'])
  assert.ok(rows[0].y <= 0.193)
  assert.ok(rows[0].y + rows[0].height >= 0.215)
  assert.match(rows[0].text, /x 2 i to compute/)
  assert.ok(!rows.some((row) => row.lineIds.includes('display')))
  const sentences = paperSentences(readingPages([p]))
  assert.match(sentences[0].text, /x 2 i to compute the next frame and retains/)
})

test('math-heavy continuation rows stay attached to surrounding prose', () => {
  const p = page(2, [
    line('before', english, 0.1, 0.2),
    line('math', 'where 1 ≤ v ≤ V. Concatenating the rendered images', 0.1, 0.216),
    line('math2', 'R L × 3 × H × W and M v ∈ R L × 1 × H × W, respectively.', 0.1, 0.232),
    line('after', english, 0.1, 0.248),
  ])
  assert.deepEqual(
    readingLines(p, 10).map((row) => row.id),
    ['before', 'math', 'math2', 'after'],
  )
})

test('full-width wrapped caption does not swallow two-column body below it', () => {
  const lines = [
    line(
      'caption',
      'Figure 3. An overview of the model architecture and its components.',
      0.1,
      0.2,
      0.8,
    ),
    line(
      'wrapped',
      'This caption continues here with details about the architecture.',
      0.1,
      0.216,
      0.8,
    ),
  ]
  for (let i = 0; i < 4; i++) {
    lines.push(line(`left${i}`, english, 0.1, 0.235 + i * 0.016))
    lines.push(line(`right${i}`, english, 0.55, 0.235 + i * 0.016))
  }
  const rows = readingLines(page(2, lines), 10)
  assert.deepEqual(
    rows.map((row) => row.id),
    ['left0', 'left1', 'left2', 'left3', 'right0', 'right1', 'right2', 'right3'],
  )
})

test('references and continuation pages are skipped until a genuine appendix heading', () => {
  const pages = [
    page(9, [
      line('body', english, 0.1, 0.2),
      line('body2', english, 0.1, 0.216),
      line('references', 'References', 0.55, 0.2, 0.2, 0.014),
      line('ref1', '[1] A. Author. This is the first long publication title.', 0.55, 0.23),
    ]),
    page(10, [
      line('author', 'T. Barron, Ben Poole, and another author.', 0.1, 0.2),
      line('continued', 'A reference continuation containing many ordinary words.', 0.1, 0.216),
    ]),
    page(11, [
      line('appendix', 'A. Method Details', 0.1, 0.1, 0.25, 0.016),
      line('appendix1', english, 0.1, 0.15),
      line('appendix2', english, 0.1, 0.166),
    ]),
  ]
  const body = readingPages(pages)
  assert.deepEqual(
    body[0].lines.map((row) => row.id),
    ['body', 'body2'],
  )
  assert.equal(body[1].lines.length, 0)
  assert.deepEqual(
    body[2].lines.map((row) => row.id),
    ['appendix1', 'appendix2'],
  )
})

test('spatial line mapping follows the same paragraph and never crosses columns or figure gaps', () => {
  const source = [page(2, [])],
    target = [page(2, [])]
  for (let i = 0; i < 3; i++) {
    source[0].lines.push(line(`s${i}`, english, 0.1, 0.2 + i * 0.016))
    source[0].lines.push(line(`sr${i}`, english, 0.55, 0.2 + i * 0.016))
    source[0].lines.push(line(`unmatched${i}`, english, 0.1, 0.65 + i * 0.016))
  }
  for (let i = 0; i < 5; i++) {
    target[0].lines.push(line(`k${i}`, korean, 0.1, 0.2 + i * 0.013))
    target[0].lines.push(line(`kr${i}`, korean, 0.55, 0.2 + i * 0.013))
  }
  const rows = readingPages(source)[0].lines
  assert.equal(
    mapFocusLine(
      rows.find((row) => row.id === 's1'),
      source,
      target,
    )?.id,
    'k2',
  )
  assert.equal(
    mapFocusLine(
      rows.find((row) => row.id === 'sr1'),
      source,
      target,
    )?.id,
    'kr2',
  )
  assert.equal(
    mapFocusLine(
      rows.find((row) => row.id === 'unmatched1'),
      source,
      target,
    ),
    null,
  )
  const ko = readingPages(target)[0].lines.find((row) => row.id === 'k2')
  assert.equal(mapFocusLine(ko, target, source)?.id, 's1')
  assert.equal(readingPages(source), readingPages(source), 'immutable page geometry is cached')
})

test('small caption lines and table rows are not mistaken for inline formula scripts', () => {
  const lines = [
    line('numbers', 'GEN3C 18.66 0.67 0.20 19.88 0.78 0.20', 0.55, 0.2, 0.35, 0.0085),
    line(
      'caption',
      'Table 1. Quantitative results for single view video generation.',
      0.55,
      0.214,
      0.35,
      0.0113,
    ),
    line(
      'wrapped',
      'The first dataset is in-domain and the second is out-of-domain.',
      0.55,
      0.227,
      0.35,
      0.01,
    ),
  ]
  for (let i = 0; i < 3; i++) {
    lines.push(line(`left${i}`, english, 0.1, 0.25 + i * 0.016))
    lines.push(line(`right${i}`, english, 0.55, 0.25 + i * 0.016))
  }
  const rows = readingLines(page(2, lines), 10)
  assert.ok(
    rows.every((row) => row.lineIds.every((id) => !['numbers', 'caption', 'wrapped'].includes(id))),
  )
  assert.ok(rows.some((row) => row.id === 'right0'))
})

test('sentence focus keeps wrapped math and a continuation after the next page figure together', () => {
  const pages = [
    page(4, [
      line('intro', english, 0.55, 0.82),
      line('start', 'We align every latent representation using the value', 0.55, 0.84),
      line('formula', 'x', 0.55, 0.858, 0.012),
      line('sup', '2', 0.565, 0.851, 0.008, 0.007),
      line('sub', 'i', 0.565, 0.866, 0.008, 0.007),
      line('tail', 'to preserve its latent', 0.58, 0.858, 0.3),
    ]),
    page(5, [
      line('caption', 'Figure 5. The view generation results are shown here.', 0.1, 0.2, 0.8),
      line('caption2', 'The colors denote different camera trajectories.', 0.1, 0.216, 0.8),
      line('continuation', 'dimension (Sec. 3). We then process the next view.', 0.1, 0.3),
      line('following', english, 0.1, 0.316),
    ]),
  ]
  const sentences = readingSentences(pages)
  const sentence = sentences.find((item) => item.lineIds.includes('formula'))
  assert.equal(
    sentence.text,
    'We align every latent representation using the value x 2 i to preserve its latent dimension (Sec. 3).',
  )
  assert.deepEqual(
    sentence.rects.map((rect) => rect.lineId),
    ['start', 'formula', 'continuation'],
  )
  assert.deepEqual(sentence.lineIds, ['start', 'formula', 'sup', 'sub', 'tail', 'continuation'])
  assert.equal(sentence.page, 4)
  assert.ok(sentence.x > 0.5, 'scroll anchor stays in the starting column')
  assert.ok(!sentences.some((item) => item.lineIds.includes('caption')))
  assert.equal(readingSentences(pages), sentences, 'sentence geometry is cached')
})

test('scientific focus preserves formula ellipses, spaced decimals and Eqn. references', () => {
  const pages = [
    page(2, [
      line('first', 'The training objective follows Eqn. (1), where the sequence', 0.1, 0.2),
      line('second', '(C 1, . . .) contains the views and its threshold is d 0 . 95.', 0.1, 0.216),
      line('third', 'The next complete sentence evaluates the final video result.', 0.1, 0.232),
    ]),
  ]
  const sentences = readingSentences(pages)
  assert.equal(sentences.length, 2)
  assert.match(sentences[0].text, /Eqn\. \(1\), where/)
  assert.match(sentences[0].text, /\(C 1, \. \. \.\) contains/)
  assert.match(sentences[0].text, /d 0 \. 95\.$/)
  assert.ok(
    paperSentences(pages).length > sentences.length,
    'legacy raw segmentation remains unchanged',
  )
})

test('a sentence anchor covers its starting column even when its first fragment begins far right', () => {
  const pages = [
    page(2, [
      line('one', 'The opening sentence ends here. The next sentence begins here', 0.1, 0.2, 0.4),
      line(
        'two',
        'and wraps to the left margin before reaching its final conclusion.',
        0.1,
        0.216,
        0.4,
      ),
      line('three', english, 0.1, 0.232, 0.4),
    ]),
  ]
  const sentence = readingSentences(pages)[1]
  assert.equal(sentence.rects.length, 2)
  assert.equal(sentence.x, 0.1)
  assert.ok(sentence.height > 0.025)
})

test('sentence mapping returns all wrapped rows in the corresponding paragraph and column', () => {
  const source = [page(2, [])]
  const target = [page(2, [])]
  for (const [column, x] of [
    ['left', 0.1],
    ['right', 0.55],
  ]) {
    for (let i = 0; i < 3; i++) {
      source[0].lines.push(
        line(
          `s-${column}-${i}-a`,
          'The model generates coherent video with detailed geometry',
          x,
          0.2 + i * 0.032,
        ),
      )
      source[0].lines.push(
        line(
          `s-${column}-${i}-b`,
          'and retains a consistent scene across all camera views.',
          x,
          0.216 + i * 0.032,
        ),
      )
    }
    for (let i = 0; i < 6; i++) {
      target[0].lines.push(line(`k-${column}-${i}`, korean, x, 0.2 + i * 0.016))
    }
  }
  const sentences = readingSentences(source)
  const sourceMiddle = sentences.find((item) => item.lineIds.includes('s-right-1-a'))
  const mapped = mapFocusSentence(sourceMiddle, source, target)
  assert.equal(mapped.id, 'k-right-2-s0')
  assert.ok(mapped.rects.every((rect) => rect.x >= 0.55))
  assert.equal(mapFocusSentence(mapped, target, source)?.id, sourceMiddle.id)
  const firstTarget = readingSentences(target).find((item) => item.id === 'k-left-0-s0')
  const reverse = mapFocusSentence(firstTarget, target, source)
  assert.equal(reverse.id, 's-left-0-a-s0')
  assert.equal(reverse.rects.length, 2, 'reverse mapping includes the complete wrapped sentence')
  assert.equal(mapFocusSentence({ ...sourceMiddle, id: 'figure-label' }, source, target), null)
})

test('mapping distinguishes neighboring paragraphs with compressed translated line breaks', () => {
  const source = [
    page(2, [
      line('s1', english, 0.1, 0.2),
      line('s2', english, 0.1, 0.216),
      line('s3', english, 0.1, 0.236),
      line('s4', english, 0.1, 0.252),
    ]),
  ]
  const target = [
    page(2, [
      line('k1', korean, 0.1, 0.2),
      line('k2', korean, 0.1, 0.236),
      line('k3', korean, 0.1, 0.252),
    ]),
  ]
  const third = readingSentences(source).find((item) => item.id === 's3-s0')
  assert.equal(mapFocusSentence(third, source, target)?.id, 'k2-s0')
})

test('caption markers preserve body references and skip figure labels preceding a Korean caption', () => {
  const pages = [
    page(2, [
      line('first', 'The detailed comparison of the models can be found in', 0.1, 0.2),
      line('ref', 'Fig. 4. See Sec. 5.6 for an empirical comparison.', 0.1, 0.216),
      line('body', english, 0.1, 0.232),
      line('ko-ref', '그림 11 과 함께 정성적인 비교 결과를 제공한다.', 0.1, 0.248),
      line(
        'ko-caption',
        '6 66 29 79 그림 2. 동기: 카메라를 이동하여 새로운 시점을 생성한다.',
        0.1,
        0.5,
      ),
      line('ko-wrapped', '각 열은 서로 다른 방법을 사용하여 생성한 결과를 보여준다.', 0.1, 0.516),
    ]),
  ]
  const rows = readingPages(pages)[0].lines
  assert.ok(rows.some((row) => row.id === 'ref'))
  assert.ok(rows.some((row) => row.id === 'ko-ref'))
  assert.ok(!rows.some((row) => row.id === 'ko-caption' || row.id === 'ko-wrapped'))
})

test('body continuations beginning with a citation or a measured quantity are not section headings', () => {
  const pages = [
    page(6, [
      line('before', 'We evaluate our method using two real world datasets', 0.1, 0.2),
      line(
        'citation',
        '[50] and one synthetic dataset with high quality camera annotations.',
        0.1,
        0.216,
      ),
      line(
        'quantity',
        '200 개의 장면을 사용하여 결과의 일관성과 생성 품질을 평가한다.',
        0.1,
        0.232,
      ),
      line('after', korean, 0.1, 0.248),
    ]),
  ]
  assert.deepEqual(
    readingPages(pages)[0].lines.map((row) => row.id),
    ['before', 'citation', 'quantity', 'after'],
  )
})

test('later translation splits do not shift the first sentences in a six-to-eight sentence paragraph', () => {
  const source = [page(2, [])],
    target = [page(2, [])]
  for (let i = 0; i < 6; i++) {
    source[0].lines.push(
      line(
        `s${i}a`,
        'The model generates coherent video with detailed geometry',
        0.1,
        0.2 + i * 0.032,
      ),
    )
    source[0].lines.push(
      line(
        `s${i}b`,
        'and retains a consistent scene across all camera views.',
        0.1,
        0.216 + i * 0.032,
      ),
    )
    const splitLater = i === 3 || i === 4
    target[0].lines.push(
      line(
        `k${i}a`,
        splitLater ? korean : '제안한 모델은 정밀한 기하 구조와 일관된 비디오 생성을 유지하고',
        0.1,
        0.2 + i * 0.032,
      ),
    )
    target[0].lines.push(line(`k${i}b`, korean, 0.1, 0.216 + i * 0.032))
  }
  const sentences = readingSentences(source)
  assert.equal(sentences.length, 6)
  assert.equal(readingSentences(target).length, 8)
  for (const i of [0, 1, 2, 5])
    assert.equal(mapFocusSentence(sentences[i], source, target)?.id, `k${i}a-s0`)
})

test('mapping a crosspage continuation uses the clicked page when translation split the sentence', () => {
  const source = [
    page(2, [
      line('sintro', english, 0.1, 0.82),
      line('sstart', 'The model preserves the geometry of each generated view', 0.1, 0.836),
    ]),
    page(3, [
      line('scontinued', 'while moving the camera toward the next target location.', 0.1, 0.2),
      line('snext', english, 0.1, 0.216),
    ]),
  ]
  const target = [
    page(2, [line('kintro', korean, 0.1, 0.82), line('kstart', korean, 0.1, 0.836)]),
    page(3, [line('kcontinued', korean, 0.1, 0.2), line('knext', korean, 0.1, 0.216)]),
  ]
  const sentence = readingSentences(source).find((item) => item.id === 'sstart-s0')
  assert.deepEqual(
    sentence.rects.map((rect) => rect.page),
    [2, 3],
  )
  assert.equal(mapFocusSentence(sentence, source, target)?.id, 'kstart-s0')
  const continuation = sentence.rects[1]
  assert.equal(
    mapFocusSentence({ ...sentence, ...continuation }, source, target)?.id,
    'kcontinued-s0',
  )
  assert.equal(sentence.rects.length, 2, 'canonical sentence geometry remains complete')
})

test('standalone URL fragments do not create body sentence focus targets', () => {
  const pages = [
    page(2, [
      line('one', `${english} https://research.`, 0.1, 0.2),
      line('two', english, 0.1, 0.216),
    ]),
  ]
  assert.equal(readingSentences(pages).length, 2)
  assert.ok(paperSentences(pages).some((sentence) => sentence.text === 'https://research.'))
})
