import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Codex } from '../../electron/codex.mjs'

test('reconnect reloads the installed Codex process and preserves ongoing answers', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'pepe-reconnect-'))
  const previous = {
    PEPE_CODEX_BIN: process.env.PEPE_CODEX_BIN,
    PEPE_TEST_SOL61: process.env.PEPE_TEST_SOL61,
    PEPE_TEST_UPDATE_FAIL: process.env.PEPE_TEST_UPDATE_FAIL,
  }
  process.env.PEPE_CODEX_BIN = resolve('tests/fixtures/codex.cjs')
  process.env.PEPE_TEST_SOL61 = '0'
  const codex = new Codex(workspace)
  try {
    const hasSol = (status) => status.models.some((model) => model.id === 'gpt-6.1-sol')
    assert.equal(hasSol(await codex.status()), false)
    const oldProcess = codex.child
    process.env.PEPE_TEST_SOL61 = '1'
    assert.equal(hasSol(await codex.status()), false)
    const [reconnected, concurrent] = await Promise.all([codex.reconnect(), codex.status()])
    assert.equal(hasSol(reconnected), true)
    assert.equal(hasSol(concurrent), true)
    assert.deepEqual(await codex.runtime(), {
      installedVersion: '0.159.2',
      runningVersion: '0.159.2',
      updateSupported: true,
    })
    assert.notEqual(codex.child, oldProcess)
    assert.ok(oldProcess.exitCode !== null || oldProcess.signalCode !== null)
    let streaming
    const started = new Promise((resolve) => {
      streaming = resolve
    })
    const answer = codex.answer({
      requestId: 'reconnect-answer',
      text: 'Explain attention',
      settings: { model: 'gpt-6.1-sol', effort: 'medium', verbosity: 'low', fast: false },
      onDelta: streaming,
    })
    await started
    const activeProcess = codex.child
    await assert.rejects(codex.reconnect(), /current AI request to finish/)
    await assert.rejects(codex.reconnect(true), /current AI request to finish/)
    assert.equal(codex.child, activeProcess)
    assert.match((await answer).text, /Attention/)
    process.env.PEPE_TEST_UPDATE_FAIL = '1'
    await assert.rejects(codex.reconnect(true), /update failed/)
    assert.equal(codex.child, activeProcess)
    assert.equal((await codex.status()).connected, true)
    process.env.PEPE_TEST_UPDATE_FAIL = '0'
    assert.equal((await codex.reconnect(true)).connected, true)
    assert.notEqual(codex.child, activeProcess)
  } finally {
    await codex.close()
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(workspace, { recursive: true, force: true })
  }
})
