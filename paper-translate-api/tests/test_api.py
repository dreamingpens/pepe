import asyncio
import hashlib
import json
import sys
import time
from dataclasses import replace

import httpx
import pymupdf
import pytest
from fastapi.testclient import TestClient

from paper_translate.app import create_app
from paper_translate.config import Settings


@pytest.fixture
def paper():
    with pymupdf.open() as document:
        for number in range(2):
            page = document.new_page(width=595, height=842)
            page.insert_text((72, 72), f"Research paper page {number + 1}.")
        return document.tobytes()


@pytest.fixture
def settings(tmp_path):
    return Settings(data_dir=tmp_path / "jobs", job_timeout=5)


@pytest.fixture
def worker(tmp_path):
    script = tmp_path / "fake_worker.py"
    script.write_text("""
import json
from pathlib import Path
import shutil
import sys
import time

source, output, mode = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
print(json.dumps({'type': 'progress', 'progress': .3, 'stage': 'translating'}), flush=True)
if mode == 'slow':
    time.sleep(30)
if mode == 'failure':
    print('private-account-secret', file=sys.stderr)
    sys.exit(2)
if mode == 'invalid':
    (output / 'translated.ko.pdf').write_bytes(b'not a PDF')
elif mode != 'missing':
    shutil.copyfile(source, output / 'translated.ko.pdf')
print(json.dumps({'type': 'done'}), flush=True)
""")

    def command(mode="success"):
        return lambda source, output, pages: [
            sys.executable,
            str(script),
            str(source),
            str(output),
            mode,
        ]

    return command


def upload(client, paper, **kwargs):
    return client.post(
        "/v1/translations", content=paper, headers={"Content-Type": "application/pdf"}, **kwargs
    )


def wait_terminal(client, job_id):
    deadline = time.monotonic() + 6
    while time.monotonic() < deadline:
        result = client.get(f"/v1/translations/{job_id}")
        assert result.status_code == 200
        record = result.json()
        if record["status"] in {"succeeded", "failed"}:
            return record
        time.sleep(0.02)
    pytest.fail("Translation did not finish before test deadline")


def test_upload_download_restart_and_delete(settings, worker, paper):
    with TestClient(create_app(settings, worker())) as client:
        response = upload(client, paper, params={"pages": "1"})
        assert response.status_code == 202
        created = response.json()
        job_id = created["id"]
        assert created["status"] == "queued"
        assert created["pages"] == "1"
        assert response.headers["location"] == created["links"]["self"]
        record = wait_terminal(client, job_id)
        assert record["status"] == "succeeded"
        assert record["progress"] == 1
        assert record["error"] is None
        download = client.get(record["links"]["pdf"])
        assert download.status_code == 200
        assert download.headers["content-type"] == "application/pdf"
        assert download.content == paper
        assert (settings.data_dir / job_id / "input.pdf").read_bytes() == paper

    with TestClient(create_app(settings, worker())) as client:
        assert client.get(f"/v1/translations/{job_id}").json()["status"] == "succeeded"
        assert client.get(f"/v1/translations/{job_id}/pdf").content == paper
        assert client.delete(f"/v1/translations/{job_id}").status_code == 204
        assert client.get(f"/v1/translations/{job_id}").status_code == 404
        assert not (settings.data_dir / job_id).exists()


def test_completed_pdf_cache_reuses_full_job_and_survives_restart(settings, worker, paper):
    digest = hashlib.sha256(paper).hexdigest()
    with TestClient(create_app(settings, worker())) as client:
        assert client.get("/v1/translations/cached", params={"sha256": digest}).status_code == 404
        first = upload(client, paper).json()
        completed = wait_terminal(client, first["id"])
        reused = upload(client, paper).json()
        assert reused["id"] == first["id"]
        assert reused["updated_at"] == completed["updated_at"]
        assert reused["source_sha256"] == digest
        assert (
            client.get("/v1/translations/cached", params={"sha256": digest}).json()["id"]
            == first["id"]
        )
    with TestClient(create_app(settings, worker())) as client:
        assert (
            client.get("/v1/translations/cached", params={"sha256": digest}).json()["id"]
            == first["id"]
        )
        partial = upload(client, paper, params={"pages": "1"}).json()
        assert partial["id"] != first["id"]
        wait_terminal(client, partial["id"])
        refreshed = upload(client, paper, params={"refresh": "true"}).json()
        assert refreshed["id"] != first["id"]
        wait_terminal(client, refreshed["id"])


