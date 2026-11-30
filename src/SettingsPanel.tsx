import { useEffect, useRef, useState } from 'react'
import { invoke } from './api'
import type { Account, CodexRuntime, Settings } from './types'

export function SettingsPanel({
  settings,
  onSettings,
}: {
  settings: Settings
  onSettings: (settings: Settings) => void
}) {
  const [account, setAccount] = useState<Account>({ connected: false, models: [] })
  const [runtime, setRuntime] = useState<CodexRuntime | null>(null)
  const [updating, setUpdating] = useState(false)
  const [updateMessage, setUpdateMessage] = useState('')
  const [busy, setBusy] = useState(true),
    [error, setError] = useState(''),
    [loginId, setLoginId] = useState('')
  const revision = useRef(0)
  const refresh = (reconnect = false) => {
    setBusy(true)
    setError('')
    void invoke<Account>(reconnect ? 'ai/reconnect' : 'ai/status')
      .then(async (account) => {
        setAccount(account)
        setRuntime(await invoke<CodexRuntime>('ai/runtime'))
      })
      .catch((error) => setError(error.message))
      .finally(() => setBusy(false))
  }
  const updateCodex = async () => {
    setBusy(true)
    setUpdating(true)
    setError('')
    setUpdateMessage('')
    try {
      const account = await invoke<Account>('ai/update')
      setAccount(account)
      const next = await invoke<CodexRuntime>('ai/runtime')
      setRuntime(next)
      setUpdateMessage(
        account.connected
          ? `Update check complete. Connected with Codex ${next.runningVersion || next.installedVersion}.`
          : 'Update check complete. Reconnect to restore the AI connection.',
      )
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setBusy(false)
      setUpdating(false)
    }
  }
  useEffect(() => {
    refresh()
    return window.pepe?.onEvent((event) => {
      if (event.type === 'account') {
        setLoginId('')
        refresh()
      }
    })
  }, [])
  const update = async (value: Partial<Settings>) => {
    const current = ++revision.current
    onSettings({ ...settings, ...value })
    try {
      const saved = await invoke<Settings>('settings/save', value)
      if (current === revision.current) onSettings(saved)
    } catch (error) {
      if (current === revision.current) {
        onSettings(settings)
        setError((error as Error).message)
      }
    }
  }
  const selected = account.models.find((model) => model.id === settings.model)
  const sol61Available = account.models.some((model) => model.id === 'gpt-6.1-sol')
  return (
    <section className="settings-form">
      <h2>Your reading assistant</h2>
      <p className="muted">
        {updating
          ? 'Updating Codex…'
          : busy
            ? 'Connecting to Codex…'
            : account.connected
              ? `Connected through Codex · ${account.plan || account.accountType}`
              : 'Use your ChatGPT subscription through Codex.'}
      </p>
      <div className="settings-actions">
        {!account.connected && (
          <button
            className="primary-button"
            disabled={busy || !!loginId}
            onClick={async () => {
              try {
                setError('')
                const result = await invoke<{ loginId: string }>('ai/login')
                setLoginId(result.loginId)
              } catch (error) {
                setError((error as Error).message)
              }
            }}
          >
            {loginId ? 'Finish sign-in in your browser' : 'Sign in with ChatGPT'}
          </button>
        )}
        {loginId && (
          <button
            onClick={async () => {
              try {
                await invoke('ai/cancelLogin', { loginId })
                setLoginId('')
              } catch (error) {
                setError((error as Error).message)
              }
            }}
          >
            Cancel sign-in
          </button>
        )}
        <button className="secondary-button" disabled={busy} onClick={() => refresh(true)}>
          Reconnect
        </button>
      </div>
      {runtime && (
        <div>
          <p className="muted">
            Codex installed: {runtime.installedVersion || 'Not detected'}
            {runtime.runningVersion && ` · Connected: ${runtime.runningVersion}`}
          </p>
          {runtime.runningVersion &&
            runtime.installedVersion &&
            runtime.runningVersion !== runtime.installedVersion && (
              <p className="muted">
                Codex has changed since this connection started. Reconnect to use the installed
                version.
              </p>
            )}
          <button
            className="secondary-button"
            disabled={busy || !!loginId || !runtime.updateSupported}
            onClick={() => void updateCodex()}
          >
            {updating ? 'Updating Codex…' : 'Update Codex'}
          </button>
          <p className="settings-footnote">
            {runtime.updateSupported
              ? 'Updates the shared Codex CLI used by Pepe and other apps, then reconnects automatically.'
              : 'Update Codex using its original installer, then reconnect here.'}
          </p>
          {updateMessage && (
            <p className="muted" role="status">
              {updateMessage}
            </p>
          )}
        </div>
      )}
      {(error || account.error) && (
        <p className="inline-error" role="alert">
          {error || account.error}
        </p>
      )}
      <label>
        Model
        <select
          aria-label="AI model"
          value={settings.model}
          onChange={(event) => {
            const model = account.models.find((m) => m.id === event.target.value)
            void update({ model: event.target.value, effort: model?.defaultEffort || 'medium' })
          }}
        >
          {!selected && settings.model !== 'gpt-6.1-sol' && (
            <option value={settings.model}>
              {settings.model}
              {account.connected ? ' (unavailable)' : ''}
            </option>
          )}
          {!sol61Available && (
            <option value="gpt-6.1-sol" disabled>
              GPT-6.1 Sol ({busy ? 'checking availability…' : 'not listed by Codex'})
            </option>
          )}
          {account.models.map((model) => (
            <option value={model.id} key={model.id}>
              {model.name}
            </option>
          ))}
        </select>
      </label>
      {!busy && account.connected && !sol61Available && (
        <p className="muted">
          This Codex connection does not list GPT-6.1 Sol. If it works in another app, update Codex
          and reconnect to load the updated connection and model catalog.
        </p>
      )}
      <label>
        Thinking level
        <select
          aria-label="Thinking level"
          value={settings.effort}
          onChange={(event) => void update({ effort: event.target.value })}
        >
          {(selected?.efforts || ['medium']).map((effort) => (
            <option key={effort}>{effort}</option>
          ))}
        </select>
      </label>
      <label>
        Answer length
        <select
          aria-label="Verbosity"
          value={settings.verbosity}
          onChange={(event) =>
            void update({ verbosity: event.target.value as Settings['verbosity'] })
          }
        >
          <option value="low">Concise</option>
          <option value="medium">Balanced</option>
          <option value="high">Detailed</option>
        </select>
      </label>
      <label className="toggle-label">
        <input
          type="checkbox"
          checked={settings.fast}
          onChange={(event) => void update({ fast: event.target.checked })}
        />
        Fast mode <span className="muted">Uses more subscription capacity</span>
      </label>
      <label>
        Summary format
        <select
          aria-label="Summary format"
          value={settings.summaryFormat}
          onChange={(event) =>
            void update({ summaryFormat: event.target.value as Settings['summaryFormat'] })
          }
        >
          <option value="bullets">Bullet points</option>
          <option value="paragraph">Paragraph</option>
        </select>
      </label>
      <label className="toggle-label">
        <input
          type="checkbox"
          checked={settings.autoSummary}
          onChange={(event) => void update({ autoSummary: event.target.checked })}
        />
        Summarize downloaded papers in the background
      </label>
      <p className="settings-footnote">
        Paper text and requested page images are sent to Codex when you ask a question or generate a
        summary. Files and chat history stay in your local library. Codex manages authentication.
      </p>
    </section>
  )
}
