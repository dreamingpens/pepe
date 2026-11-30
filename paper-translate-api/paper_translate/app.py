import asyncio
import hashlib
import hmac
import re
import shutil
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse

from .config import Settings
from .jobs import TERMINAL, Jobs


def inspect_pdf(path: Path, pages: str | None, max_pages: int):
    import pymupdf

    try:
        with pymupdf.open(path) as pdf:
            if not pdf.is_pdf or pdf.needs_pass or pdf.page_count < 1:
                raise ValueError("Use an unlocked PDF containing text.")
            if pdf.page_count > max_pages:
                raise ValueError(f"PDF exceeds the {max_pages}-page limit.")
            selected = set(range(pdf.page_count))
            if pages:
                selected = set()
                if not re.fullmatch(r"[1-9]\d*(?:-[1-9]\d*)?(?:,[1-9]\d*(?:-[1-9]\d*)?)*", pages):
                    raise ValueError("pages must look like 1-3,5 (one-based).")
                for part in pages.split(","):
                    ends = [int(value) for value in part.split("-")]
                    start, end = ends[0], ends[-1]
                    if start > end or end > pdf.page_count:
                        raise ValueError("Page range falls outside the PDF or is reversed.")
                    selected.update(range(start - 1, end))
            if any(not pdf[index].get_text().strip() for index in selected):
                raise ValueError(
                    "Selected pages must contain selectable text; scans/blank pages are unsupported."
                )
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError("Cannot read this PDF. Upload a valid, unlocked PDF.") from exc


def create_app(settings: Settings | None = None, worker_command=None):
    settings = settings or Settings.from_env()
    jobs = Jobs(settings, command=worker_command)

    @asynccontextmanager
    async def lifespan(app):
        try:
            await jobs.start()
            yield
        finally:
            await jobs.close()

    app = FastAPI(
        title="Korean Paper PDF API",
        version="0.1.0",
        lifespan=lifespan,
        description="PDF layout translation using your local Codex login. Upload raw PDF bytes; poll the job; download the Korean PDF.",
    )
    app.state.jobs = jobs

    def authorize(request: Request):
        if settings.api_token:
            expected = f"Bearer {settings.api_token}".encode()
            actual = request.headers.get("authorization", "").encode()
            if not hmac.compare_digest(actual, expected):
                raise HTTPException(
                    401, "A valid Bearer token is required.", headers={"WWW-Authenticate": "Bearer"}
                )

    def find(job_id):
        # Lookup only, never use untrusted IDs as filesystem paths.
        record = jobs.records.get(job_id)
        if record is None:
            raise HTTPException(404, "Translation not found.")
        return record

    @app.get("/healthz")
    async def health():
        return {
            "status": "ok",
            "engine": "babeldoc",
            "translator": "codex",
            "target_language": "ko",
        }

    @app.post(
        "/v1/translations",
        status_code=202,
        dependencies=[Depends(authorize)],
        openapi_extra={
            "requestBody": {
                "required": True,
                "content": {"application/pdf": {"schema": {"type": "string", "format": "binary"}}},
            }
        },
    )
    async def create(
        request: Request, pages: str | None = Query(None, max_length=200), refresh: bool = False
    ):
        if request.headers.get("content-type", "").split(";")[0].lower() not in {
            "application/pdf",
            "application/octet-stream",
        }:
            raise HTTPException(415, "Send raw PDF bytes with Content-Type: application/pdf.")
        length = request.headers.get("content-length")
        if length:
            try:
                size = int(length)
            except ValueError:
                raise HTTPException(400, "Invalid Content-Length.")
            if size > settings.max_upload_bytes:
                raise HTTPException(413, "PDF exceeds the upload size limit.")
        upload = jobs.reserve_upload()
        if upload is None:
            raise HTTPException(
                429, "Translation queue is full. Try again later.", headers={"Retry-After": "30"}
            )
        try:
            size = 0
            digest = hashlib.sha256()
            path = upload / "input.pdf"
            try:
                async with asyncio.timeout(settings.upload_timeout):
                    with path.open("wb") as stream:
                        async for chunk in request.stream():
                            size += len(chunk)
                            if size > settings.max_upload_bytes:
                                raise HTTPException(413, "PDF exceeds the upload size limit.")
                            stream.write(chunk)
                            digest.update(chunk)
            except TimeoutError:
                raise HTTPException(408, "PDF upload timed out.")
            if size == 0:
                raise HTTPException(422, "PDF is empty.")
            try:
                await asyncio.to_thread(inspect_pdf, path, pages, settings.max_pages)
            except ValueError as exc:
                raise HTTPException(422, str(exc))
            record = None if refresh else jobs.cached(digest.hexdigest(), pages)
            if record is None:
                record = jobs.create(upload, pages, digest.hexdigest())
            return JSONResponse(
                record, status_code=202, headers={"Location": record["links"]["self"]}
            )
        finally:
            jobs.uploads -= 1
            if upload.exists():
                shutil.rmtree(upload)

    @app.get("/v1/translations/cached", dependencies=[Depends(authorize)])
    async def cached(sha256: str = Query(..., pattern=r"^[a-f0-9]{64}$")):
        record = jobs.cached(sha256)
        if record is None:
            raise HTTPException(404, "No completed translation for this PDF.")
        return record

    @app.get("/v1/translations/{job_id}", dependencies=[Depends(authorize)])
    async def status(job_id: str):
        return jobs.public(find(job_id))

    @app.get("/v1/translations/{job_id}/pdf", dependencies=[Depends(authorize)])
    async def download(job_id: str):
        record = find(job_id)
        if record["status"] != "succeeded":
            raise HTTPException(409, "Translation has not succeeded yet.")
        path = jobs.root / job_id / "output" / "translated.ko.pdf"
        if not path.is_file():
            raise HTTPException(410, "Translated PDF is no longer available.")
        return FileResponse(path, media_type="application/pdf", filename="paper.ko.pdf")

    @app.delete("/v1/translations/{job_id}", status_code=204, dependencies=[Depends(authorize)])
    async def delete(job_id: str):
        if find(job_id)["status"] not in TERMINAL:
            raise HTTPException(409, "Wait for the active job to finish before deleting it.")
        shutil.rmtree(jobs.root / job_id)
        del jobs.records[job_id]

    return app


app = create_app()