def test_cache_migrates_legacy_jobs_without_changing_completion_time(settings, worker, paper):
    with TestClient(create_app(settings, worker())) as client:
        job_id = upload(client, paper).json()["id"]
        record = wait_terminal(client, job_id)
    status_path = settings.data_dir / job_id / "status.json"
    legacy = json.loads(status_path.read_text())
    del legacy["source_sha256"]
    del legacy["translation_model"]
    status_path.write_text(json.dumps(legacy))
    with TestClient(create_app(settings, worker())) as client:
        cached = client.get(
            "/v1/translations/cached", params={"sha256": hashlib.sha256(paper).hexdigest()}
        )
        assert cached.status_code == 200
        assert cached.json()["updated_at"] == record["updated_at"]
        (settings.data_dir / job_id / "output" / "translated.ko.pdf").unlink()
        assert (
            client.get(
                "/v1/translations/cached", params={"sha256": hashlib.sha256(paper).hexdigest()}
            ).status_code
            == 404
        )


def test_cache_lookup_requires_auth(settings, worker, paper):
    with TestClient(create_app(replace(settings, api_token="secret"), worker())) as client:
        assert (
            client.get(
                "/v1/translations/cached", params={"sha256": hashlib.sha256(paper).hexdigest()}
            ).status_code
            == 401
        )


def test_bearer_auth_protects_jobs(settings, worker, paper):
    settings = replace(settings, api_token="test-token")
    with TestClient(create_app(settings, worker())) as client:
        assert client.get("/healthz").status_code == 200
        assert upload(client, paper).status_code == 401
        client.headers["Authorization"] = "Bearer wrong"
        assert upload(client, paper).status_code == 401
        client.headers["Authorization"] = "Bearer test-token"
        response = upload(client, paper)
        assert response.status_code == 202
        job_id = response.json()["id"]
        assert wait_terminal(client, job_id)["status"] == "succeeded"
        del client.headers["Authorization"]
        for method, path in [
            ("get", f"/v1/translations/{job_id}"),
            ("get", f"/v1/translations/{job_id}/pdf"),
            ("delete", f"/v1/translations/{job_id}"),
        ]:
            assert getattr(client, method)(path).status_code == 401


@pytest.mark.parametrize("pages", ["0", "3", "2-1", "1-3", "1,,2", "-1", "1;2"])
def test_rejects_invalid_page_ranges_without_enqueuing(settings, worker, paper, pages):
    app = create_app(settings, worker())
    with TestClient(app) as client:
        response = upload(client, paper, params={"pages": pages})
        assert response.status_code == 422
        assert not app.state.jobs.records
        assert app.state.jobs.uploads == 0
        assert not list(settings.data_dir.glob("upload-*"))


def test_rejects_bad_file_media_type_and_empty_body(settings, worker):
    app = create_app(settings, worker())
    with TestClient(app) as client:
        assert upload(client, b"").status_code == 422
        assert upload(client, b"not a pdf").status_code == 422
        assert (
            client.post(
                "/v1/translations", content=b"abc", headers={"Content-Type": "text/plain"}
            ).status_code
            == 415
        )
        assert not app.state.jobs.records
        assert not list(settings.data_dir.glob("upload-*"))


def test_rejects_oversized_body_with_and_without_content_length(settings, worker, paper):
    app = create_app(replace(settings, max_upload_bytes=50), worker())
    with TestClient(app) as client:
        assert upload(client, paper).status_code == 413
        assert upload(client, iter([paper[:50], paper[50:]])).status_code == 413
        assert not app.state.jobs.records
        assert app.state.jobs.uploads == 0


