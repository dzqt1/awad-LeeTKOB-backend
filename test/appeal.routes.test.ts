import { describe, expect, it } from "bun:test";
import { Elysia } from "elysia";
import { AppError } from "../src/libs/errors/app-error";
import { createAppealModule } from "../src/modules/appeal/index";
import type {
  AppealDecisionVerdict,
  AppealRepository,
  AppealView,
} from "../src/modules/appeal/repository";
import { AppealService } from "../src/modules/appeal/service";
import { createJwtPlugins } from "../src/plugins/jwt.plugin";

const labId = "64d0d19e-73e8-4d19-bae2-1d6c0f10f397";
const sub1Id = "11111111-1111-4111-8111-111111111111";
const sub2Id = "22222222-2222-4222-8222-222222222222";
const appeal1Id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const student1Id = "stu-1";
const student2Id = "stu-2";
const taId = "ta-1";
const otherTaId = "ta-other";

function makeAppealHarness(options: { publishedAt?: Date | null; now?: Date }) {
  const jwt = createJwtPlugins({
    accessSecret: "appeal-test-access",
    refreshSecret: "appeal-test-refresh",
  });

  let currentNow = options.now ?? new Date("2026-12-02T12:00:00.000Z");
  const publishedAt =
    options.publishedAt !== undefined
      ? options.publishedAt
      : new Date("2026-12-01T12:00:00.000Z");

  let student2Score = 7;
  let deductionActive = true;
  const appealsStore = new Map<string, AppealView>();

  const repo: AppealRepository = {
    async createAppeal(input) {
      if (
        input.submissionId !== sub2Id ||
        input.studentUserId !== student2Id ||
        input.constraintId !== "C1" ||
        !deductionActive
      ) {
        throw new AppError(
          404,
          "Submission or deduction not found.",
          "not-found",
        );
      }
      if (!publishedAt) {
        throw new AppError(
          409,
          "Appeals can only be submitted after the lab is published.",
          "results-not-published",
        );
      }
      if (input.now.getTime() > publishedAt.getTime() + 7 * 86_400_000) {
        throw new AppError(
          409,
          "The 7-day appeal window for this lab has closed.",
          "appeal-window-closed",
        );
      }
      if (appealsStore.size > 0) {
        throw new AppError(
          409,
          "This deduction has already been appealed.",
          "conflict",
        );
      }
      const view: AppealView = {
        id: appeal1Id,
        labId,
        submissionId: sub2Id,
        studentUserId: student2Id,
        deductionId: "ded-1",
        constraintId: "C1",
        deductionAmount: 3,
        status: "pending",
        explanation: input.explanation,
        createdAt: input.now.toISOString(),
        decision: null,
      };
      appealsStore.set(view.id, view);
      return view;
    },
    async getAppealById(id) {
      return appealsStore.get(id) ?? null;
    },
    async listByLab(input) {
      return [...appealsStore.values()].filter(
        (a) =>
          a.labId === input.labId &&
          (!input.studentUserId || a.studentUserId === input.studentUserId),
      );
    },
    async decideAppeal(input) {
      const existing = appealsStore.get(input.appealId);
      if (!existing) throw new AppError(404, "Appeal not found.", "not-found");
      if (existing.status !== "pending") {
        throw new AppError(
          409,
          "This appeal has already been decided and cannot be reopened.",
          "conflict",
        );
      }
      const scoreBefore = student2Score;
      let scoreAfter = scoreBefore;
      if (input.verdict === "accepted") {
        deductionActive = false;
        scoreAfter = 10;
        student2Score = 10;
      }
      const updated: AppealView = {
        ...existing,
        status: input.verdict as AppealDecisionVerdict,
        decision: {
          verdict: input.verdict,
          reason: input.reason,
          decidedBy: input.actorUserId,
          decidedAt: input.now.toISOString(),
        },
        scoreBefore,
        scoreAfter,
      };
      appealsStore.set(updated.id, updated);
      return updated;
    },
  };

  const labs = {
    async getById(input: {
      labId: string;
      userId: string;
      role: "ADMIN" | "TA" | "STU";
    }) {
      if (input.labId !== labId || input.userId === otherTaId) {
        throw new AppError(404, "Lab not found.", "lab-not-found");
      }
      return { labId } as never;
    },
  };

  const service = new AppealService(repo, labs, () => currentNow);
  const app = new Elysia().use(
    createAppealModule({ appealService: service, jwtAuth: jwt.jwtAuth }),
  );

  async function token(userId: string, role: "ADMIN" | "TA" | "STU") {
    const issuer = new Elysia()
      .use(jwt.accessJwt)
      .get("/token", ({ access }) =>
        access.sign({ userId, role, type: "access" }),
      );
    return (await issuer.handle(new Request("http://localhost/token"))).text();
  }

  return {
    app,
    token,
    getScore: () => student2Score,
    setNow: (d: Date) => {
      currentNow = d;
    },
  };
}

