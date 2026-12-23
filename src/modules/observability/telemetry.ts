import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { StructuredLogger } from "./logger";
import {
  InMemoryObservabilityStore,
  RedisObservabilityStore,
  type AlertEvent,
  type ObservabilityStore,
  type TraceSpan,
} from "./store";

export interface SpanHandle {
  spanId: string;
  traceId: string;
  end(status?: "ok" | "error", extraAttrs?: Record<string, unknown>): TraceSpan;
}

export interface DashboardSnapshot {
  generatedAt: string;
  slo: {
    name: string;
    targetPercent: number;
    thresholdMs: number;
    observedPercent: number;
    p95JudgeMs: number;
    compliant: boolean;
    sampleCount: number;
  };
  http: {
    totalRequests: number;
    error4xx: number;
    error5xx: number;
    errorRatePercent: number;
    avgLatencyMs: number;
  };
  queue: {
    depth: number;
    running: number;
    oldestJobAgeSec: number;
  };
  judge: {
    completed: number;
    p50Ms: number;
    p95Ms: number;
    maxMs: number;
  };
  model: {
    calls: number;
    avgLatencyMs: number;
    p95LatencyMs: number;
    errors: number;
    timeouts: number;
    unsureCount: number;
    totalReviews: number;
    unsureSharePercent: number;
    totalSpendUsd: number;
    labCapUsd: number;
    spendByLab: Array<{
      labId: string;
      spendUsd: number;
      capUsd: number;
      percentOfCap: number;
    }>;
  };
  alerts: AlertEvent[];
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return Math.round(sorted[idx]);
}

export class ObservabilityHub {
  public readonly logger: StructuredLogger;
  public readonly sloThresholdMs: number;
  public readonly sloTargetPercent: number;
  public readonly labCapUsd: number;

  constructor(
    public readonly service: string,
    public readonly store: ObservabilityStore = new InMemoryObservabilityStore(),
    options: {
      writeStdout?: boolean;
      sloThresholdMs?: number;
      sloTargetPercent?: number;
      labCapUsd?: number;
      alertWebhookUrl?: string;
    } = {},
  ) {
    this.logger = new StructuredLogger(service, store, {
      writeStdout: options.writeStdout,
    });
    this.sloThresholdMs =
      options.sloThresholdMs ??
      Number(process.env.SLO_JUDGE_LATENCY_MS ?? 60_000);
    this.sloTargetPercent = options.sloTargetPercent ?? 95;
    this.labCapUsd =
      options.labCapUsd ?? Number(process.env.MODEL_LAB_BUDGET_USD ?? 1.0);
    this.alertWebhookUrl =
      options.alertWebhookUrl ?? process.env.ALERT_WEBHOOK_URL;
  }

  private readonly alertWebhookUrl?: string;

  startSpan(input: {
    traceId?: string;
    parentSpanId?: string;
    submissionId: string;
    name: string;
    attrs?: Record<string, unknown>;
  }): SpanHandle {
    const traceId = input.traceId ?? input.submissionId;
    const spanId = randomUUID().slice(0, 16);
    const startedAt = new Date().toISOString();
    const t0 = performance.now();

    return {
      spanId,
      traceId,
      end: (status = "ok", extraAttrs) => {
        const span: TraceSpan = {
          traceId,
          spanId,
          ...(input.parentSpanId ? { parentSpanId: input.parentSpanId } : {}),
          submissionId: input.submissionId,
          service: this.service,
          name: input.name,
          startedAt,
          durationMs: Math.max(0, Math.round(performance.now() - t0)),
          status,
          ...(input.attrs || extraAttrs
            ? { attrs: { ...input.attrs, ...extraAttrs } }
            : {}),
        };
        void this.store.appendSpan(span);
        return span;
      },
    };
  }

  recordHttpRequest(input: {
    method: string;
    path: string;
    status: number;
    durationMs: number;
    submissionId?: string;
  }): void {
    void this.store.appendMetric({
      kind: "http",
      time: new Date().toISOString(),
      attrs: input,
    });
  }

