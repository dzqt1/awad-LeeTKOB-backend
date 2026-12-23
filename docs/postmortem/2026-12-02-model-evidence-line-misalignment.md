# Incident Post-Mortem: Model Evidence Line Misalignment Causing `model-output-invalid` & False `unsure` Spikes

## 1. Summary

On December 2, 2026, during constraint-review evaluation runs against the Gemini model, semantic constraint reviews repeatedly failed validation with `model-output-invalid`, turning valid model verdicts into `unsure`. The failure occurred because the prompt sent raw source code without explicit one-based line numbers, causing the model to miscount lines after comments and blank lines were stripped/redacted. Fixing the evidence line validator and switching the prompt payload to explicit `{ line, code }` `sourceLines` entries resolved the issue and restored accurate evidence mapping.

## 2. Impact

- **Who was affected:** TAs reviewing semantic constraints in the evaluation/staging pipeline (and students indirectly via delayed review queues if unfixed before production).
- **How many:** Multiple semantic-constraint evaluations across the PA#4 devset and custom test cases failed with `model-output-invalid` and fell back to `unsure`.
- **Duration:** Approximately 18 minutes between tightening exact line-number validation (`20:14:41 +07:00`) and shipping the `sourceLines` prompt fix (`20:32:27 +07:00`).
- **Whether any mark was wrong at any point:** **No.** Because LeeTKOB's guardrail converts any invalid model evidence into `unsure` and never allows the model to write grades or deductions automatically (FAQ-09, FAQ-12), zero student marks were ever corrupted.

## 3. Timeline

All times are in `UTC+07:00` (Asia/Ho_Chi_Minh), matching `git log --date=iso-strict`.

- **2026-12-02 20:14:41 +07:00** — Added regression tests requiring exact line-number mapping for model evidence (`test/constraint-review.test.ts`), exposing cases where cited evidence text existed on a different line or only in a stripped comment.
  - Evidence: commit [`8622051`](../../test/constraint-review.test.ts) (`test: require exact evidence line mapping`).
- **2026-12-02 20:16:11 +07:00** — Tightened `ConstraintReviewService.normalizeOutput` in `src/modules/constraint-review/service.ts` to reject evidence whose line number did not match the exact sanitized source line instead of falling back to substring matching.
  - Evidence: commit [`20231e5`](../../src/modules/constraint-review/service.ts) (`fix: reject evidence with incorrect line numbers`).
- **2026-12-02 20:18:00 +07:00** — Subsequent live Gemini evaluation runs began returning `model-output-invalid` (`unsure`) because the model miscounted line numbers when blank lines and comment-stripped lines were present in plain text source.
  - Evidence: recorded in [`AI-LOG.md`](../../AI-LOG.md) entry `P-04` ("analyze, suggest and apply changed to handle `model-output-invalid` because of line misalignment").
- **2026-12-02 20:32:27 +07:00** — Updated `src/modules/constraint-review/gemini-model.ts` to serialize code as `sourceLines: [{ line, code }, ...]` with explicit one-based line numbers (preserving blank lines) and updated the system instruction to copy `line` and `code` verbatim; added unit test `test/gemini-model.test.ts`.
  - Evidence: commit [`f056f13`](../../src/modules/constraint-review/gemini-model.ts) (`fix: add sourceLine data for source to make sure model return evidence rightfully`) and [`test/gemini-model.test.ts`](../../test/gemini-model.test.ts).
- **2026-12-02 21:25:55 +07:00** — Extracted strict model output schema validation into `src/modules/constraint-review/schema-guardrail.ts` with dedicated fake-model guardrail tests (`test/guardrail-schema.test.ts`).
  - Evidence: commit [`0305c5e`](../../src/modules/constraint-review/schema-guardrail.ts).

## 4. Detection

- **How we found out:** Detected manually during PA#4 evaluation runs and unit-test verification after commit `20231e5`, when valid semantic violations started returning `reason: "model-output-invalid"` in `predictions.jsonl.decisions.jsonl`.
- **Detection delay:** ~2 minutes during interactive evaluation.
- **Would our Criterion 3 observability/alert catch it today?** Partially for latency, and **yes via the dashboard**: our `/ops` dashboard now tracks `unsureSharePercent`, `model.errors`, and per-span `reason` (`model-output-invalid`) on every `review.model_call` trace span. While our primary SLO alert watches judge latency (`JudgeLatencySLOBreach`), a spike in `unsureSharePercent` and `review.model_call` error spans is immediately visible in `/ops` and Prometheus `/metrics` (`leetkob_review_unsure_share_percent`).

## 5. Root Cause

1. **Privacy sanitization preserves line count by blanking stripped comments**, producing empty lines inside the sanitized C++ source sent to the model.
2. Previously, `GeminiModel.requestBody` sent the sanitized source as a single raw string (`sourceCode`). LLMs frequently drift by ±1–3 lines when counting newline characters across blank lines.
3. Before commit `20231e5`, a loose fallback hid this drift; once exact line-index matching was enforced (`evidence.text === lines[evidence.line - 1]`), every off-by-one line number from the model was rejected as `model-output-invalid` and converted to `unsure`.
4. We explicitly **rejected** post-hoc line re-alignment (see `AI-LOG.md` `P-04`) because guessing which duplicate line a model meant can attach the wrong evidence to a student's deduction. Instead, the fix addressed the root mechanism by giving the model unambiguous `{ line, code }` pairs.

## 6. Fix

- **Commits:**
  - `20231e5` — enforced strict line-number equality in `src/modules/constraint-review/service.ts`.
  - `f056f13` — updated `src/modules/constraint-review/gemini-model.ts` to send `sourceLines` with stable 1-based line numbers including blank lines, and added `test/gemini-model.test.ts`.
- **Verification:**
  - `bun test test/gemini-model.test.ts test/constraint-review.test.ts test/guardrail-schema.test.ts` — verified 1-based line numbering across blank lines and exact rejection of mismatched lines.
  - Full suite check (`bun test`) confirmed all constraint-review and guardrail tests pass without regressions.

## 7. Follow-Up Actions

| Action | Owner | Status | Evidence / Link |
| --- | --- | --- | --- |
| Add unit test asserting 1-based `sourceLines` serialization including blank lines | 23120066 | **Done** | Commit `f056f13`, [`test/gemini-model.test.ts`](../../test/gemini-model.test.ts) |
| Extract strict schema validation into dedicated guardrail module with fake-model tests | Team | **Done** | Commit `0305c5e`, [`src/modules/constraint-review/schema-guardrail.ts`](../../src/modules/constraint-review/schema-guardrail.ts) |
| Instrument `review.model_call` trace spans and `leetkob_review_unsure_share_percent` metric on `/ops` & `/metrics` so `model-output-invalid` spikes are detected automatically | Team | **Done** | [`src/modules/constraint-review/service.ts`](../../src/modules/constraint-review/service.ts), [`src/modules/observability/telemetry.ts`](../../src/modules/observability/telemetry.ts), [`test/observability.test.ts`](../../test/observability.test.ts) |
| Add automated alert rule firing when `unsureSharePercent > 25%` over a 15-minute production window | Team | **In Progress** | Planned for PA#6 demo hardening |