describe("Appeals workflow (FAQ-12, FAQ-13, FAQ-14)", () => {
  it("refuses early appeal before lab is published with 409 results-not-published", async () => {
    const h = makeAppealHarness({ publishedAt: null });
    const stu2Token = await h.token(student2Id, "STU");

    const res = await h.app.handle(
      new Request(
        `http://localhost/submissions/${sub2Id}/deductions/C1/appeals`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${stu2Token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            explanation: "I wrote merge sort without std::sort.",
          }),
        },
      ),
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.type).toBe(
      "https://leetkob.example/problems/results-not-published",
    );
  });

  it("refuses student 1 appealing student 2's submission with 404 not-found", async () => {
    const h = makeAppealHarness({});
    const stu1Token = await h.token(student1Id, "STU");

    const res = await h.app.handle(
      new Request(
        `http://localhost/submissions/${sub2Id}/deductions/C1/appeals`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${stu1Token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            explanation: "Trying to appeal someone else's submission.",
          }),
        },
      ),
    );
    expect(res.status).toBe(404);
    expect(sub1Id).not.toBe(sub2Id);
  });

  it("rejects appeal with reason, exposes reason to student, and refuses reopening (FAQ-14)", async () => {
    const h = makeAppealHarness({});
    const stu2Token = await h.token(student2Id, "STU");
    const taToken = await h.token(taId, "TA");

    const createRes = await h.app.handle(
      new Request(
        `http://localhost/submissions/${sub2Id}/deductions/C1/appeals`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${stu2Token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            explanation: "Line 12 was a comment, not a call.",
          }),
        },
      ),
    );
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    expect(created.appeal.status).toBe("pending");

    const rejectRes = await h.app.handle(
      new Request(`http://localhost/appeals/${appeal1Id}/decision`, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${taToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          verdict: "rejected",
          reason: "Line 12 directly invokes std::sort on the array.",
        }),
      }),
    );
    expect(rejectRes.status).toBe(200);
    const rejected = await rejectRes.json();
    expect(rejected.appeal.status).toBe("rejected");
    expect(rejected.appeal.decision.decidedBy).toBe(taId);
    expect(rejected.appeal.decision.reason).toContain("std::sort");
    expect(h.getScore()).toBe(7);

    // Reopening a rejected appeal is refused (FAQ-14).
    const reopenRes = await h.app.handle(
      new Request(`http://localhost/appeals/${appeal1Id}/decision`, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${taToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          verdict: "accepted",
          reason: "Attempting to reopen.",
        }),
      }),
    );
    expect(reopenRes.status).toBe(409);
  });

  it("accepts an appeal, updates published mark, and records who decided, when and why", async () => {
    const h = makeAppealHarness({});
    const stu2Token = await h.token(student2Id, "STU");
    const taToken = await h.token(taId, "TA");

    await h.app.handle(
      new Request(
        `http://localhost/submissions/${sub2Id}/deductions/C1/appeals`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${stu2Token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ explanation: "This was custom merge sort." }),
        },
      ),
    );

    const acceptRes = await h.app.handle(
      new Request(`http://localhost/appeals/${appeal1Id}/decision`, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${taToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          verdict: "accepted",
          reason: "Verified custom merge sort implementation.",
        }),
      }),
    );
    expect(acceptRes.status).toBe(200);
    const body = await acceptRes.json();
    expect(body.appeal.status).toBe("accepted");
    expect(body.appeal.scoreBefore).toBe(7);
    expect(body.appeal.scoreAfter).toBe(10);
    expect(body.appeal.decision.decidedBy).toBe(taId);
    expect(body.appeal.decision.decidedAt).toBeTruthy();
    expect(h.getScore()).toBe(10);
  });
});
