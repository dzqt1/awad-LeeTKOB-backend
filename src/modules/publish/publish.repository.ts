import { and, desc, eq, isNull, lt } from "drizzle-orm";
import type { Database } from "../../db/db";
import { classStudents } from "../../db/schema/classes.schema";
import {
  deductions,
  grades,
  labPublications,
} from "../../db/schema/grades.schema";
import { labConstraints, labs } from "../../db/schema/labs.schema";
import { submissions } from "../../db/schema/submissions.schema";
import { AppError } from "../../libs/errors/app-error";
import { loadReviewQueue } from "../constraint-review/queue.repository";
import type { Evidence } from "../constraint-review/queue.service";
import type {
  PublishedLabResult,
  PublishRepository,
  StudentGradeView,
} from "./publish.service";

export class DrizzlePublishRepository implements PublishRepository {
  constructor(private readonly db: Database) {}

  async publish(input: {
    labId: string;
    actorUserId: string;
    now: Date;
  }): Promise<PublishedLabResult> {
    return this.db.transaction(async (tx) => {
      const [lab] = await tx
        .select()
        .from(labs)
        .where(eq(labs.labId, input.labId))
        .for("update");
      if (!lab) {
        throw new AppError(
          404,
          "No lab is available for this TA to publish.",
          "lab-not-found",
        );
      }

      const [existing] = await tx
        .select()
        .from(labPublications)
        .where(eq(labPublications.labId, input.labId));
      if (existing) {
        return {
          labId: input.labId,
          status: "published",
          publishedAt: existing.publishedAt.toISOString(),
        };
      }

      if (input.now.getTime() < lab.deadlineAt.getTime()) {
        throw new AppError(
          409,
          "The lab can be published after its submission deadline.",
          "deadline-not-passed",
        );
      }

      const reviewRows = await loadReviewQueue(tx, input.labId);
      const pendingRequired = reviewRows.filter(
        (row) => row.required && !row.decision,
      );
      if (pendingRequired.length > 0) {
        throw new AppError(
          409,
          "Resolve every review queue item before publishing.",
          "reviews-pending",
        );
      }

      // Load active constraint revisions so deductions reference exact TA revisions.
      const activeConstraints = await tx
        .select({
          constraintId: labConstraints.constraintId,
          currentRevisionId: labConstraints.currentRevisionId,
        })
        .from(labConstraints)
        .where(
          and(
            eq(labConstraints.labId, input.labId),
            eq(labConstraints.isActive, true),
          ),
        );
      const revisionByConstraint = new Map(
        activeConstraints.map((c) => [c.constraintId, c.currentRevisionId]),
      );

      // Load enrolled students and their latest on-time submission.
      const enrolled = await tx
        .select({ studentUserId: classStudents.studentUserId })
        .from(classStudents)
        .where(
          and(
            eq(classStudents.classId, lab.classId),
            isNull(classStudents.leftAt),
          ),
        );

      const onTimeSubmissions = await tx
        .select()
        .from(submissions)
        .where(
          and(
            eq(submissions.labId, input.labId),
            lt(submissions.receivedAt, lab.deadlineAt),
          ),
        )
        .orderBy(desc(submissions.receivedAt), desc(submissions.submissionId));

      const latestByStudent = new Map<
        string,
        (typeof onTimeSubmissions)[number]
      >();
      for (const sub of onTimeSubmissions) {
        if (!latestByStudent.has(sub.studentUserId)) {
          latestByStudent.set(sub.studentUserId, sub);
        }
      }

      // Group TA-confirmed violations by submissionId.
      // Only TA decisions count; model proposals never write marks.
      const violationsBySubmission = new Map<string, typeof reviewRows>();
      for (const row of reviewRows) {
        if (row.decision?.verdict === "violation") {
          const list = violationsBySubmission.get(row.submissionId) ?? [];
          list.push(row);
          violationsBySubmission.set(row.submissionId, list);
        }
      }

      for (const { studentUserId } of enrolled) {
        const latest = latestByStudent.get(studentUserId);
        if (!latest) {
          await tx.insert(grades).values({
            labId: input.labId,
            studentUserId,
            submissionId: null,
            baseScore: "0.00",
            score: "0.00",
            gradeSource: "no_submission_default",
            updatedAt: input.now,
            updatedByUserId: input.actorUserId,
          });
          continue;
        }

        if (latest.overallVerdict !== "AC") {
          await tx.insert(grades).values({
            labId: input.labId,
            studentUserId,
            submissionId: latest.submissionId,
            baseScore: "0.00",
            score: "0.00",
            gradeSource: "non_ac_default",
            updatedAt: input.now,
            updatedByUserId: input.actorUserId,
          });
          continue;
        }

        const confirmedViolations =
          violationsBySubmission.get(latest.submissionId) ?? [];
        const totalDeduction = confirmedViolations.reduce(
          (sum, row) => sum + Number(row.deduction),
          0,
        );
        const finalScore = Math.max(0, 10 - totalDeduction);

        const [createdGrade] = await tx
          .insert(grades)
          .values({
            labId: input.labId,
            studentUserId,
            submissionId: latest.submissionId,
            baseScore: "10.00",
            score: finalScore.toFixed(2),
            gradeSource: "accepted_formula",
            updatedAt: input.now,
            updatedByUserId: input.actorUserId,
          })
          .returning({ gradeId: grades.gradeId });

        for (const row of confirmedViolations) {
          const revisionId = revisionByConstraint.get(row.constraintId);
          if (!revisionId || !row.decision) continue;
          await tx.insert(deductions).values({
            gradeId: createdGrade.gradeId,
            constraintId: row.constraintId,
            constraintRevisionId: revisionId,
            amount: Number(row.deduction).toFixed(2),
            reason: row.decision.reason,
            evidence: row.decision.evidence,
            isActive: true,
            createdAt: input.now,
            removedAt: null,
          });
        }
      }

      await tx.insert(labPublications).values({
        labId: input.labId,
        publishedByUserId: input.actorUserId,
        publishedAt: input.now,
        createdAt: input.now,
      });

      return {
        labId: input.labId,
        status: "published",
        publishedAt: input.now.toISOString(),
      };
    });
  }

