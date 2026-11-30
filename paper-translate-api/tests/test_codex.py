import subprocess
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from paper_translate.codex import CodexClient, CodexError


def fake_process(monkeypatch, text="한국어 번역 <v1>입니다.", returncode=0):
    process = MagicMock()
    process.returncode = returncode
    calls = []

    def launch(command, **kwargs):
        calls.append((command, kwargs))
        output = Path(command[command.index("--output-last-message") + 1])
        if text is not None:
            output.write_text(text, encoding="utf-8")
        return process

    monkeypatch.setattr("paper_translate.codex.subprocess.Popen", launch)
    return process, calls


def test_translation_keeps_auth_but_isolates_session_and_passes_source_on_stdin(monkeypatch):
    monkeypatch.setenv("CODEX_HOME", "/existing/auth/location")
    process, calls = fake_process(monkeypatch)
    source = "Translate: `$(touch /tmp/unsafe)` <v1>"
    assert (
        CodexClient(binary="/custom/codex", model="test-model", timeout=23).translate(source)
        == "한국어 번역 <v1>입니다."
    )
    command, kwargs = calls[0]
    assert command[:3] == ["/custom/codex", "--no-daemon", "exec"]
    assert "--ephemeral" in command
    assert "--ignore-user-config" in command
    assert "--ignore-rules" in command
    assert command[command.index("--sandbox") + 1] == "read-only"
    assert command[command.index("--model") + 1] == "test-model"
    assert "features.shell_tool=false" in command
    assert "features.apps=false" in command
    assert "features.plugins=false" in command
    assert "mcp_servers={}" in command
    assert 'approval_policy="never"' in command
    assert source not in command
    assert command[-1] == "-"
    assert kwargs["env"]["CODEX_HOME"] == "/existing/auth/location"
    assert kwargs["stdout"] == kwargs["stderr"] == subprocess.DEVNULL
    assert "shell" not in kwargs
    assert not kwargs.get("start_new_session")
    process.communicate.assert_called_once_with(input=source.encode(), timeout=23)
    assert not Path(kwargs["cwd"]).exists()


def test_default_model_is_left_to_cli(monkeypatch):
    _, calls = fake_process(monkeypatch)
    CodexClient().translate("hello")
    assert "--model" not in calls[0][0]


@pytest.mark.parametrize("result", ["", "  \n ", None])
def test_missing_or_empty_result_is_failure(monkeypatch, result):
    fake_process(monkeypatch, text=result)
    with pytest.raises(CodexError, match="translation"):
        CodexClient().translate("hello")


def test_nonzero_exit_does_not_use_output_as_translation(monkeypatch):
    fake_process(monkeypatch, text="secret diagnostics", returncode=1)
    with pytest.raises(CodexError, match="login status") as error:
        CodexClient().translate("hello")
    assert "secret" not in str(error.value)


def test_missing_cli_is_actionable(monkeypatch):
    def missing(*args, **kwargs):
        raise FileNotFoundError("private local path")

    monkeypatch.setattr("paper_translate.codex.subprocess.Popen", missing)
    with pytest.raises(CodexError, match="Install Codex") as error:
        CodexClient().translate("hello")
    assert "private" not in str(error.value)


def test_timeout_kills_child_and_cleans_directory(monkeypatch):
    process, calls = fake_process(monkeypatch)
    process.pid = 12345
    process.communicate.side_effect = [subprocess.TimeoutExpired("codex", 1), (None, None)]
    with pytest.raises(CodexError, match="timed out"):
        CodexClient(timeout=1).translate("hello")
    process.kill.assert_called_once()
    assert process.communicate.call_count == 2
    assert not Path(calls[0][1]["cwd"]).exists()


@pytest.mark.parametrize("timeout", [0, -1, float("nan"), float("inf")])
def test_invalid_timeout_is_rejected(timeout):
    with pytest.raises(ValueError, match="timeout"):
        CodexClient(timeout=timeout)


@pytest.mark.parametrize("prompt", ["", "  ", None, "x" * (1_048_576 + 1)])
def test_invalid_prompt_never_starts_cli(monkeypatch, prompt):
    launch = MagicMock()
    monkeypatch.setattr("paper_translate.codex.subprocess.Popen", launch)
    with pytest.raises(ValueError):
        CodexClient().translate(prompt)
    launch.assert_not_called()
