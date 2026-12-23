# AI use log

## P-01 — Solutions for Sieve of Eratosthenes problems (Github Copilot - 2026-12-01)

- **Request:** make 7 solutions of implement Sieve of Eratosthenes algorithm 
- **Changed:** add `using namespace std;` and remove `std::` prefix to look like students' regular code, add evidence for actual call of violated alias in s04.
- **Validation:** run every solutions AI generated to confirm it runable and read to make sure the code match the labels.

## P-02 — Infix to Postfix case (Github Copilot - 2026-12-01)

- **Request:** write the statement, constraints, tests, and solutions for infix-to-postfix conversion
- **Rejected:** including `^` operator for this lab, constraints and tests around `^` operator. 
- **Validation:** check expected outputs with an independent shunting-yard reference and run `eval.mjs` to validate all labels and evidence. Run every solutions AI generated to confirm it runable and read to make sure the code match the labels.

## P-03 — Fix the checker for preproccessing, violated member call and enhance the prompt (Github Copilot - 2026-12-02)

- **Request:** update the hardrule checker to work with preproccessing define and recognize violated member call from object; update the prompt instructions to reduce false-positive violation detections by the model.
- **Change:** change the prompt instructions to prevent model return evidence on pass check and make it to return more specific evidences for algorithm violation.
- **Validation:** run the checker without model to confirm it works for hardrule check and with model to confirm it pass `eval.mjs` check.

## P-04 — Fix the checker: model-output-invalid problem (Github Copilot - 2026-12-02)
- **Request:** analyze, suggest and apply changed to handle `model-output-invalid` because of line misalignment.
- **Reject:** re-align line number from the output to match the submit code.
- **Change:** fetch the api with lineSource value for the model to locate the exact line.

## P-05 — PA#4 guardrails (Schema, Timeout, Cost cap, No deduction) and Human Gate (Antigravity - 2026-12-02)
- **Request:** implement the remaining PA#4 guardrails (one commit per guardrail with fake-model tests), replace first-N pass selection with random 10% pass sampling, implement the API-enforced Publish gate and student deduction hiding, and add the `Where we stop it` section to `PA4.md`.
- **Rejected:** rewriting or splitting PA#3 git history to manufacture per-guardrail commits, and keeping deterministic `passes.slice(0, ceil(n/10))` selection in `selectQueue`.
- **Changed:** added dedicated guardrail modules and fake-model tests (`schema-guardrail.ts`, `timeout-guardrail.ts`, `cost-cap-guardrail.ts`, `no-deduction-guardrail.ts`) in separate commits; replaced first-N pass selection with SHA-256 server-seeded random sampling; mounted `POST /labs/:labId/publish`, `POST /api/v1/labs/:labId/publish`, and `GET /labs/:labId/grade`; removed a Biome `noNonNullAssertion` warning and tightened `withModelTimeout` generic typing so `bun run typecheck` passes cleanly.
- **Validation:** ran `bun run lint`, `bun run typecheck`, `bun run format:check`, and `bun test` (133 pass, 0 fail).

## P-06 — PA#5 appeals, SSE real-time judging, observability, load test & post-mortem (Antigravity - 2026-12-23)

- **Request:** implement the empty `src/modules/appeal/` module, SSE real-time submission updates (`GET /submissions/:submissionId/events`), `/version` endpoint, built-in walkthrough UI (`/`), structured logging + cross-queue distributed tracing + read-only observability dashboard (`/ops`, `/metrics`) with SLO alerting, containerized 80-submission load test (`load/`), production Docker setup, incident post-mortem, and `PA5.md`.
- **Rejected:** fabricating live public load-test metrics, dashboard screenshots, or production lab cost measurements before deploying to a public HTTPS host; logging raw model prompts or student identity fields in structured logs; allowing reopened rejected appeals (kept strict `409 conflict` per `FAQ-14`).
- **Changed:**
  - Implemented `src/modules/appeal/` (`model.ts`, `repository.ts`, `service.ts`, `index.ts`) and mounted it in `src/app.ts` with `test/appeal.routes.test.ts`.
  - Added `GET /submissions/:submissionId/events` SSE streaming to `src/modules/submissions/submission.index.ts` with `test/submission-events.test.ts`.
  - Added `src/modules/version/version.index.ts` (`GET /version`, `/api/v1/version`, `/health`). Removed the temporary built-in HTML UI (`src/modules/ui/`) so `awad-LeeTKOB-backend` remains backend-only and serves the separate frontend (`https://my-repository-awad.vercel.app/`).
  - Added `src/modules/observability/` (`store.ts`, `logger.ts`, `telemetry.ts`, `ops.index.ts`) with Redis-backed cross-process log/trace/metric sharing, secret/PII redaction, SLO alert firing (`JudgeLatencySLOBreach`), and `test/observability.test.ts`.
  - **Caught AI mistakes & fixed:** (1) Initial `load/load-test.ts` and `ui.index.ts` assumed top-level `accessToken` and `POST /classes/:id/tas`, whereas `auth.index.ts` returns `tokens.accessToken` and `class.index.ts` uses `className` + `PUT /classes/:classId/tas/:userId` — caught by inspecting route controllers before running `leetkob-load`. (2) Initial `/ops` HTML fetched `/ops/api/dashboard` without `credentials: "include"`, causing headless screenshot capture to show `"Loading metrics..."` under Basic Auth — fixed by server-rendering the initial snapshot in `ops.index.ts` and adding `credentials: "include"`.
  - Added `load/load-test.ts`, `load/Dockerfile`, `load/RESULT.md` (with 80/80 `AC` run output and `load/dashboard-during-load.png`), `Dockerfile`, `docker-compose.prod.yaml`, `ACCESS.md.example`, `PA5.md`, and `docs/postmortem/2026-12-02-model-evidence-line-misalignment.md` grounded in real git commits `8622051`, `20231e5`, `f056f13`, and `0305c5e`.
- **Production model & measured lab cost:** Production model is `gemini-3.5-flash-lite` (pricing configured in `src/modules/constraint-review/gemini-model.ts`). Measured cost of one full eval run from PA#4 metrics is `$0.09–$0.10` (`PA4.md`); the 80-submission load test run with `MODEL_OFF=1` measured `$0.0000` (`0` external calls) on `/ops`.
- **Validation:** ran `bun run lint`, `bun run typecheck`, `bun run format:check`, `bun test` (`141 pass, 0 fail`), and executed the containerized 80-submission load test (`80/80 AC`, `0` failures, `0` duplicates, `p50: 17.4s`, `p95: 33.3s`, `queueDrainMs: 40.7s`).