  async getStudentGrade(input: {
    labId: string;
    studentUserId: string;
  }): Promise<StudentGradeView> {
    const [publication] = await this.db
      .select()
      .from(labPublications)
      .where(eq(labPublications.labId, input.labId));

    // Publish is the only action that makes grades and deductions visible to students.
    if (!publication) {
      return {
        labId: input.labId,
        published: false,
        publishedAt: null,
        grade: null,
        deductions: [],
      };
    }

    const [grade] = await this.db
      .select()
      .from(grades)
      .where(
        and(
          eq(grades.labId, input.labId),
          eq(grades.studentUserId, input.studentUserId),
        ),
      );

    if (!grade) {
      return {
        labId: input.labId,
        published: true,
        publishedAt: publication.publishedAt.toISOString(),
        grade: null,
        deductions: [],
      };
    }

    const activeDeductions = await this.db
      .select()
      .from(deductions)
      .where(
        and(
          eq(deductions.gradeId, grade.gradeId),
          eq(deductions.isActive, true),
        ),
      );

    return {
      labId: input.labId,
      published: true,
      publishedAt: publication.publishedAt.toISOString(),
      grade: {
        submissionId: grade.submissionId,
        baseScore: Number(grade.baseScore),
        score: Number(grade.score),
        gradeSource: grade.gradeSource,
      },
      deductions: activeDeductions.map((d) => ({
        constraintId: d.constraintId,
        amount: Number(d.amount),
        reason: d.reason,
        evidence: d.evidence as Evidence[],
      })),
    };
  }
}