def test_rejects_too_many_pages_and_blank_pages(settings, worker, paper):
    with TestClient(create_app(replace(settings, max_pages=1), worker())) as client:
        assert upload(client, paper).status_code == 422
    with pymupdf.open() as document:
        document.new_page()
        blank = document.tobytes()
    with TestClient(create_app(settings, worker())) as client:
        assert upload(client, blank).status_code == 422


def test_queue_limit_and_active_job_guards(settings, worker, paper):
    app = create_app(replace(settings, max_pending_jobs=1), worker("slow"))
    with TestClient(app) as client:
        first = upload(client, paper)
        assert first.status_code == 202
        job_id = first.json()["id"]
        assert upload(client, paper).status_code == 429
        assert client.get(f"/v1/translations/{job_id}/pdf").status_code == 409
        assert client.delete(f"/v1/translations/{job_id}").status_code == 409

    with TestClient(create_app(settings, worker())) as client:
        record = client.get(f"/v1/translations/{job_id}").json()
        assert record["status"] == "failed"
        assert record["stage"] == "interrupted"


@pytest.mark.parametrize("mode", ["failure", "missing", "invalid"])
def test_failed_worker_never_exposes_download_or_private_logs(settings, worker, paper, mode):
    with TestClient(create_app(settings, worker(mode))) as client:
        job_id = upload(client, paper).json()["id"]
        record = wait_terminal(client, job_id)
        assert record["status"] == "failed"
        assert "private-account-secret" not in json.dumps(record)
        assert client.get(f"/v1/translations/{job_id}/pdf").status_code == 409


def test_timeout_fails_job_and_releases_queue(settings, worker, paper):
    app = create_app(replace(settings, job_timeout=0.05, max_pending_jobs=1), worker("slow"))
    with TestClient(app) as client:
        job_id = upload(client, paper).json()["id"]
        record = wait_terminal(client, job_id)
        assert record["status"] == "failed"
        assert record["stage"] == "timeout"
        assert upload(client, paper).status_code == 202


def test_startup_marks_crashed_job_failed_without_requeue(settings, worker, paper):
    job_id = "previous-job"
    directory = settings.data_dir / job_id
    directory.mkdir(parents=True)
    (directory / "input.pdf").write_bytes(paper)
    (directory / "status.json").write_text(
        json.dumps(
            {
                "id": job_id,
                "status": "running",
                "progress": 0.4,
                "stage": "translating",
                "pages": None,
                "created_at": "2026-01-01T00:00:00+00:00",
                "updated_at": "2026-01-01T00:00:00+00:00",
                "error": None,
            }
        )
    )
    stale = settings.data_dir / "upload-incomplete"
    stale.mkdir()
    (stale / "input.pdf").write_bytes(b"partial")
    with TestClient(create_app(settings, worker())) as client:
        record = client.get(f"/v1/translations/{job_id}").json()
        assert record["status"] == "failed"
        assert record["stage"] == "interrupted"
        assert not (directory / "output").exists()
        assert not stale.exists()


def test_same_data_directory_cannot_run_two_servers(settings, worker):
    with TestClient(create_app(settings, worker())):
        with pytest.raises(RuntimeError, match="already in use"):
            with TestClient(create_app(settings, worker())):
                pass


def test_slow_upload_times_out_and_releases_capacity(settings, worker, paper):
    app = create_app(replace(settings, upload_timeout=0.02, max_pending_jobs=1), worker())

    async def scenario():
        async def slow_body():
            yield paper[:20]
            await asyncio.sleep(0.2)
            yield paper[20:]

        async with app.router.lifespan_context(app):
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://testserver"
            ) as client:
                response = await client.post(
                    "/v1/translations",
                    content=slow_body(),
                    headers={"Content-Type": "application/pdf"},
                )
                assert response.status_code == 408
                assert app.state.jobs.uploads == 0
                assert not app.state.jobs.records
                assert not list(settings.data_dir.glob("upload-*"))
                retry = await client.post(
                    "/v1/translations",
                    content=paper,
                    headers={"Content-Type": "application/pdf"},
                )
                assert retry.status_code == 202

    asyncio.run(scenario())
