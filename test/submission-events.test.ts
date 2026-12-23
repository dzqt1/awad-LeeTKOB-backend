import { describe, expect, it } from "bun:test";
import { Elysia } from "elysia";
import { createSubmissionModule } from "../src/modules/submissions/submission.index";
import type { SubmissionRepository } from "../src/modules/submissions/submission.repository";
import { SubmissionService } from "../src/modules/submissions/submission.service";
import type { SubmissionSnapshotRecord } from "../src/modules/submissions/submission.type";
import { createJwtPlugins } from "../src/plugins/jwt.plugin";

const subId = "33333333-3333-4333-8333-333333333333";
const labId = "64d0d19e-73e8-4d19-bae2-1d6c0f10f397";

describe("Submission SSE real-time status stream", () => {
  it("streams queued -> running -> finished without reload and closes on terminal state", async () => {
    const jwt = createJwtPlugins({
      accessSecret: "sse-test-access",
      refreshSecret: "sse-test-refresh",
    });

    const states: SubmissionSnapshotRecord[] = [
      {
        submissionId: subId,
        labId,
        studentUserId: "stu-1",
        requestSha256: "a".repeat(64),
        sourceSha256: "a".repeat(64),
        receivedAt: new Date("2026-12-01T10:00:00.000Z"),
        judgeStatus: "queued",
        overallVerdict: null,
        tests: [],
      },
      {
        submissionId: subId,
        labId,
        studentUserId: "stu-1",
        requestSha256: "a".repeat(64),
        sourceSha256: "a".repeat(64),
        receivedAt: new Date("2026-12-01T10:00:00.000Z"),
        judgeStatus: "running",
        overallVerdict: null,
        tests: [],
      },
      {
        submissionId: subId,
        labId,
        studentUserId: "stu-1",
        requestSha256: "a".repeat(64),
        sourceSha256: "a".repeat(64),
        receivedAt: new Date("2026-12-01T10:00:00.000Z"),
        judgeStatus: "finished",
        overallVerdict: "AC",
        tests: [{ testNumber: 1, verdict: "AC", executionMs: 14 }],
      },
    ];

    let idx = 0;
    const repo: SubmissionRepository = {
      async findByIdempotencyKey() {
        return null;
      },
      async createQueued() {
        throw new Error("not used");
      },
      async findOwnedById(id, studentUserId) {
        if (id !== subId || studentUserId !== "stu-1") return null;
        const snap = states[Math.min(idx, states.length - 1)];
        idx += 1;
        return snap;
      },
      async getJudgeSource() {
        return null;
      },
    };

    const service = new SubmissionService(
      repo,
      { getSubmissionPolicy: async () => ({}) as never },
      { getClassDetail: async () => ({}) as never },
    );

    const app = new Elysia().use(
      createSubmissionModule({
        submissionService: service,
        jwtAuth: jwt.jwtAuth,
        ssePollIntervalMs: 15,
        sseHeartbeatMs: 5000,
      }),
    );

    const issuer = new Elysia()
      .use(jwt.accessJwt)
      .get("/token", ({ access }) =>
        access.sign({ userId: "stu-1", role: "STU", type: "access" }),
      );
    const token = await (
      await issuer.handle(new Request("http://localhost/token"))
    ).text();

    const res = await app.handle(
      new Request(`http://localhost/submissions/${subId}/events`, {
        headers: { authorization: `Bearer ${token}` },
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const text = await res.text();
    expect(text).toContain("event: submission.snapshot");
    expect(text).toContain('"status":"queued"');
    expect(text).toContain("event: submission.updated");
    expect(text).toContain('"status":"running"');
    expect(text).toContain('"status":"finished"');
    expect(text).toContain('"overallVerdict":"AC"');
  });

  it("refuses another student with 404 before opening an SSE stream", async () => {
    const jwt = createJwtPlugins({
      accessSecret: "sse-test-access",
      refreshSecret: "sse-test-refresh",
    });

    const repo: SubmissionRepository = {
      async findByIdempotencyKey() {
        return null;
      },
      async createQueued() {
        throw new Error("not used");
      },
      async findOwnedById() {
        return null;
      },
      async getJudgeSource() {
        return null;
      },
    };

    const service = new SubmissionService(
      repo,
      { getSubmissionPolicy: async () => ({}) as never },
      { getClassDetail: async () => ({}) as never },
    );
    const app = new Elysia().use(
      createSubmissionModule({
        submissionService: service,
        jwtAuth: jwt.jwtAuth,
      }),
    );

    const issuer = new Elysia()
      .use(jwt.accessJwt)
      .get("/token", ({ access }) =>
        access.sign({ userId: "stu-2", role: "STU", type: "access" }),
      );
    const otherToken = await (
      await issuer.handle(new Request("http://localhost/token"))
    ).text();
    const res = await app.handle(
      new Request(`http://localhost/submissions/${subId}/events`, {
        headers: { authorization: `Bearer ${otherToken}` },
      }),
    );
    expect(res.status).toBe(404);
  });
});
