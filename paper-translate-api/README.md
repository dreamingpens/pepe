# 논문 한국어 PDF API

PDF를 업로드하면 원래의 단 구성, 수식, 그림 배치를 최대한 유지한 한국어 PDF를 만드는 독립 실행형 API입니다. Pepe 앱 실행이나 앱 데이터가 필요하지 않습니다. 번역은 같은 컴퓨터에 로그인된 Codex CLI를 사용하며, 별도 OpenAI API 키는 필요하지 않습니다.

Python/FastAPI가 업로드와 작업 상태를 관리하고, BabelDOC 0.7.1이 PDF 분석과 재조판을 수행합니다. 작업마다 별도 프로세스를 실행하고 PDF 작업은 한 번에 하나씩 처리합니다. 기본 번역 모델은 앱과 같은 `gpt-6-luna`입니다.

## 실행

macOS 또는 Linux, Python 3.11–3.13, [uv](https://docs.astral.sh/uv/), 설치 및 로그인된 Codex CLI가 필요합니다. 이 환경에서는 Codex CLI 0.169.0으로 검증했으며 `--ignore-user-config`, `--ignore-rules` 등을 지원하는 버전을 사용해야 합니다.

```sh
cd paper-translate-api
uv sync --locked
codex login status
# 로그인되어 있지 않을 때만 실행
codex login

uv run uvicorn paper_translate.app:app --host 127.0.0.1 --port 8090 --workers 1
```

API 문서는 <http://127.0.0.1:8090/docs>, 서버 상태는 <http://127.0.0.1:8090/healthz>에서 확인할 수 있습니다. 실제 번역은 Codex 로그인과 네트워크 연결이 필요하며 해당 계정의 사용량에 반영됩니다. 처음 실행하는 번역에서는 BabelDOC의 모델과 글꼴을 다운로드하므로 시간이 더 걸릴 수 있습니다.

설정을 바꾸려면 아래처럼 실행합니다. `uvicorn`이 `.env`를 자동으로 읽지는 않습니다.

```sh
cp .env.example .env
# .env에서 필요한 값 수정
uv run --env-file .env uvicorn paper_translate.app:app --host 127.0.0.1 --port 8090 --workers 1
```

서버는 `--workers 1`로 실행합니다. 같은 데이터 폴더를 사용하는 여러 서버 프로세스는 잠금으로 차단됩니다. 기본 주소는 이 컴퓨터에서만 접속 가능한 `127.0.0.1`입니다. 외부에 제공할 때는 `PAPER_API_TOKEN`을 설정하고 TLS와 접근 제한을 제공하는 프록시 뒤에 배치하세요. 하나의 토큰을 사용하는 개인용 서비스이며 사용자별 데이터 분리는 제공하지 않습니다.

## PDF 업로드 → 진행 조회 → 다운로드

업로드 본문은 PDF 바이트입니다. `multipart/form-data` 대신 `--data-binary`를 사용합니다.

```sh
curl --fail-with-body -X POST 'http://127.0.0.1:8090/v1/translations' \
  -H 'Content-Type: application/pdf' \
  --data-binary '@paper.pdf'
```

응답의 `id`로 진행 상황을 조회합니다. 번역 시작 요청은 `202 Accepted`를 반환합니다.

```sh
curl --fail-with-body 'http://127.0.0.1:8090/v1/translations/JOB_ID'
```

`status`는 `queued`, `running`, `succeeded`, `failed` 중 하나이며 `progress`는 0–1 범위입니다. `stage`는 현재 단계를 나타냅니다. `status`가 `succeeded`이면 PDF를 내려받습니다.

```sh
curl --fail-with-body \
  'http://127.0.0.1:8090/v1/translations/JOB_ID/pdf' \
  --output paper.ko.pdf
```

먼저 일부 페이지만 시험하려면 1부터 시작하는 페이지 번호를 지정합니다.
결과는 원래 페이지 수를 유지하며 지정하지 않은 페이지는 원문으로 남습니다.

```sh
curl --fail-with-body -X POST \
  'http://127.0.0.1:8090/v1/translations?pages=1-3,5' \
  -H 'Content-Type: application/pdf' \
  --data-binary '@paper.pdf'
```

`PAPER_API_TOKEN`을 설정한 경우 번역 API 요청에 `-H 'Authorization: Bearer YOUR_TOKEN'`을 추가합니다.

같은 PDF 바이트와 같은 페이지 선택으로 완료된 결과가 있으면 업로드 요청은 기존 작업을 반환합니다.
새로 번역하려면 `?refresh=true`를 지정합니다. 연결 앱은 `GET /v1/translations/cached?sha256=...`로
완료된 전체 문서 번역을 조회할 수 있습니다(없으면 `404`). 이 조회는 번역을 시작하지 않습니다.

| 경로 | 동작 |
| --- | --- |
| `GET /healthz` | 서버 상태 확인 |
| `POST /v1/translations` | PDF 업로드, 번역 작업 생성 |
| `GET /v1/translations/{id}` | 상태, 진행률, 오류 확인 |
| `GET /v1/translations/{id}/pdf` | 완료된 한국어 PDF 다운로드 |
| `DELETE /v1/translations/{id}` | 완료되거나 실패한 작업 및 저장 파일 삭제 |

완료 전 다운로드와 실행 중인 작업 삭제는 `409`를 반환합니다. 대기열이 가득 차면 새 요청은 `429`로 거절됩니다. 작업 상태와 파일은 `data/`에 저장되어 재시작 후에도 조회할 수 있습니다. 재시작 시 중단된 작업은 `failed`로 표시하며 자동으로 다시 번역하지 않습니다. 다시 요청하려면 원본을 재업로드하세요. 저장한 파일은 자동 만료되지 않으므로 필요 없어지면 삭제 API를 호출합니다.

업로드가 제한 시간 안에 끝나지 않으면 `408`, 크기 제한을 넘으면 `413`을 반환하며 미완료 업로드를 삭제합니다.

```sh
curl --fail-with-body -X DELETE \
  'http://127.0.0.1:8090/v1/translations/JOB_ID'
```

## 설정

| 환경변수 | 기본값 | 의미 |
| --- | --- | --- |
| `PAPER_DATA_DIR` | `data` | 원본 PDF, 작업 상태, 결과 저장 폴더 |
| `PAPER_API_TOKEN` | 비어 있음 | 번역 API의 공유 Bearer 토큰 |
| `PAPER_MAX_UPLOAD_MB` | `50` | PDF 업로드 크기 제한, MiB |
| `PAPER_MAX_PAGES` | `200` | 입력 PDF 페이지 수 제한 |
| `PAPER_MAX_PENDING_JOBS` | `4` | 동시에 접수할 미완료 작업 수 |
| `PAPER_JOB_TIMEOUT` | `7200` | 작업 전체 제한 시간, 초 |
| `PAPER_UPLOAD_TIMEOUT` | `120` | 업로드 본문 수신 제한 시간, 초 |
| `PAPER_TRANSLATE_CODEX_BIN` | `codex` | Codex 실행 파일 경로 |
| `PAPER_TRANSLATE_CODEX_MODEL` | `gpt-6-luna` | 사용할 Codex 모델 |
| `PAPER_TRANSLATE_CODEX_TIMEOUT_SECONDS` | `180` | 개별 Codex 호출 제한 시간, 초 |
| `PAPER_TRANSLATE_CODEX_CONCURRENCY` | `2` | 한 PDF 안에서 동시에 번역할 문단 수 |

## 보존 범위와 제한

- 텍스트를 추출할 수 있는 영어 논문 PDF를 대상으로 합니다. 스캔 이미지 PDF에는 OCR이 필요하며 이 API에서는 지원하지 않습니다. 암호화된 파일은 잠금을 해제한 사본을 사용하세요.
- 페이지 크기와 논문의 배치를 최대한 보존하지만 한국어 길이와 글꼴 차이 때문에 줄바꿈과 글자 크기가 달라질 수 있습니다. 모든 PDF의 픽셀 단위 일치를 보장하지 않습니다.
- 수식과 그림은 원래 형태를 유지하도록 처리합니다. 그림 이미지 안에 들어 있는 영문 글자는 그대로 남을 수 있습니다. 복잡한 표, 회전 텍스트, 특수 글꼴에서는 결과를 확인해야 합니다.
- 저자명·소속·이메일은 원문을 유지하도록 요청합니다. 첫 페이지에서 독립된 `Abstract` 제목 앞의 이메일 포함 저자 영역을 안전하게 식별할 수 있으면 원본 PDF의 글자와 배치를 복원합니다. 식별하기 어려운 형식에는 이 보정이 적용되지 않습니다.
- 번역된 문단은 Codex로 전송됩니다. 원본 및 결과 PDF는 지정한 데이터 폴더에 저장되고, BabelDOC 모델과 글꼴은 별도 로컬 캐시에 저장됩니다.
- 기본 테스트는 가짜 번역 프로세스로 API 흐름을 검증합니다. 번역의 의미 정확성과 임의의 논문 레이아웃 품질을 보장하는 테스트는 아닙니다.

## 검증

```sh
uv run pytest
uv run ruff check paper_translate tests
```

구현 시 자동 테스트 51개와 Ruff 검사를 통과했습니다. 실제 Codex 로그인으로
`Attention Is All You Need` 첫 페이지를 HTTP 업로드 → 번역 완료 → PDF 다운로드까지
실행하고, 원본 15페이지의 페이지 수·크기 유지와 첫 페이지의 한글 렌더링·저자 배치를 확인했습니다.
이 검증은 논문 전체의 번역 정확도나 모든 레이아웃을 보장하지 않습니다.

이 프로젝트는 [BabelDOC](https://github.com/funstory-ai/BabelDOC) 0.7.1을 의존성으로 사용합니다. BabelDOC의 라이선스는 AGPL-3.0이며 배포·서비스 제공 전에 해당 프로젝트의 [라이선스](https://github.com/funstory-ai/BabelDOC/blob/main/LICENSE)를 확인하세요. 다운로드한 모델과 글꼴에도 각 배포물의 라이선스가 적용됩니다.
