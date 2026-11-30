#!/usr/bin/env node
// A local protocol double. It never contacts a model or reads authentication.
const { createInterface } = require('node:readline')
const { appendFileSync } = require('node:fs')
const { randomUUID } = require('node:crypto')
const command = process.argv[2]
if (['--version', '--help', 'update'].includes(command)) {
  if (command === '--version') console.log('codex-cli 0.159.2')
  if (command === '--help') console.log('Commands:\n  update  Update Codex')
  if (command === 'update') {
    if (process.env.PEPE_TEST_RPC_LOG)
      appendFileSync(
        process.env.PEPE_TEST_RPC_LOG,
        JSON.stringify({ method: 'cli/update', params: {} }) + '\n',
      )
    if (process.env.PEPE_TEST_UPDATE_FAIL === '1') process.exit(1)
    console.log('Codex is up to date.')
  }
  process.exit(0)
}
const turns = new Map()
const send = (value) => process.stdout.write(JSON.stringify(value) + '\n')
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params = {} } = JSON.parse(line)
  if (!method) return
  if (process.env.PEPE_TEST_RPC_LOG)
    appendFileSync(process.env.PEPE_TEST_RPC_LOG, JSON.stringify({ method, params }) + '\n')
  const reply = (result) => send({ id, result })
  const notify = (method, params) => send({ method, params })
  if (method === 'initialize') reply({ userAgent: 'Pepe Test' })
  else if (method === 'account/read') reply({ account: { type: 'chatgpt', planType: 'test' } })
  else if (method === 'model/list')
    reply({
      data: [
        ...(process.env.PEPE_TEST_SOL61 === '1'
          ? [
              {
                model: 'gpt-6.1-sol',
                displayName: 'GPT-6.1 Sol',
                supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'].map(
                  (reasoningEffort) => ({ reasoningEffort }),
                ),
                defaultReasoningEffort: 'medium',
                inputModalities: ['text', 'image'],
              },
            ]
          : []),
        {
          model: 'gpt-6-astra',
          displayName: 'GPT-6 Astra',
          supportedReasoningEfforts: ['low', 'medium', 'high'].map((reasoningEffort) => ({
            reasoningEffort,
          })),
          defaultReasoningEffort: 'medium',
          inputModalities: ['text', 'image'],
        },
      ],
    })
  else if (method === 'thread/start') reply({ thread: { id: randomUUID() } })
  else if (method === 'thread/resume') reply({ thread: { id: params.threadId } })
  else if (method === 'turn/start') {
    const turnId = randomUUID(),
      itemId = randomUUID(),
      threadId = params.threadId
    const prompt = params.input.find((i) => i.type === 'text')?.text || ''
    const question = prompt.split('Reader question:').at(-1)
    const referenceRegression = /reference regression/i.test(question)
    const tableRegression = /comparison regression/i.test(question)
    const groups = JSON.parse(
      prompt.match(/<highlight-groups>(.*?)<\/highlight-groups>/s)?.[1] || '[]',
    )
    const sourceLines = [...prompt.matchAll(/^\[(p(\d+)-l\d+)\] (.+)$/gm)]
    const used = new Set()
    const suggested = groups.length
      ? groups.flatMap((group) => {
          const start = group.startLine
            ? sourceLines.findIndex((line) => line[1] === group.startLine)
            : 0
          const end = group.endLine
            ? sourceLines.findIndex((line) => line[1] === group.endLine) + 1
            : sourceLines.length
          return sourceLines
            .slice(start, end)
            .filter((line) => line[3].length >= 65 && !used.has(line[1]))
            .slice(0, group.count)
            .map((line) => {
              used.add(line[1])
              return {
                groupId: group.id,
                page: Number(line[2]),
                startLine: line[1],
                endLine: line[1],
                quote: line[3],
                reason: `Evidence for ${group.label}`,
              }
            })
        })
      : sourceLines
          .filter((line) => line[3].length >= 65)
          .slice(0, 6)
          .map((line) => ({
            page: Number(line[2]),
            startLine: line[1],
            endLine: line[1],
            quote: line[3],
            reason: 'A central claim in the paper.',
          }))
    const answer = referenceRegression
      ? 'The source describes scaled attention. [p. 4](paper://page/4#line=p4-l29) See the encoder too. [p. 3](paper://page/3#line=p3-l18) [Invalid source](paper://page/4#line=p4-l999)\n\nAdditional context:'
      : tableRegression
        ? '| Method | Cost | Parallelism | Evidence |\n| :--- | ---: | :---: | --- |\n| **Self-attention** | $n^2 d$ | High | [p. 4](paper://page/4#line=p4-l15) |\n| Recurrence | $n d^2$ | Sequential | Query, key, and value projections |\n\nThe costs depend on sequence length.'
        : /Select important sentences to highlight in the PDF/.test(prompt)
          ? JSON.stringify({ highlights: suggested })
          : /Summarize the paper/.test(prompt)
            ? /one concise paragraph/.test(prompt)
              ? 'The Transformer uses attention to model sequences. [p. 4](paper://page/4#line=p4-l15)'
              : [
                  '- **Problem**',
                  '  - Recurrent models process tokens sequentially.',
                  '  - Sequential computation limits training parallelism.',
                  '- **Method**',
                  '  - The Transformer uses attention. [p. 4](paper://page/4#line=p4-l15)',
                  '    - Queries and keys determine attention weights.',
                  '    - Weighted values produce each output.',
                  '  - Multiple heads capture different relationships.',
                  '- **Findings**',
                  '  - Translation quality improves on the evaluated benchmarks.',
                  '  - Parallel computation reduces training time.',
                  '- **Limitations**',
                  '  - Full attention compares every pair of tokens.',
                  '  - Longer sequences increase computational cost.',
                ].join('\n')
            : 'Attention combines queries, keys, and values: $QK^T$. [p. 4](paper://page/4#line=p4-l15)'
    reply({ turn: { id: turnId, status: 'inProgress' } })
    const timers = []
    timers.push(
      setTimeout(
        () =>
          notify('item/agentMessage/delta', {
            threadId,
            itemId,
            delta: referenceRegression || tableRegression ? answer : answer.slice(0, 35),
          }),
        30,
      ),
    )
    if (referenceRegression)
      for (let i = 1; i <= 35; i++)
        timers.push(
          setTimeout(
            () => notify('item/agentMessage/delta', { threadId, itemId, delta: ' context' }),
            i * 60 + 30,
          ),
        )
    timers.push(
      setTimeout(
        () => {
          if (/simulate failure/i.test(question))
            notify('turn/completed', {
              threadId,
              turn: {
                id: turnId,
                status: 'failed',
                error: { message: 'Test service unavailable' },
              },
            })
          else {
            notify('item/completed', {
              threadId,
              item: { id: itemId, type: 'agentMessage', text: answer },
            })
            notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } })
          }
          turns.delete(turnId)
        },
        referenceRegression || tableRegression
          ? 2500
          : /slow response/i.test(question)
            ? 2500
            : 150,
      ),
    )
    turns.set(turnId, { timers, threadId })
  } else if (method === 'turn/interrupt') {
    const run = turns.get(params.turnId)
    run?.timers.forEach(clearTimeout)
    turns.delete(params.turnId)
    reply({})
    notify('turn/completed', {
      threadId: params.threadId,
      turn: { id: params.turnId, status: 'interrupted' },
    })
  } else if (id !== undefined) reply({})
})
