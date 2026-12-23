import { AppError } from "../../libs/errors/app-error";
import type { LabService } from "../lab/lab.service";
import type { Evidence } from "../constraint-review/queue.service";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PublishedLabResult = {
  labId: string;
  status: "published";
  publishedAt: string;
};

export type StudentDeductionView = {
  constraintId: string;
  amount: number;
  reason: string;
  evidence: Evidence[];
};

export type StudentGradeView = {
  labId: string;
  published: boolean;
  publishedAt: string | null;
  grade: null | {
    submissionId?: string | null;
    baseScore: number;
    score: number;
    gradeSource: string;
  };
  deductions: StudentDeductionView[];
};

export interface PublishRepository {
  publish(input: {
    labId: string;
    actorUserId: string;
    now: Date;
  }): Promise<PublishedLabResult>;
  getStudentGrade(input: {
    labId: string;
    studentUserId: string;
  }): Promise<StudentGradeView>;
}

export class PublishService {
  constructor(
    private readonly repository: PublishRepository,
    private readonly labs: Pick<LabService, "getById">,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async publish(
    actor: {
      labId: string;
      userId: string;
      role: "TA" | "STU" | "ADMIN";
    },
    rawBody = "",
  ): Promise<PublishedLabResult> {
    if (actor.role !== "TA") {
      throw new AppError(
        403,
        "Only a TA assigned to the lab's class may publish it.",
        "forbidden",
      );
    }
    if (!UUID_REGEX.test(actor.labId)) {
      throw new AppError(
        404,
        "No lab is available for this TA to publish.",
        "lab-not-found",
      );
    }
    try {
      await this.labs.getById({
        labId: actor.labId,
        userId: actor.userId,
        role: actor.role,
      });
    } catch (error) {
      if (error instanceof AppError && error.status === 404) {
        throw new AppError(
          404,
          "No lab is available for this TA to publish.",
          "lab-not-found",
        );
      }
      throw error;
    }
    if (rawBody.length > 0) {
      throw new AppError(
        400,
        "This endpoint does not accept a request body.",
        "validation",
      );
    }
    return this.repository.publish({
      labId: actor.labId,
      actorUserId: actor.userId,
      now: this.now(),
    });
  }

  async getStudentGrade(actor: {
    labId: string;
    userId: string;
    role: "TA" | "STU" | "ADMIN";
  }): Promise<StudentGradeView> {
    if (actor.role !== "STU") {
      throw new AppError(
        403,
        "Only an enrolled student may view their grade.",
        "forbidden",
      );
    }
    if (!UUID_REGEX.test(actor.labId)) {
      throw new AppError(404, "Lab not found", "lab-not-found");
    }
    await this.labs.getById({
      labId: actor.labId,
      userId: actor.userId,
      role: actor.role,
    });
    return this.repository.getStudentGrade({
      labId: actor.labId,
      studentUserId: actor.userId,
    });
  }
}
