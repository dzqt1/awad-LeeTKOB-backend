import { and, desc, eq } from "drizzle-orm";
import type { Database } from "../../db/db";
import { auditEvents } from "../../db/schema/audit.schema";
import {
  appeals,
  deductions,
  gradeAdjustments,
  grades,
  labPublications,
} from "../../db/schema/grades.schema";
import { submissions } from "../../db/schema/submissions.schema";
import { AppError } from "../../libs/errors/app-error";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export type AppealStatus = "pending" | "accepted" | "rejected";
export type AppealDecisionVerdict = "accepted" | "rejected";

export interface AppealDecisionView {
  verdict: AppealDecisionVerdict;
  reason: string;
  decidedBy: string;
  decidedAt: string;
}

export interface AppealView {
  id: string;
  labId: string;
  submissionId: string;
  studentUserId: string;
  deductionId: string;
  constraintId: string;
  deductionAmount: number;
  status: AppealStatus;
  explanation: string;
  createdAt: string;
  decision: AppealDecisionView | null;
  scoreBefore?: number;
  scoreAfter?: number;
}

export interface AppealRepository {
  createAppeal(input: {
    submissionId: string;
    constraintId: string;
    studentUserId: string;
    explanation: string;
    now: Date;
  }): Promise<AppealView>;
  getAppealById(appealId: string): Promise<AppealView | null>;
  listByLab(input: {
    labId: string;
    studentUserId?: string;
  }): Promise<AppealView[]>;
  decideAppeal(input: {
    appealId: string;
    actorUserId: string;
    verdict: AppealDecisionVerdict;
    reason: string;
    now: Date;
  }): Promise<AppealView>;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505"
  );
}

export class DrizzleAppealRepository implements AppealRepository {
  constructor(private readonly db: Database) {}

