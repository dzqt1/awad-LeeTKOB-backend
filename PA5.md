# PA#5 — Final Build, Running and Observed

## 1. Public Deployment & Version

- **Frontend Public HTTPS URL:** `https://my-repository-awad.vercel.app/`
- **Backend Repository:** `https://github.com/dzqt1/awad-LeeTKOB-backend`
- **Version Endpoint:** `/version` (also exposed at `/api/v1/version`)
- **Health Endpoint:** `/health`
- **Marking Accounts:** Stored in `ACCESS.md` inside the submission zip only (`ACCESS.md` is listed in `.gitignore` and never committed; see [`ACCESS.md.example`](ACCESS.md.example)).

### Where Configuration Lives

| Environment | Configuration Location | Notes |
| --- | --- | --- |
| Local development | `.env` (copied from [`.env.example`](.env.example)) | Ignored by Git; `MODEL_OFF=1` by default for offline runs |
| CI / GitHub Actions | GitHub Actions Repository Secrets (`GEMINI_API_KEY`) | Unit/contract tests run with deterministic fakes and no real model calls |
| Production host | Host `.env` / platform secret store (never committed) | Sets `DATABASE_URL`, `REDIS_URL`, `JWT_ACCESS_TOKEN`, `JWT_REFRESH_TOKEN`, `GEMINI_API_KEY`, `MODEL_OFF=0`, `OBSERVER_USERNAME`, `OBSERVER_PASSWORD`, `SLO_JUDGE_LATENCY_MS`, `ALERT_WEBHOOK_URL`, `GIT_COMMIT`, `GIT_TAG=pa5` |

### How to Deploy

1. Build the C++ sandbox image on the host (sandbox minimums per `FAQ-05` stay enabled):
   ```bash
   docker build -f Dockerfile.judge -t leetkob-cpp-sandbox:local .
   ```
2. Export the exact release commit and bring up the stack:
   ```bash
   export GIT_COMMIT=$(git rev-parse HEAD)
   export GIT_TAG=pa5
   docker compose -f docker-compose.prod.yaml up -d --build
   ```
3. Run database migrations (and seed marking accounts if bootstrapping a fresh DB):
   ```bash
   docker compose -f docker-compose.prod.yaml exec api bun run db:migrate
   ```
4. Place an HTTPS reverse proxy (e.g., Caddy, Nginx + Certbot, or platform-managed TLS on Fly.io / Railway / Render) in front of port `3000`, and verify `curl -sS https://<your-public-domain>/version`.

### How to Roll Back to the Previous Release

1. Check out the previous known-good Git tag or commit (e.g., `pa4` or the prior release SHA):
   ```bash
   git fetch --tags
   git checkout <previous-tag-or-sha>
   export GIT_COMMIT=$(git rev-parse HEAD)
   export GIT_TAG=<previous-tag>
   ```
2. Rebuild and restart `api` and `worker` containers without dropping Postgres/Redis volumes:
   ```bash
   docker compose -f docker-compose.prod.yaml up -d --build api worker
   ```
3. Confirm the rolled-back commit hash at `GET /version` and verify `/health` returns `200 OK`.

---

## 2. Product Decisions (FAQ Citations)

Our implementation of publishing, appeals, and real-time results follows [`FAQ.md`](FAQ.md):

