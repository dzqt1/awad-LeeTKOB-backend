import type {
  ConstraintReviewer,
  ConstraintVerdict,
  ReviewInput,
  SemanticModel,
  ModelLedger,
  ModelUsage,
} from "./contract";
import { checkHardRules } from "./hard-rules";
import { sanitizeModelInput } from "./privacy";
import { ModelProviderError } from "./gemini-model";
import { parseAndValidateModelOutput } from "./schema-guardrail";
import { ModelTimeoutError, withModelTimeout } from "./timeout-guardrail";
import { reserveLabBudget } from "./cost-cap-guardrail";
import { isFreeOfModelDeduction } from "./no-deduction-guardrail";
import type { ObservabilityHub } from "../observability/telemetry";

type DecisionLog = {
  submission?: string;
  constraint: string;
  method: ConstraintVerdict["method"];
  verdict: ConstraintVerdict["verdict"];
  modelCalled: boolean;
  reason?: string;
};
type ReviewOptions = {
  model?: SemanticModel;
  modelOff?: boolean;
  timeoutMs?: number;
  onDecision?: (decision: DecisionLog) => void;
  ledger?: ModelLedger;
  labBudgetMicros?: number;
  observability?: ObservabilityHub;
};

function normalizeOutput(
  value: unknown,
  sourceCode: string,
  expectedConstraintId: string,
): Pick<ConstraintVerdict, "verdict" | "evidence"> | null {
  const schemaValid = parseAndValidateModelOutput(value, expectedConstraintId);
  if (!schemaValid) return null;

  const lines = sourceCode.split(/\r?\n/);
  const evidenceItems: { line: number; text: string }[] = [];
  for (const evidence of schemaValid.evidence) {
    if (
      evidence.line >= 1 &&
      evidence.line <= lines.length &&
      evidence.text === lines[evidence.line - 1]
    ) {
      evidenceItems.push({ line: evidence.line, text: evidence.text });
      continue;
    }
    return null;
  }

  return {
    verdict: schemaValid.verdict,
    evidence: evidenceItems,
  };
}

export class ConstraintReviewService implements ConstraintReviewer {
  constructor(private readonly options: ReviewOptions = {}) {
    const cap = options.labBudgetMicros ?? 1_000_000;
    if (!Number.isSafeInteger(cap) || cap <= 0 || cap > 1_000_000)
      throw new Error(
        "Model budget must be greater than zero and at most USD 1.00 per lab",
      );
    if (
      options.model?.invoke &&
      (!options.ledger || !options.model.estimateCostMicros)
    )
      throw new Error(
        "A real model requires a budget ledger and cost estimate",
      );
    if (
      options.timeoutMs !== undefined &&
      (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)
    )
      throw new Error("Invalid model timeout");
  }

