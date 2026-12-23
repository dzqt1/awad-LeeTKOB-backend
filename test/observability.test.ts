import { describe, expect, it } from "bun:test";
import { Elysia } from "elysia";
import { createObservabilityModule } from "../src/modules/observability/ops.index";
import { InMemoryObservabilityStore } from "../src/modules/observability/store";
import { ObservabilityHub } from "../src/modules/observability/telemetry";
import { createVersionModule } from "../src/modules/version/version.index";

describe("Observability: structured logs, trace propagation, metrics, and SLO alerts", () => {
  it("redacts API keys, prompts, and student identity fields from structured logs", async () => {
    const store = new InMemoryObservabilityStore();
    const hub = new ObservabilityHub("leetkob-worker", store, {
      writeStdout: false,
    });

    const entry = hub.logger.info("Reviewing submission", {
      submissionId: "sub-123",
      traceId: "sub-123",
      attrs: {
        apiKey: "AIzaSyFakeSecretKey1234567890",
        prompt: "Student Nguyen Van A (23120001) code...",
        studentName: "Nguyen Van A",
        note: "Header Bearer super-secret-jwt-token",
        verdict: "pass",
      },
    });

    expect(entry.level).toBe("info");
    expect(entry.service).toBe("leetkob-worker");
    expect(entry.id).toBe("sub-123");
    expect(entry.attrs?.apiKey).toBe("[REDACTED]");
    expect(entry.attrs?.prompt).toBe("[REDACTED]");
    expect(entry.attrs?.studentName).toBe("[REDACTED]");
    expect(entry.attrs?.note).toBe("Header Bearer [REDACTED]");
    expect(entry.attrs?.verdict).toBe("pass");

    const serialized = JSON.stringify(entry);
    expect(serialized).not.toContain("AIzaSyFakeSecretKey");
    expect(serialized).not.toContain("Nguyen Van A");
    expect(serialized).not.toContain("super-secret-jwt-token");
  });

  it("links traces across HTTP -> queue -> worker -> sandbox -> model -> verdict and fires SLO alert on breach", async () => {
    const store = new InMemoryObservabilityStore();
    const apiHub = new ObservabilityHub("leetkob-api", store, {
      writeStdout: false,
      sloThresholdMs: 60_000,
    });
    const workerHub = new ObservabilityHub("leetkob-worker", store, {
      writeStdout: false,
      sloThresholdMs: 60_000,
    });

    const subId = "sub-trace-001";
    apiHub
      .startSpan({ submissionId: subId, name: "http.post_submission" })
      .end();
    workerHub.startSpan({ submissionId: subId, name: "queue.dispatch" }).end();
    workerHub.startSpan({ submissionId: subId, name: "sandbox.judge" }).end();
    workerHub
      .startSpan({ submissionId: subId, name: "review.model_call" })
      .end("ok", {
        model: "gemini-3.5-flash-lite",
        inputTokens: 420,
        outputTokens: 85,
        costMicros: 340,
      });
    workerHub
      .startSpan({ submissionId: subId, name: "db.store_verdict" })
      .end();

    workerHub.recordModelCall({
      submissionId: subId,
      labId: "lab-1",
      model: "gemini-3.5-flash-lite",
      durationMs: 410,
      inputTokens: 420,
      outputTokens: 85,
      costMicros: 340,
      ok: true,
    });
    workerHub.recordReviewOutcome({
      submissionId: subId,
      constraint: "C2",
      method: "model",
      verdict: "unsure",
      reason: "model-unsure",
    });

    const alert = await workerHub.recordJudgeResult({
      submissionId: subId,
      durationMs: 65_000,
      verdict: "AC",
    });
    expect(alert).not.toBeNull();
    expect(alert?.alertName).toBe("JudgeLatencySLOBreach");

    const spans = await store.getTraceBySubmission(subId);
    expect(spans.map((s) => s.name)).toEqual([
      "http.post_submission",
      "queue.dispatch",
      "sandbox.judge",
      "review.model_call",
      "db.store_verdict",
    ]);
    const modelSpan = spans.find((s) => s.name === "review.model_call");
    expect(modelSpan?.attrs?.model).toBe("gemini-3.5-flash-lite");
    expect(modelSpan?.attrs?.costMicros).toBe(340);

    const dashboard = await apiHub.getDashboardSnapshot();
    expect(dashboard.slo.compliant).toBe(false);
    expect(dashboard.alerts.length).toBe(1);
    expect(dashboard.model.unsureSharePercent).toBe(100);
    expect(dashboard.model.totalSpendUsd).toBeGreaterThan(0);

    const app = new Elysia()
      .use(createObservabilityModule({ hub: apiHub }))
      .use(createVersionModule({ commit: "abcdef1234567890", tag: "pa5" }));

    // Unauthenticated /ops is rejected
    const unauth = await app.handle(new Request("http://localhost/ops"));
    expect(unauth.status).toBe(401);

    // Authenticated read-only /ops returns dashboard and trace
    const basic = `Basic ${Buffer.from("observer:leetkob-readonly-observer").toString("base64")}`;
    const traceRes = await app.handle(
      new Request(`http://localhost/ops/api/traces/${subId}`, {
        headers: { authorization: basic },
      }),
    );
    expect(traceRes.status).toBe(200);
    const traceJson = await traceRes.json();
    expect(traceJson.spans.length).toBe(5);

    const verRes = await app.handle(new Request("http://localhost/version"));
    expect(verRes.status).toBe(200);
    const verJson = await verRes.json();
    expect(verJson.commit).toBe("abcdef1234567890");
    expect(verJson.tag).toBe("pa5");
  });
});
