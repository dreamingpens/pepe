import math
import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Settings:
    data_dir: Path = Path("data")
    api_token: str = ""
    max_upload_bytes: int = 50 * 1024 * 1024
    max_pages: int = 200
    max_pending_jobs: int = 4
    job_timeout: float = 7200
    upload_timeout: float = 120

    @classmethod
    def from_env(cls):
        settings = cls(
            data_dir=Path(os.getenv("PAPER_DATA_DIR", "data")).resolve(),
            api_token=os.getenv("PAPER_API_TOKEN", ""),
            max_upload_bytes=int(os.getenv("PAPER_MAX_UPLOAD_MB", "50")) * 1024 * 1024,
            max_pages=int(os.getenv("PAPER_MAX_PAGES", "200")),
            max_pending_jobs=int(os.getenv("PAPER_MAX_PENDING_JOBS", "4")),
            job_timeout=float(os.getenv("PAPER_JOB_TIMEOUT", "7200")),
            upload_timeout=float(os.getenv("PAPER_UPLOAD_TIMEOUT", "120")),
        )
        if (
            min(
                settings.max_upload_bytes,
                settings.max_pages,
                settings.max_pending_jobs,
                settings.job_timeout,
                settings.upload_timeout,
            )
            <= 0
            or not math.isfinite(settings.job_timeout)
            or not math.isfinite(settings.upload_timeout)
        ):
            raise ValueError("Service limits must be positive")
        return settings
