import asyncio
from types import SimpleNamespace

import pytest

from paper_translate import worker


class StubBase:
    def __init__(self, lang_in, lang_out, ignore_cache):
        assert (lang_in, lang_out, ignore_cache) == ("en", "ko", True)


def test_translator_probe_and_rich_prompt_are_preserved():
    calls = []
    translator = worker.create_translator(
        StubBase, SimpleNamespace(translate=lambda prompt: calls.append(prompt) or "결과 <b1>")
    )
    assert translator.do_llm_translate(None) is None
    assert not calls
    prompt = "Translate <source>scientific text <b1></source>"
    assert translator.do_llm_translate(prompt) == "결과 <b1>"
    assert calls == [prompt]
    assert translator.completed_calls == 1
    assert not translator.failed.is_set()


def test_translator_records_errors_that_engine_might_swallow():
    def fail(_):
        raise RuntimeError("provider error")

    translator = worker.create_translator(StubBase, SimpleNamespace(translate=fail))
    with pytest.raises(RuntimeError):
        translator.do_translate("Source")
    assert translator.failed.is_set()
    assert translator.completed_calls == 0


@pytest.mark.parametrize(
    "mode", ["success", "finish_race", "error_event", "missing_finish", "swallowed_failure"]
)
def test_worker_requires_complete_translation_and_cleans_intermediates(tmp_path, monkeypatch, mode):
    from paper_translate import codex

    input_path = tmp_path / "input.pdf"
    input_path.write_bytes(b"source")
    output_dir = tmp_path / "result"
    events = []
    validations = []
    monkeypatch.setattr(
        codex, "CodexClient", lambda **_: SimpleNamespace(translate=lambda _: "한국어")
    )
    monkeypatch.setattr(worker, "validate_output", lambda *paths: validations.append(paths))
    monkeypatch.setattr(worker, "restore_author_block", lambda *_: False)

    async def engine(config):
        assert config.no_dual and not config.no_mono
        assert config.disable_same_text_fallback
        assert config.only_include_translated_page is False
        assert config.pages == "1"
        config.translator.do_llm_translate("prompt")
        yield {"type": "progress_update", "overall_progress": 75, "stage": "Translate Paragraphs"}
        yield {"type": "progress_start", "stage": "Typesetting"}
        if mode == "error_event":
            yield {"type": "error", "error": "sensitive provider output"}
            return
        if mode == "missing_finish":
            return
        if mode == "swallowed_failure":
            config.translator.failed.set()
        result_path = config.output_dir / "input.ko.mono.pdf"
        result_path.write_bytes(b"translated")
        config.working_dir.mkdir(exist_ok=True)
        (config.working_dir / "source_text").write_text("sensitive paper")
        yield {"type": "finish", "translate_result": SimpleNamespace(mono_pdf_path=result_path)}
        if mode == "finish_race":
            await asyncio.Future()  # Upstream can block forever after its finish event.

    monkeypatch.setattr(
        worker,
        "_load_engine",
        lambda: (
            StubBase,
            SimpleNamespace(load_onnx=lambda: object()),
            lambda **kwargs: SimpleNamespace(**kwargs),
            engine,
            lambda _: None,
        ),
    )
    if mode in {"success", "finish_race"}:

        async def run_with_timeout():
            return await asyncio.wait_for(
                worker.translate_pdf(input_path, output_dir, "1", events.append), timeout=1
            )

        result = asyncio.run(run_with_timeout())
        assert result.read_bytes() == b"translated"
        assert events[-1] == {"type": "done"}
        assert len(validations) == 1
    else:
        with pytest.raises(worker.TranslationError) as error:
            asyncio.run(worker.translate_pdf(input_path, output_dir, "1", events.append))
        assert "sensitive" not in str(error.value)
        assert not (output_dir / "translated.ko.pdf").exists()
        assert not any(event["type"] == "done" for event in events)
    assert not (output_dir / ".engine-work").exists()
    assert not (output_dir / ".engine-output").exists()
    progress = [event["progress"] for event in events if "progress" in event]
    assert progress == sorted(progress)


def test_output_validation_preserves_page_geometry_and_requires_korean(tmp_path):
    import pymupdf

    def pdf(name, width, text):
        path = tmp_path / name
        with pymupdf.open() as doc:
            page = doc.new_page(width=width, height=300)
            page.insert_text((20, 50), text, fontname="korea-s")
            doc.save(path)
        return path

    source = pdf("source.pdf", 200, "English")
    valid = pdf("valid.pdf", 200, "한국어")
    worker.validate_output(source, valid)
    with pytest.raises(worker.TranslationError, match="dimensions"):
        worker.validate_output(source, pdf("wrong_size.pdf", 201, "한국어"))
    with pytest.raises(worker.TranslationError, match="No Korean"):
        worker.validate_output(source, pdf("untranslated.pdf", 200, "English"))


@pytest.mark.parametrize("include_email", [True, False])
def test_restoring_detectable_authors_keeps_korean_body(tmp_path, include_email):
    import pymupdf

    source = tmp_path / "source.pdf"
    result = tmp_path / "result.pdf"
    with pymupdf.open() as doc:
        page = doc.new_page(width=400, height=500)
        page.insert_text((90, 50), "Research paper title")
        page.insert_text((100, 100), "Alice Researcher")
        if include_email:
            page.insert_text((100, 115), "alice@example.org")
        page.insert_text((130, 160), "Abstract")
        page.insert_text((60, 200), "Original body text")
        doc.save(source)
    with pymupdf.open() as doc:
        page = doc.new_page(width=400, height=500)
        page.insert_text((100, 100), "Broken author text")
        page.insert_text((60, 200), "한국어 본문", fontname="korea-s")
        doc.save(result)
    before = result.read_bytes()
    assert worker.restore_author_block(source, result) is include_email
    with pymupdf.open(result) as doc:
        text = doc[0].get_text()
        assert "한국어 본문" in text
        if include_email:
            assert "Alice Researcher" in text and "alice@example.org" in text
            assert "Broken author text" not in text
        else:
            assert result.read_bytes() == before