  async review(input: ReviewInput): Promise<ConstraintVerdict[]> {
    const obs = this.options.observability;
    const hardRuleSpan =
      obs && input.submissionId
        ? obs.startSpan({
            traceId: input.submissionId,
            submissionId: input.submissionId,
            name: "review.hard_rules",
            attrs: { constraintCount: input.constraints.length },
          })
        : undefined;
    const results = await checkHardRules(input.sourceCode, input.constraints);
    hardRuleSpan?.end("ok", {
      hardRuleDecided: results.filter((r) => r.method === "hard_rule").length,
    });
    const modelOff = this.options.modelOff ?? process.env.MODEL_OFF === "1";
    let sanitized: Awaited<ReturnType<typeof sanitizeModelInput>> | undefined;
    for (const [index, result] of results.entries()) {
      let modelCalled = false;
      if (result.method === "semantic") {
        if (modelOff) result.reason = "model-off";
        else if (!this.options.model) result.reason = "model-not-configured";
        else {
          let reservation: string | null = null;
          let usage: ModelUsage | undefined;
          let reservedMicros = 0;
          let auditOutput: Pick<ConstraintVerdict, "verdict" | "evidence"> = {
            verdict: "unsure",
            evidence: [],
          };
          const modelSpan =
            obs && input.submissionId
              ? obs.startSpan({
                  traceId: input.submissionId,
                  submissionId: input.submissionId,
                  name: "review.model_call",
                  attrs: { constraint: result.constraint },
                })
              : undefined;
          const modelStart = performance.now();
          let timedOut = false;
          try {
            sanitized ??= await sanitizeModelInput(input);
            const prompt = {
              statement: sanitized.statement,
              constraint: sanitized.constraints[index],
              sourceCode: sanitized.sourceCode,
            };
            if (this.options.ledger) {
              const reserved = await reserveLabBudget({
                ledger: this.options.ledger,
                model: this.options.model,
                labId: input.labId,
                submissionId: input.submissionId,
                attemptNumber: input.attemptNumber,
                constraintId: result.constraint,
                limitMicros: this.options.labBudgetMicros ?? 1_000_000,
                prompt,
              });
              reservation = reserved.reservationId;
              reservedMicros = reserved.reservedMicros;
            }
            modelCalled = true;
            result.method = "model";
            const model = this.options.model;
            const invocation = await withModelTimeout<{
              output: unknown;
              usage: ModelUsage | undefined;
            }>(this.options.timeoutMs ?? 10_000, (signal) => {
              const request = { ...prompt, signal };
              return model.invoke
                ? model.invoke(request)
                : model
                    .review(request)
                    .then((output) => ({ output, usage: undefined }));
            });
            usage = invocation.usage;
            const output = invocation.output;
            const normalizedOutput = isFreeOfModelDeduction(output)
              ? normalizeOutput(output, sanitized.sourceCode, result.constraint)
              : null;
            if (
              usage &&
              reservation &&
              usage.estimatedCostMicros > reservedMicros
            ) {
              result.reason = "model-cost-reservation-exceeded";
            } else if (normalizedOutput) {
              auditOutput = normalizedOutput;
              result.verdict = auditOutput.verdict;
              const originalLines = input.sourceCode.split(/\r?\n/);
              result.evidence = auditOutput.evidence.map(({ line }) => ({
                line,
                text: originalLines[line - 1],
              }));
              delete result.reason;
            } else result.reason = "model-output-invalid";
          } catch (error) {
            timedOut = error instanceof ModelTimeoutError;
            result.reason = timedOut
              ? "model-timeout"
              : error instanceof ModelProviderError
                ? error.reason
                : "model-unavailable";
          } finally {
            const modelDurationMs = Math.round(performance.now() - modelStart);
            const ok = !result.reason;
            modelSpan?.end(ok ? "ok" : "error", {
              model: usage?.model ?? "configured-model",
              inputTokens: usage?.inputTokens,
              outputTokens: usage?.outputTokens,
              costMicros: usage?.estimatedCostMicros ?? 0,
              verdict: result.verdict,
              ...(result.reason ? { reason: result.reason } : {}),
            });
            if (modelCalled) {
              obs?.recordModelCall({
                submissionId: input.submissionId,
                labId: input.labId,
                model: usage?.model ?? "configured-model",
                durationMs: modelDurationMs,
                inputTokens: usage?.inputTokens,
                outputTokens: usage?.outputTokens,
                costMicros: usage?.estimatedCostMicros ?? 0,
                ok,
                timedOut,
                reason: result.reason,
              });
            }
            if (reservation && this.options.ledger) {
              try {
                await this.options.ledger.finish(reservation, {
                  usage,
                  output: auditOutput,
                  reason: result.reason,
                });
              } catch {
                result.verdict = "unsure";
                result.evidence = [];
                result.reason = "model-audit-unavailable";
              }
            }
          }
        }
      }
      obs?.recordReviewOutcome({
        submissionId: input.submissionId,
        constraint: result.constraint,
        method: result.method,
        verdict: result.verdict,
        reason: result.reason,
      });
      this.options.onDecision?.({
        ...(input.submissionId ? { submission: input.submissionId } : {}),
        constraint: result.constraint,
        method: result.method,
        verdict: result.verdict,
        modelCalled,
        ...(result.reason ? { reason: result.reason } : {}),
      });
    }
    return results;
  }
}
