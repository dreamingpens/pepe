"""A bounded single-worker queue, with durable status and isolated PDF processes."""

import asyncio
import fcntl
import hashlib
import json
import math
import os
import shutil
import signal
import sys
from contextlib import suppress
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from .config import Settings

TERMINAL = {"succeeded", "failed"}


def now():
    return datetime.now(timezone.utc).isoformat()


def file_digest(path: Path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def worker_command(source: Path, output: Path, pages: str | None):
    command = [sys.executable, "-m", "paper_translate.worker", str(source), str(output)]
    return command + (["--pages", pages] if pages else [])


class Jobs:
    def __init__(self, settings: Settings, command=None):
        self.settings = settings
        self.root = settings.data_dir.resolve()
        self.command = command or worker_command
        self.records: dict[str, dict] = {}
        self.queue = asyncio.Queue()
        self.uploads = 0
        self.task = None
        self.lock_file = None

    async def start(self):
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.lock_file = (self.root / ".lock").open("a")
        try:
            fcntl.flock(self.lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            self.lock_file.close()
            raise RuntimeError("This data directory is already in use. Run with --workers 1.")
        for path in self.root.glob("*/status.json"):
            record = json.loads(path.read_text())
            if record["id"] != path.parent.name:
                raise RuntimeError("Invalid job metadata")
            self.records[record["id"]] = record
            if not record.get("source_sha256") and (path.parent / "input.pdf").is_file():
                record["source_sha256"] = await asyncio.to_thread(
                    file_digest, path.parent / "input.pdf"
                )
                # Jobs from the initial service used its default Luna model.
                record.setdefault("translation_model", "gpt-6-luna")
                self._save(record)
            if record["status"] not in TERMINAL:
                self.update(
                    record["id"],
                    status="failed",
                    stage="interrupted",
                    error="Server restarted before translation completed. Submit again.",
                )
        # Only incomplete uploads lack status.json; they are never resumed or billed.
        for path in self.root.glob("upload-*"):
            shutil.rmtree(path)
        self.task = asyncio.create_task(self.consume())

    async def close(self):
        if self.task:
            self.task.cancel()
            with suppress(asyncio.CancelledError):
                await self.task
        for record in list(self.records.values()):
            if record["status"] not in TERMINAL:
                self.update(
                    record["id"],
                    status="failed",
                    stage="interrupted",
                    error="Server stopped before translation completed. Submit again.",
                )
        if self.lock_file:
            self.lock_file.close()

    def reserve_upload(self):
        pending = sum(r["status"] not in TERMINAL for r in self.records.values())
        if pending + self.uploads >= self.settings.max_pending_jobs:
            return None
        path = self.root / ("upload-" + uuid4().hex)
        path.mkdir(mode=0o700)
        self.uploads += 1
        return path

    def cached(self, digest: str, pages: str | None = None):
        model = os.getenv("PAPER_TRANSLATE_CODEX_MODEL", "gpt-6-luna")
        for record in reversed(list(self.records.values())):
            if (
                record["status"] == "succeeded"
                and record.get("source_sha256") == digest
                and record.get("pages") == pages
                and record.get("translation_model", "gpt-6-luna") == model
                and (self.root / record["id"] / "output" / "translated.ko.pdf").is_file()
            ):
                return self.public(record)
        return None

    def create(self, upload: Path, pages: str | None, digest: str | None = None):
        digest = digest or file_digest(upload / "input.pdf")
        job_id = uuid4().hex
        upload.rename(self.root / job_id)
        timestamp = now()
        record = dict(
            id=job_id,
            status="queued",
            progress=0.0,
            stage="queued",
            pages=pages,
            created_at=timestamp,
            updated_at=timestamp,
            error=None,
            source_sha256=digest,
            translation_model=os.getenv("PAPER_TRANSLATE_CODEX_MODEL", "gpt-6-luna"),
        )
        self.records[job_id] = record
        try:
            self.update(job_id)
        except Exception:
            # A failed submission must neither reserve queue capacity nor leave
            # a nonqueued job behind. The request owns cleanup of this upload.
            del self.records[job_id]
            (self.root / job_id).rename(upload)
            raise
        self.queue.put_nowait(job_id)
        return self.public(record)

    def update(self, job_id, **fields):
        record = self.records[job_id]
        record.update(fields, updated_at=now())
        self._save(record)

    def _save(self, record):
        target = self.root / record["id"] / "status.json"
        temp = target.with_suffix(".tmp")
        temp.write_text(json.dumps(record, ensure_ascii=False))
        temp.replace(target)

    @staticmethod
    def public(record):
        job_id = record["id"]
        return {
            **record,
            "links": {
                "self": f"/v1/translations/{job_id}",
                "pdf": f"/v1/translations/{job_id}/pdf",
            },
        }

    async def consume(self):
        while True:
            job_id = await self.queue.get()
            try:
                await self.run(job_id)
            except asyncio.CancelledError:
                raise
            except Exception:
                # Persistence can itself fail (for example on a full disk).
                # Keep a terminal in-memory record and continue serving the
                # queue even when recording the original failure is impossible.
                failure = dict(
                    status="failed",
                    stage="storage_error",
                    error="Job storage failed. Check available disk space and permissions.",
                )
                with suppress(Exception):
                    self.update(job_id, **failure)
                self.records[job_id].update(failure, updated_at=now())
            finally:
                self.queue.task_done()

    async def run(self, job_id):
        directory = self.root / job_id
        output = directory / "output"
        process = None
        done = False
        try:
            output.mkdir(exist_ok=True)
            self.update(job_id, status="running", stage="starting")
            process = await asyncio.create_subprocess_exec(
                *self.command(directory / "input.pdf", output, self.records[job_id]["pages"]),
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
                start_new_session=True,
                limit=1024 * 1024,
            )
            async with asyncio.timeout(self.settings.job_timeout):
                async for line in process.stdout:
                    try:
                        event = json.loads(line)
                    except (ValueError, UnicodeDecodeError):
                        continue  # Third-party progress logs are not part of our protocol.
                    if not isinstance(event, dict):
                        continue
                    if event.get("type") == "progress":
                        progress = event.get("progress", 0)
                        if isinstance(progress, (int, float)) and math.isfinite(progress):
                            progress = max(self.records[job_id]["progress"], min(0.99, progress))
                            self.update(
                                job_id,
                                progress=progress,
                                stage=str(event.get("stage", "translating"))[:100],
                            )
                    elif event.get("type") == "done":
                        done = True
                code = await process.wait()
            result = output / "translated.ko.pdf"
            if code != 0 or not done or not result.is_file():
                raise RuntimeError("Translation worker failed")
            # A success event alone does not make a valid downloadable artifact.
            await asyncio.to_thread(validate_result, directory / "input.pdf", result)
            self.update(job_id, status="succeeded", progress=1.0, stage="complete")
        except asyncio.CancelledError:
            raise
        except TimeoutError:
            self.update(
                job_id,
                status="failed",
                stage="timeout",
                error="Translation exceeded the configured time limit.",
            )
        except Exception:
            self.update(
                job_id,
                status="failed",
                stage="error",
                error="Translation failed. Check Codex login, model access, engine assets, and PDF support.",
            )
        finally:
            if process is not None:
                # Also terminate descendants left behind by a failed worker.
                with suppress(ProcessLookupError):
                    os.killpg(process.pid, signal.SIGKILL)
                # Drain the pipe as well as reaping the child. wait() alone can
                # hang with a full stdout buffer on some asyncio transports.
                with suppress(TimeoutError):
                    await asyncio.wait_for(process.communicate(), timeout=5)


def validate_result(source: Path, result: Path):
    import pymupdf

    with pymupdf.open(source) as original, pymupdf.open(result) as translated:
        if (
            not translated.is_pdf
            or translated.needs_pass
            or translated.page_count != original.page_count
        ):
            raise ValueError("Output page count does not match source")
        for before, after in zip(original, translated):
            if any(abs(a - b) > 1 for a, b in zip(before.rect, after.rect)):
                raise ValueError("Output page size does not match source")