  async createAppeal(input: {
    submissionId: string;
    constraintId: string;
    studentUserId: string;
    explanation: string;
    now: Date;
  }): Promise<AppealView> {
    return this.db.transaction(async (tx) => {
      const [submission] = await tx
        .select()
        .from(submissions)
        .where(eq(submissions.submissionId, input.submissionId));

      if (!submission || submission.studentUserId !== input.studentUserId) {
        throw new AppError(
          404,
          "Submission or deduction not found.",
          "not-found",
        );
      }

      const [publication] = await tx
        .select()
        .from(labPublications)
        .where(eq(labPublications.labId, submission.labId));

      if (!publication) {
        throw new AppError(
          409,
          "Appeals can only be submitted after the lab is published.",
          "results-not-published",
        );
      }

      if (
        input.now.getTime() >
        publication.publishedAt.getTime() + SEVEN_DAYS_MS
      ) {
        throw new AppError(
          409,
          "The 7-day appeal window for this lab has closed.",
          "appeal-window-closed",
        );
      }

      const [grade] = await tx
        .select()
        .from(grades)
        .where(
          and(
            eq(grades.labId, submission.labId),
            eq(grades.studentUserId, input.studentUserId),
            eq(grades.submissionId, submission.submissionId),
          ),
        );

      if (!grade) {
        throw new AppError(
          404,
          "Submission or deduction not found.",
          "not-found",
        );
      }

      const [deduction] = await tx
        .select()
        .from(deductions)
        .where(
          and(
            eq(deductions.gradeId, grade.gradeId),
            eq(deductions.constraintId, input.constraintId),
            eq(deductions.isActive, true),
          ),
        );

      if (!deduction) {
        throw new AppError(
          404,
          "Submission or deduction not found.",
          "not-found",
        );
      }

      const [existing] = await tx
        .select({ appealId: appeals.appealId })
        .from(appeals)
        .where(eq(appeals.deductionId, deduction.deductionId));

      if (existing) {
        throw new AppError(
          409,
          "This deduction has already been appealed.",
          "conflict",
        );
      }

      let created: typeof appeals.$inferSelect;
      try {
        [created] = await tx
          .insert(appeals)
          .values({
            deductionId: deduction.deductionId,
            studentUserId: input.studentUserId,
            explanation: input.explanation,
            status: "pending",
            createdAt: input.now,
          })
          .returning();
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new AppError(
            409,
            "This deduction has already been appealed.",
            "conflict",
          );
        }
        throw error;
      }

      await tx.insert(auditEvents).values({
        actorUserId: input.studentUserId,
        actorKind: "user",
        entityType: "appeal",
        entityId: created.appealId,
        action: "appeal.created",
        beforeState: null,
        afterState: {
          appealId: created.appealId,
          deductionId: deduction.deductionId,
          constraintId: deduction.constraintId,
          status: "pending",
        },
        createdAt: input.now,
      });

      return {
        id: created.appealId,
        labId: submission.labId,
        submissionId: submission.submissionId,
        studentUserId: input.studentUserId,
        deductionId: deduction.deductionId,
        constraintId: deduction.constraintId,
        deductionAmount: Number(deduction.amount),
        status: "pending",
        explanation: created.explanation,
        createdAt: created.createdAt.toISOString(),
        decision: null,
      };
    });
  }

  async getAppealById(appealId: string): Promise<AppealView | null> {
    const rows = await this.db
      .select({
        appeal: appeals,
        deduction: deductions,
        grade: grades,
      })
      .from(appeals)
      .innerJoin(deductions, eq(appeals.deductionId, deductions.deductionId))
      .innerJoin(grades, eq(deductions.gradeId, grades.gradeId))
      .where(eq(appeals.appealId, appealId));

    const row = rows[0];
    if (!row?.grade.submissionId) return null;

    const [adjustment] = await this.db
      .select()
      .from(gradeAdjustments)
      .where(eq(gradeAdjustments.appealId, appealId));

    return this.toView(row.appeal, row.deduction, row.grade, adjustment);
  }

  async listByLab(input: {
    labId: string;
    studentUserId?: string;
  }): Promise<AppealView[]> {
    const whereClause = input.studentUserId
      ? and(
          eq(grades.labId, input.labId),
          eq(appeals.studentUserId, input.studentUserId),
        )
      : eq(grades.labId, input.labId);

    const rows = await this.db
      .select({
        appeal: appeals,
        deduction: deductions,
        grade: grades,
      })
      .from(appeals)
      .innerJoin(deductions, eq(appeals.deductionId, deductions.deductionId))
      .innerJoin(grades, eq(deductions.gradeId, grades.gradeId))
      .where(whereClause)
      .orderBy(desc(appeals.createdAt));

    const results: AppealView[] = [];
    for (const row of rows) {
      if (!row.grade.submissionId) continue;
      const [adjustment] = await this.db
        .select()
        .from(gradeAdjustments)
        .where(eq(gradeAdjustments.appealId, row.appeal.appealId));
      results.push(
        this.toView(row.appeal, row.deduction, row.grade, adjustment),
      );
    }
    return results;
  }

  async decideAppeal(input: {
    appealId: string;
    actorUserId: string;
    verdict: AppealDecisionVerdict;
    reason: string;
    now: Date;
  }): Promise<AppealView> {
    return this.db.transaction(async (tx) => {
      const [appeal] = await tx
        .select()
        .from(appeals)
        .where(eq(appeals.appealId, input.appealId))
        .for("update");

      if (!appeal) {
        throw new AppError(404, "Appeal not found.", "not-found");
      }

      if (appeal.status !== "pending") {
        throw new AppError(
          409,
          "This appeal has already been decided and cannot be reopened.",
          "conflict",
        );
      }

      const [deduction] = await tx
        .select()
        .from(deductions)
        .where(eq(deductions.deductionId, appeal.deductionId))
        .for("update");

      if (!deduction) {
        throw new AppError(404, "Deduction not found.", "not-found");
      }

      const [grade] = await tx
        .select()
        .from(grades)
        .where(eq(grades.gradeId, deduction.gradeId))
        .for("update");

      if (!grade?.submissionId) {
        throw new AppError(404, "Grade not found.", "not-found");
      }

      const scoreBefore = Number(grade.score);
      let scoreAfter = scoreBefore;

      const [updatedAppeal] = await tx
        .update(appeals)
        .set({
          status: input.verdict,
          decidedByUserId: input.actorUserId,
          decidedAt: input.now,
          decisionReason: input.reason,
        })
        .where(eq(appeals.appealId, appeal.appealId))
        .returning();

      if (input.verdict === "accepted") {
        await tx
          .update(deductions)
          .set({
            isActive: false,
            removedAt: input.now,
          })
          .where(eq(deductions.deductionId, deduction.deductionId));

        const remaining = await tx
          .select()
          .from(deductions)
          .where(
            and(
              eq(deductions.gradeId, grade.gradeId),
              eq(deductions.isActive, true),
            ),
          );

        const remainingTotal = remaining.reduce(
          (sum, d) => sum + Number(d.amount),
          0,
        );
        scoreAfter = Math.max(0, Number(grade.baseScore) - remainingTotal);

        await tx
          .update(grades)
          .set({
            score: scoreAfter.toFixed(2),
            updatedAt: input.now,
            updatedByUserId: input.actorUserId,
          })
          .where(eq(grades.gradeId, grade.gradeId));

        await tx.insert(gradeAdjustments).values({
          gradeId: grade.gradeId,
          appealId: appeal.appealId,
          adjustmentType: "appeal_accepted",
          scoreBefore: scoreBefore.toFixed(2),
          scoreAfter: scoreAfter.toFixed(2),
          reason: input.reason,
          changedByUserId: input.actorUserId,
          createdAt: input.now,
        });
      }

      await tx.insert(auditEvents).values({
        actorUserId: input.actorUserId,
        actorKind: "user",
        entityType: "appeal",
        entityId: appeal.appealId,
        action:
          input.verdict === "accepted" ? "appeal.accepted" : "appeal.rejected",
        beforeState: {
          status: "pending",
          score: scoreBefore,
        },
        afterState: {
          status: input.verdict,
          score: scoreAfter,
          reason: input.reason,
        },
        createdAt: input.now,
      });

      return {
        id: updatedAppeal.appealId,
        labId: grade.labId,
        submissionId: grade.submissionId,
        studentUserId: updatedAppeal.studentUserId,
        deductionId: deduction.deductionId,
        constraintId: deduction.constraintId,
        deductionAmount: Number(deduction.amount),
        status: input.verdict,
        explanation: updatedAppeal.explanation,
        createdAt: updatedAppeal.createdAt.toISOString(),
        decision: {
          verdict: input.verdict,
          reason: input.reason,
          decidedBy: input.actorUserId,
          decidedAt: input.now.toISOString(),
        },
        scoreBefore,
        scoreAfter,
      };
    });
  }

  private toView(
    appeal: typeof appeals.$inferSelect,
    deduction: typeof deductions.$inferSelect,
    grade: typeof grades.$inferSelect,
    adjustment?: typeof gradeAdjustments.$inferSelect,
  ): AppealView {
    const decision: AppealDecisionView | null =
      appeal.status !== "pending" &&
      appeal.decidedByUserId &&
      appeal.decidedAt &&
      appeal.decisionReason
        ? {
            verdict: appeal.status as AppealDecisionVerdict,
            reason: appeal.decisionReason,
            decidedBy: appeal.decidedByUserId,
            decidedAt: appeal.decidedAt.toISOString(),
          }
        : null;

    return {
      id: appeal.appealId,
      labId: grade.labId,
      submissionId: grade.submissionId ?? "",
      studentUserId: appeal.studentUserId,
      deductionId: deduction.deductionId,
      constraintId: deduction.constraintId,
      deductionAmount: Number(deduction.amount),
      status: appeal.status as AppealStatus,
      explanation: appeal.explanation,
      createdAt: appeal.createdAt.toISOString(),
      decision,
      ...(adjustment
        ? {
            scoreBefore: Number(adjustment.scoreBefore),
            scoreAfter: Number(adjustment.scoreAfter),
          }
        : {}),
    };
  }
}