- **`FAQ-01`** — Role ownership: TAs only manage labs/queues/appeals for their assigned classes; students only view and appeal their own submissions (attempting to appeal another student's submission returns `404 not-found`).
- **`FAQ-02`** — Real-time judging: every submission is judged immediately; students watch live status transitions (`queued` → `running` → `finished`) via SSE (`GET /submissions/:submissionId/events`) without reloading, seeing overall and per-test verdicts but never hidden test I/O.
- **`FAQ-06`** — Review transparency: the submission page shows all constraints, deductions, and the review notice explaining hard rules, sanitized model review, and TA approval before publishing.
- **`FAQ-08`** — Pre-publish hiding: students cannot see constraint-review proposals or deductions before Publish; after Publish (`GET /labs/:labId/grade`), confirmed deductions and evidence are visible.
- **`FAQ-09` & `FAQ-10`** — Review queue & Publish gate: every `violation`, every `unsure` (with explicit reason), and a server-seeded random `ceil(10%)` sample of `pass` verdicts must be decided by a TA before `POST /labs/:labId/publish` succeeds.
- **`FAQ-11` & `FAQ-12`** — Score formula & Publish: score is `max(0, 10 - sum(active deductions))`; Publish is idempotent and requires deadline passed + zero pending required reviews.
- **`FAQ-13`** — Appeals: students may appeal each confirmed deduction once after Publish, within `publishedAt + 7 days` inclusive, with a non-empty explanation. Attempting to appeal before Publish fails with `409 results-not-published`. Accepted appeals deactivate the deduction, recalculate `grades.score`, and record `grade_adjustments` + `audit_events` (who, when, why). Rejected appeals keep the TA's reason visible to the student.
- **`FAQ-14`** — No reopening rejected appeals: each deduction may be appealed once; once a TA decides (`accepted` or `rejected`), attempting to reopen or re-decide returns `409 conflict`.

---

## 3. Observability: Logs, Metrics, Traces, SLO & Alert

- **Read-Only Observability Dashboard (Logs, Metrics, Traces & Alerts):** `<https://your-public-domain>/ops` *(HTTP Basic Auth credentials in `ACCESS.md`)*
- **Prometheus Metrics Endpoint:** `<https://your-public-domain>/metrics`
- **Structured Logs:** JSON lines with `{ level, time, service, id, submissionId, traceId, msg, attrs }`, searchable by one `submissionId` at `/ops` or `GET /ops/api/logs?id=<submissionId>`. API keys, bearer tokens, raw prompts, and student identity fields are redacted in [`src/modules/observability/logger.ts`](src/modules/observability/logger.ts).
- **Distributed Traces:** Propagated from `leetkob-api` (`http.post_submission`) across the Postgres outbox / BullMQ queue (`queue.dispatch`) into `leetkob-worker` (`worker.judge_submission` → `sandbox.judge` → `review.hard_rules` → `review.model_call` [recording `model`, `inputTokens`, `outputTokens`, `costMicros`] → `db.store_verdict`), viewable by `submissionId` at `/ops` or `GET /ops/api/traces/:submissionId`.
- **Dashboard Metrics:** Request rate & 4xx/5xx errors, queue depth & oldest queued job age, judge latency (`p50`/`p95`/`max`), model calls (count, avg/p95 latency, errors, timeouts), `unsure` share %, and model spend vs. per-lab `$1.00` cap.

### Service Level Objective (SLO) & Alert

- **SLO:** **95% of submitted solutions reach a final judge result within 60 seconds** (`SLO_JUDGE_LATENCY_MS=60000`, target `95%`).
- **Alert (`JudgeLatencySLOBreach`):** Evaluated in [`src/modules/observability/telemetry.ts`](src/modules/observability/telemetry.ts) on every completed judge job. When a submission exceeds `SLO_JUDGE_LATENCY_MS`, the worker records an alert event in Redis/memory (`GET /ops/api/alerts`), writes a matching `warn` structured log (`SLO alert fired: JudgeLatencySLOBreach`), and optionally POSTs to `ALERT_WEBHOOK_URL`.
- **Verification / Fired Alert Evidence:** *(After deploying, trigger one controlled alert—e.g. by temporarily setting `SLO_JUDGE_LATENCY_MS=50` on a test submission or during the 80-submission load burst—and record the alert timestamp and matching log ID here.)*

---

## 4. Load Test (`80` Submissions Within `10` Seconds)

- **Load Script & Container:** [`load/load-test.ts`](load/load-test.ts) and [`load/Dockerfile`](load/Dockerfile)
- **Results & Saturation Report:** [`load/RESULT.md`](load/RESULT.md)
- **Exact Command (runs in a network-only container with no mounts):**
  ```bash
  docker build -t leetkob-load load/
  docker run --rm \
    -e BASE_URL="https://<your-public-url>" \
    -e ADMIN_EMAIL="<admin-email>" \
    -e ADMIN_PASSWORD="<admin-password>" \
    -e TA_EMAIL="<ta-email>" \
    -e TA_PASSWORD="<ta-password>" \
    -e OBSERVER_USERNAME="<observer-user>" \
    -e OBSERVER_PASSWORD="<observer-pass>" \
    leetkob-load
  ```

---

## 5. Incident Post-Mortem

- **Post-Mortem Document:** [`docs/postmortem/2026-12-02-model-evidence-line-misalignment.md`](docs/postmortem/2026-12-02-model-evidence-line-misalignment.md)

---

## 6. Walkthrough Recording

- **Unlisted Video Link (≤ 10 min, recorded on the public URL after tagging `pa5`):** `<https://youtu.be/your-unlisted-video-link>`
