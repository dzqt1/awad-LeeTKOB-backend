import type { LabJudgeProvider } from "../lab/lab.type";
import type { SubmissionJudgeSourceProvider } from "../submissions/submission.type";
import type { ConstraintVerdict } from "../constraint-review/contract";
import type {
  JudgeQueueRepository,
  JudgeResult,
  JudgeWorkerOptions,
  SandboxRunner,
} from "./judging.type";

const validVerdicts = new Set(["AC", "WA", "TLE", "MLE", "RE", "CE"]);
const validResult = (result: JudgeResult, expectedCount: number): boolean =>
  !!result &&
  validVerdicts.has(result.overallVerdict) &&
  Array.isArray(result.tests) &&
  result.tests.length === expectedCount &&
  result.tests.every(
    (test, index) =>
      test.testNumber === index + 1 &&
      validVerdicts.has(test.verdict) &&
      Number.isFinite(test.executionMs) &&
      test.executionMs >= 0 &&
      (test.memoryKb === null ||
        (Number.isFinite(test.memoryKb) && test.memoryKb >= 0)),
  );

export class JudgeWorker {
  private readonly now: () => Date;

  constructor(
    private readonly repository: JudgeQueueRepository,
    private readonly sourceProvider: SubmissionJudgeSourceProvider,
    private readonly labProvider: LabJudgeProvider,
    private readonly runner: SandboxRunner,
    private readonly options: JudgeWorkerOptions,
  ) {
    this.now = options.clock ?? (() => new Date());
    if (
      !options.workerId ||
      options.leaseMs <= 0 ||
      options.heartbeatMs <= 0 ||
      options.heartbeatMs > options.leaseMs
    ) {
      throw new Error("Invalid judge worker lease configuration");
    }
  }

  async runOne(judgeJobId?: string): Promise<boolean> {
    const claim = judgeJobId
      ? await this.repository.claimNext(
          this.options.workerId,
          this.now(),
          this.options.leaseMs,
          judgeJobId,
        )
      : await this.repository.claimNext(
          this.options.workerId,
          this.now(),
          this.options.leaseMs,
        );
    if (!claim) return false;

    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let leaseLost = false;
    let phase: "judge" | "review" = "judge";
    heartbeat = setInterval(() => {
      void this.repository
        .renewLease(claim, this.now(), this.options.leaseMs)
        .then((renewed) => {
          if (!renewed) leaseLost = true;
        })
        .catch(() => {
          leaseLost = true;
        });
    }, this.options.heartbeatMs);

    const obs = this.options.observability;
    const workerStart = performance.now();
    const workerSpan = obs?.startSpan({
      traceId: claim.submissionId,
      submissionId: claim.submissionId,
      name: "worker.judge_submission",
      attrs: { workerId: this.options.workerId, attempt: claim.attemptCount },
    });
    obs?.logger.info("Worker claimed judge job", {
      submissionId: claim.submissionId,
      traceId: claim.submissionId,
      attrs: { judgeJobId: claim.judgeJobId, attempt: claim.attemptCount },
    });

    try {
      const source = await this.sourceProvider.getJudgeSource(
        claim.submissionId,
      );
      if (!source) throw new JudgeInputError();
      const bundle = await this.labProvider.getJudgeBundle(source.labId);
      if (!bundle || bundle.labId !== source.labId) throw new JudgeInputError();

      const sandboxSpan = obs?.startSpan({
        traceId: claim.submissionId,
        parentSpanId: workerSpan?.spanId,
        submissionId: claim.submissionId,
        name: "sandbox.judge",
        attrs: { labId: source.labId, testCount: bundle.tests.length },
      });
      const result = await this.runner.judge({
        sourceCode: source.sourceCode,
        bundle,
      });
      sandboxSpan?.end("ok", { overallVerdict: result.overallVerdict });
      obs?.logger.info("Sandbox judging completed", {
        submissionId: claim.submissionId,
        traceId: claim.submissionId,
        attrs: { overallVerdict: result.overallVerdict },
      });

      if (!validResult(result, bundle.tests.length)) {
        await this.repository.failClaim(
          claim,
          "judge-result-invalid",
          this.now(),
          this.options.maxAttempts ?? 3,
        );
        workerSpan?.end("error", { reason: "judge-result-invalid" });
        return true;
      }
      if (!leaseLost) {
        phase = "review";
        let review: ConstraintVerdict[] = [];
        if (result.overallVerdict === "AC") {
          const identityValues =
            source.studentUserId && this.options.identityProvider
              ? await this.options.identityProvider.getReviewIdentity(
                  source.studentUserId,
                )
              : [];
          if (this.options.requireReviewIdentity && !identityValues.length)
            throw new Error("Review identity metadata is unavailable");
          if (!this.options.reviewer && bundle.constraints.length)
            throw new Error("Constraint reviewer is not configured");
          if (this.options.reviewer)
            review = await this.options.reviewer.review({
              labId: source.labId,
              attemptNumber: claim.attemptCount,
              identityValues,
              submissionId: claim.submissionId,
              statement: bundle.statement,
              constraints: bundle.constraints.map(({ id, text }) => ({
                id,
                text,
              })),
              sourceCode: source.sourceCode.toString("utf8"),
            });
          const expectedIds = new Set(
            bundle.constraints.map((constraint) => constraint.id),
          );
          if (
            !Array.isArray(review) ||
            review.length !== bundle.constraints.length ||
            new Set(review.map((proposal) => proposal?.constraint)).size !==
              expectedIds.size ||
            review.some(
              (proposal) => !proposal || !expectedIds.has(proposal.constraint),
            )
          )
            throw new ReviewResultError();
        }
        if (!leaseLost) {
          const storeSpan = obs?.startSpan({
            traceId: claim.submissionId,
            parentSpanId: workerSpan?.spanId,
            submissionId: claim.submissionId,
            name: "db.store_verdict",
            attrs: { overallVerdict: result.overallVerdict },
          });
          await this.repository.completeClaim(
            claim,
            result,
            this.now(),
            review,
          );
          storeSpan?.end("ok");
          const totalDurationMs = Math.round(performance.now() - workerStart);
          workerSpan?.end("ok", {
            overallVerdict: result.overallVerdict,
            reviewCount: review.length,
          });
          obs?.logger.info("Submission verdict stored", {
            submissionId: claim.submissionId,
            traceId: claim.submissionId,
            attrs: {
              overallVerdict: result.overallVerdict,
              durationMs: totalDurationMs,
            },
          });
          await obs?.recordJudgeResult({
            submissionId: claim.submissionId,
            durationMs: totalDurationMs,
            verdict: result.overallVerdict,
          });
        }
      }
    } catch (error) {
      const category =
        error instanceof JudgeInputError
          ? "judge-input-invalid"
          : error instanceof ReviewResultError
            ? "constraint-review-invalid"
            : phase === "review"
              ? "constraint-review-unavailable"
              : "sandbox-unavailable";
      workerSpan?.end("error", { category });
      obs?.logger.error("Judge job failed", {
        submissionId: claim.submissionId,
        traceId: claim.submissionId,
        attrs: { category },
      });
      await this.repository.failClaim(
        claim,
        category,
        this.now(),
        this.options.maxAttempts ?? 3,
      );
    } finally {
      if (heartbeat) clearInterval(heartbeat);
    }
    return true;
  }
}

class JudgeInputError extends Error {}
class ReviewResultError extends Error {}
