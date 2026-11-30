import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

export function codexBinary() {
  return (
    process.env.PEPE_CODEX_BIN ||
    [join(homedir(), '.local/bin/codex'), '/opt/homebrew/bin/codex', '/usr/local/bin/codex'].find(
      existsSync,
    ) ||
    'codex'
  )
}

export async function codexVersion(binary = codexBinary()) {
  try {
    const { stdout } = await run(binary, ['--version'], { timeout: 5000, maxBuffer: 64 * 1024 })
    return stdout.match(/codex-cli\s+(\d+\.\d+\.\d+(?:-[\w.-]+)?)/)?.[1] || ''
  } catch {
    return ''
  }
}

export async function codexRuntime() {
  const binary = codexBinary()
  const [installedVersion, updateSupported] = await Promise.all([
    codexVersion(binary),
    run(binary, ['--help'], { timeout: 5000, maxBuffer: 64 * 1024 })
      .then(({ stdout }) => /^\s+update\s+/m.test(stdout))
      .catch(() => false),
  ])
  return { installedVersion, updateSupported }
}

export async function updateCodex() {
  if (!(await codexRuntime()).updateSupported)
    throw new Error(
      'This Codex installation does not support in-app updates. Update it using its original installer, then reconnect.',
    )
  try {
    await run(codexBinary(), ['update'], {
      timeout: 180_000,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, CODEX_NON_INTERACTIVE: '1' },
    })
  } catch {
    // CLI diagnostics may contain local paths or account details.
    throw new Error(
      'Codex update failed or timed out. Check your network and installation permissions, or update using the original installer, then reconnect.',
    )
  }
}
