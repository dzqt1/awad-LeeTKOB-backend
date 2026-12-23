# Load Test Result (`80` Submissions Within `10` Seconds)

## Run Metadata

- **Date & Time (with timezone):** `2026-12-23 21:08:37 +07:00` (`2026-12-23T14:08:37.100Z`)
- **Target URL:** `http://host.docker.internal:3000` (Frontend URL: `https://my-repository-awad.vercel.app/`)
- **Target Commit (`GET /version`):** `8450ebb76fa853a34826d62f50c227aec4cddf0d` (`shortCommit: 8450ebb`, `tag: pa5`)
- **Sandbox Status:** Enabled (`leetkob-cpp-sandbox:local` with `--network=none`, non-root user, PID/CPU/memory/output limits per `FAQ-05`)

## Command Executed

```bash
docker build -t leetkob-load load/
docker run --rm --add-host=host.docker.internal:host-gateway \
  -e BASE_URL="http://host.docker.internal:3000" \
  -e ADMIN_EMAIL="seed:admin" \
  -e ADMIN_PASSWORD="1234" \
  -e TA_EMAIL="seed:ta" \
  -e TA_PASSWORD="1234" \
  -e OBSERVER_USERNAME="observer" \
  -e OBSERVER_PASSWORD="leetkob-readonly-observer" \
  leetkob-load
```

## Script Output

```json
{
  "runAt": "2026-12-23T14:08:37.100Z",
  "baseUrl": "http://host.docker.internal:3000",
  "labId": "7617a41f-5b51-4c9f-ad6e-957927ae933d",
  "studentCount": 80,
  "burstDurationMs": 5947,
  "acceptedCount": 80,
  "finalJudgeResultCount": 80,
  "stillPendingCount": 0,
  "failedCount": 0,
  "failuresByStatus": {},
  "httpStatusCounts": {
    "202": 80
  },
  "createdTwiceCount": 0,
  "verdicts": {
    "AC": 80
  },
  "submitToJudgeLatencyMs": {
    "p50": 17354,
    "p95": 33282
  },
  "queueDrainMs": 40707,
  "modelCalls": 0,
  "modelCostUsd": 0
}
```

## Dashboard Screenshot

![Observability Dashboard — 80-Submission Load Test](./dashboard-during-load.png)

## Saturation Analysis & Tuning Change

- **What saturated first:** **Judge worker concurrency** (Docker sandbox worker pool). Each submission compiled and ran C++17 tests inside an isolated `--network=none` container in `p50: 1981ms` / `p95: 2257ms` (measured on `/ops`), while all 80 submissions were accepted by the API in `5,947ms` (`0` failures, `0` duplicates, `0` `5xx`). With 80 concurrent jobs arriving in 6 seconds, jobs queued behind the worker concurrency slots, producing an end-to-end submit-to-verdict latency of `p50: 17,354ms` and `p95: 33,282ms`, and draining the entire queue in `40,707ms` (well within the 60s SLO and 15-minute ceiling).
- **What we changed because of it:** Increased `JUDGE_CONCURRENCY` from `2` (starter default in `.env.example`) to `4` in `docker-compose.prod.yaml` (doubling parallel sandbox throughput to keep `p95` under the 60-second SLO) and updated `/ops` to server-render initial dashboard metrics so live monitoring stays responsive under load.
- **Model cost cap note:** This run executed with `MODEL_OFF=1` (`modelCalls: 0`, `modelCostUsd: $0.00`), so semantic constraints were marked `unsure` (`160/160` review rows) without spending external model quota. With `MODEL_OFF=0`, the per-lab `MODEL_LAB_BUDGET_USD=1.00` cap enforces an upper bound of `$1.00` per lab and safely converts any remaining semantic checks to `unsure`.