  async recordJudgeResult(input: {
    submissionId: string;
    durationMs: number;
    verdict: string;
  }): Promise<AlertEvent | null> {
    await this.store.appendMetric({
      kind: "judge",
      time: new Date().toISOString(),
      attrs: input,
    });

    if (input.durationMs > this.sloThresholdMs) {
      const alert: AlertEvent = {
        id: randomUUID(),
        alertName: "JudgeLatencySLOBreach",
        sloName: `${this.sloTargetPercent}% of submissions judged within ${Math.round(this.sloThresholdMs / 1000)}s`,
        severity: "critical",
        firedAt: new Date().toISOString(),
        observedValue: input.durationMs,
        threshold: this.sloThresholdMs,
        submissionId: input.submissionId,
        message: `Submission ${input.submissionId} took ${input.durationMs}ms to judge, exceeding SLO threshold of ${this.sloThresholdMs}ms.`,
      };
      await this.store.appendAlert(alert);
      this.logger.warn("SLO alert fired: JudgeLatencySLOBreach", {
        submissionId: input.submissionId,
        traceId: input.submissionId,
        attrs: {
          alertId: alert.id,
          observedMs: input.durationMs,
          thresholdMs: this.sloThresholdMs,
        },
      });
      if (this.alertWebhookUrl) {
        void fetch(this.alertWebhookUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(alert),
        }).catch(() => undefined);
      }
      return alert;
    }
    return null;
  }

  recordModelCall(input: {
    submissionId?: string;
    labId?: string;
    model: string;
    durationMs: number;
    inputTokens?: number;
    outputTokens?: number;
    costMicros?: number;
    ok: boolean;
    timedOut?: boolean;
    reason?: string;
  }): void {
    void this.store.appendMetric({
      kind: "model",
      time: new Date().toISOString(),
      attrs: input,
    });
  }

  recordReviewOutcome(input: {
    submissionId?: string;
    constraint: string;
    method: string;
    verdict: "pass" | "violation" | "unsure";
    reason?: string;
  }): void {
    void this.store.appendMetric({
      kind: "review",
      time: new Date().toISOString(),
      attrs: input,
    });
  }

  async getDashboardSnapshot(pool?: Pool): Promise<DashboardSnapshot> {
    const [metrics, alerts] = await Promise.all([
      this.store.listMetrics(5000),
      this.store.listAlerts(50),
    ]);

    const httpEvents = metrics.filter((m) => m.kind === "http");
    const judgeEvents = metrics.filter((m) => m.kind === "judge");
    const modelEvents = metrics.filter((m) => m.kind === "model");
    const reviewEvents = metrics.filter((m) => m.kind === "review");

    const error4xx = httpEvents.filter(
      (e) => Number(e.attrs.status) >= 400 && Number(e.attrs.status) < 500,
    ).length;
    const error5xx = httpEvents.filter(
      (e) => Number(e.attrs.status) >= 500,
    ).length;
    const httpAvg =
      httpEvents.length > 0
        ? Math.round(
            httpEvents.reduce(
              (s, e) => s + Number(e.attrs.durationMs ?? 0),
              0,
            ) / httpEvents.length,
          )
        : 0;

    const judgeDurations = judgeEvents.map((e) =>
      Number(e.attrs.durationMs ?? 0),
    );
    const withinSlo = judgeDurations.filter(
      (d) => d <= this.sloThresholdMs,
    ).length;
    const observedPercent =
      judgeDurations.length > 0
        ? Number(((withinSlo / judgeDurations.length) * 100).toFixed(2))
        : 100;

    const modelLatencies = modelEvents.map((e) =>
      Number(e.attrs.durationMs ?? 0),
    );
    const modelErrors = modelEvents.filter((e) => e.attrs.ok === false).length;
    const modelTimeouts = modelEvents.filter(
      (e) => e.attrs.timedOut === true,
    ).length;

    const unsureCount = reviewEvents.filter(
      (e) => e.attrs.verdict === "unsure",
    ).length;

    const spendByLabMap = new Map<string, number>();
    let totalMicros = 0;
    for (const ev of modelEvents) {
      const micros = Number(ev.attrs.costMicros ?? 0);
      totalMicros += micros;
      const lab = String(ev.attrs.labId ?? "default");
      spendByLabMap.set(lab, (spendByLabMap.get(lab) ?? 0) + micros);
    }

    let queueDepth = 0;
    let queueRunning = 0;
    let oldestJobAgeSec = 0;

    if (pool) {
      try {
        const q = await pool.query<{
          queued_count: string;
          running_count: string;
          oldest_age_sec: string | null;
        }>(
          `SELECT
             COUNT(*) FILTER (WHERE status IN ('queued', 'retryable')) AS queued_count,
             COUNT(*) FILTER (WHERE status = 'running') AS running_count,
             EXTRACT(EPOCH FROM (now() - MIN(created_at) FILTER (WHERE status IN ('queued', 'retryable')))) AS oldest_age_sec
           FROM judge_jobs`,
        );
        const row = q.rows[0];
        if (row) {
          queueDepth = Number(row.queued_count ?? 0);
          queueRunning = Number(row.running_count ?? 0);
          oldestJobAgeSec = Math.max(
            0,
            Math.round(Number(row.oldest_age_sec ?? 0)),
          );
        }

        const dbSpend = await pool.query<{
          scope: string;
          spent_micros: string;
          limit_micros: string;
        }>(
          `SELECT b.scope,
                  COALESCE(SUM(COALESCE(c.accounted_micros, c.reserved_micros)), 0) AS spent_micros,
                  b.limit_micros
           FROM model_budget_accounts b
           LEFT JOIN model_calls c ON c.scope = b.scope
           GROUP BY b.scope, b.limit_micros`,
        );
        for (const row of dbSpend.rows) {
          const spent = Number(row.spent_micros ?? 0);
          if (spent > (spendByLabMap.get(row.scope) ?? 0)) {
            spendByLabMap.set(row.scope, spent);
          }
        }
      } catch {
        // Keep in-memory/Redis metrics if DB query is unavailable.
      }
    }

    const spendByLab = [...spendByLabMap.entries()].map(([labId, micros]) => {
      const spendUsd = Number((micros / 1_000_000).toFixed(6));
      return {
        labId,
        spendUsd,
        capUsd: this.labCapUsd,
        percentOfCap: Number(((spendUsd / this.labCapUsd) * 100).toFixed(2)),
      };
    });

    const totalSpendUsd = Number(
      Math.max(
        totalMicros / 1_000_000,
        spendByLab.reduce((s, item) => s + item.spendUsd, 0),
      ).toFixed(6),
    );

    return {
      generatedAt: new Date().toISOString(),
      slo: {
        name: `${this.sloTargetPercent}% of submissions get a judge result within ${Math.round(this.sloThresholdMs / 1000)}s`,
        targetPercent: this.sloTargetPercent,
        thresholdMs: this.sloThresholdMs,
        observedPercent,
        p95JudgeMs: percentile(judgeDurations, 95),
        compliant: observedPercent >= this.sloTargetPercent,
        sampleCount: judgeDurations.length,
      },
      http: {
        totalRequests: httpEvents.length,
        error4xx,
        error5xx,
        errorRatePercent:
          httpEvents.length > 0
            ? Number(
                (((error4xx + error5xx) / httpEvents.length) * 100).toFixed(2),
              )
            : 0,
        avgLatencyMs: httpAvg,
      },
      queue: {
        depth: queueDepth,
        running: queueRunning,
        oldestJobAgeSec,
      },
      judge: {
        completed: judgeDurations.length,
        p50Ms: percentile(judgeDurations, 50),
        p95Ms: percentile(judgeDurations, 95),
        maxMs: judgeDurations.length ? Math.max(...judgeDurations) : 0,
      },
      model: {
        calls: modelEvents.length,
        avgLatencyMs:
          modelLatencies.length > 0
            ? Math.round(
                modelLatencies.reduce((a, b) => a + b, 0) /
                  modelLatencies.length,
              )
            : 0,
        p95LatencyMs: percentile(modelLatencies, 95),
        errors: modelErrors,
        timeouts: modelTimeouts,
        unsureCount,
        totalReviews: reviewEvents.length,
        unsureSharePercent:
          reviewEvents.length > 0
            ? Number(((unsureCount / reviewEvents.length) * 100).toFixed(2))
            : 0,
        totalSpendUsd,
        labCapUsd: this.labCapUsd,
        spendByLab,
      },
      alerts,
    };
  }
}

export function createDefaultObservabilityHub(
  service: string,
): ObservabilityHub {
  const store: ObservabilityStore =
    process.env.REDIS_URL && process.env.NODE_ENV !== "test"
      ? new RedisObservabilityStore(process.env.REDIS_URL)
      : new InMemoryObservabilityStore();
  return new ObservabilityHub(service, store, {
    writeStdout: process.env.NODE_ENV !== "test",
  });
}
