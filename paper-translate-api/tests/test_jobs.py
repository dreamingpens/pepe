import asyncio
import os
import sys
from pathlib import Path

import pytest

from paper_translate.config import Settings
from paper_translate.jobs import Jobs


def enqueue(jobs):
    upload = jobs.reserve_upload()
    (upload / "input.pdf").write_bytes(b"test document")
    record = jobs.create(upload, None)
    jobs.uploads -= 1
    return record["id"]


def test_failed_upload_directory_does_not_leak_capacity(tmp_path, monkeypatch):
    jobs = Jobs(Settings(data_dir=tmp_path))
    mkdir = Path.mkdir

    def fail_upload(path, *args, **kwargs):
        if path.name.startswith("upload-"):
            raise OSError("disk full")
        return mkdir(path, *args, **kwargs)

    monkeypatch.setattr(Path, "mkdir", fail_upload)
    with pytest.raises(OSError, match="disk full"):
        jobs.reserve_upload()
    assert jobs.uploads == 0


def test_failed_submission_restores_upload_for_request_cleanup(tmp_path, monkeypatch):
    jobs = Jobs(Settings(data_dir=tmp_path))
    upload = jobs.reserve_upload()
    (upload / "input.pdf").write_bytes(b"source")

    def fail_update(*args, **kwargs):
        raise OSError("disk full")

    monkeypatch.setattr(jobs, "update", fail_update)
    with pytest.raises(OSError, match="disk full"):
        jobs.create(upload, None)
    assert jobs.records == {}
    assert jobs.queue.empty()
    assert (upload / "input.pdf").read_bytes() == b"source"


@pytest.mark.parametrize("failure", ["directory", "persistence"])
def test_failed_job_preparation_does_not_stop_next_job(tmp_path, monkeypatch, failure):
    monkeypatch.setattr("paper_translate.jobs.validate_result", lambda *args: None)
    script = tmp_path / "worker.py"
    script.write_text(
        "from pathlib import Path\n"
        "import sys\n"
        "(Path(sys.argv[1]) / 'translated.ko.pdf').write_bytes(b'output')\n"
        'print(\'{"type": "done"}\', flush=True)\n'
    )

    async def scenario():
        jobs = Jobs(
            Settings(data_dir=tmp_path / "data"),
            command=lambda source, output, pages: [sys.executable, str(script), str(output)],
        )
        await jobs.start()
        try:
            first = enqueue(jobs)
            second = enqueue(jobs)
            if failure == "directory":
                (jobs.root / first / "output").write_text("blocks mkdir")
            else:
                update = jobs.update

                def fail_update(job_id, **fields):
                    if job_id == first:
                        raise OSError("disk failure")
                    update(job_id, **fields)

                monkeypatch.setattr(jobs, "update", fail_update)
            await asyncio.wait_for(jobs.queue.join(), timeout=5)
            assert jobs.records[first]["status"] == "failed"
            assert jobs.records[second]["status"] == "succeeded"
            assert not jobs.task.done()
        finally:
            await jobs.close()

    asyncio.run(scenario())


def test_noisy_worker_times_out_and_is_reaped(tmp_path):
    pid_path = tmp_path / "worker.pid"
    script = tmp_path / "noisy_worker.py"
    script.write_text(
        "from pathlib import Path\n"
        "import os, sys\n"
        "Path(sys.argv[1]).write_text(str(os.getpid()))\n"
        "while True:\n"
        "    sys.stdout.write('progress noise\\n' * 10000)\n"
        "    sys.stdout.flush()\n"
    )

    async def scenario():
        jobs = Jobs(
            Settings(data_dir=tmp_path / "data", job_timeout=0.4),
            command=lambda *args: [sys.executable, str(script), str(pid_path)],
        )
        await jobs.start()
        try:
            job_id = enqueue(jobs)
            await asyncio.wait_for(jobs.queue.join(), timeout=7)
            assert jobs.records[job_id]["status"] == "failed"
            assert jobs.records[job_id]["stage"] == "timeout"
            assert not jobs.task.done()
            assert pid_path.exists(), "worker must run before timeout"
            with pytest.raises(ProcessLookupError):
                os.kill(int(pid_path.read_text()), 0)
        finally:
            await jobs.close()

    asyncio.run(scenario())
