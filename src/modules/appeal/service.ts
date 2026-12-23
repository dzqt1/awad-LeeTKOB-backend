import { AppError } from "../../libs/errors/app-error";
import type { LabService } from "../lab/lab.service";
import type {
  AppealDecisionVerdict,
  AppealRepository,
  AppealView,
} from "./repository";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class AppealService {
  constructor(
    private readonly repository: AppealRepository,
    private readonly labs: Pick<LabService, "getById">,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async createAppeal(input: {
    submissionId: string;
    constraintId: string;
    studentUserId: string;
    role: "ADMIN" | "TA" | "STU";
    explanation: string;
  }): Promise<AppealView> {
    if (input.role !== "STU") {
      throw new AppError(
        403,
        "Only the owning student may submit an appeal.",
        "forbidden",
      );
    }
    if (!UUID_REGEX.test(input.submissionId)) {
      throw new AppError(
        404,
        "Submission or deduction not found.",
        "not-found",
      );
    }
    const explanation = input.explanation.trim();
    if (explanation.length < 1 || explanation.length > 4000) {
      throw new AppError(
        400,
        "Appeal explanation must be between 1 and 4000 characters.",
        "validation",
      );
    }
    return this.repository.createAppeal({
      submissionId: input.submissionId,
      constraintId: input.constraintId.trim(),
      studentUserId: input.studentUserId,
      explanation,
      now: this.now(),
    });
  }

  async getAppeal(input: {
    appealId: string;
    userId: string;
    role: "ADMIN" | "TA" | "STU";
  }): Promise<AppealView> {
    if (!UUID_REGEX.test(input.appealId)) {
      throw new AppError(404, "Appeal not found.", "not-found");
    }
    const appeal = await this.repository.getAppealById(input.appealId);
    if (!appeal) {
      throw new AppError(404, "Appeal not found.", "not-found");
    }
    if (input.role === "STU") {
      if (appeal.studentUserId !== input.userId) {
        throw new AppError(404, "Appeal not found.", "not-found");
      }
      return appeal;
    }
    if (input.role === "TA") {
      await this.labs.getById({
        labId: appeal.labId,
        userId: input.userId,
        role: "TA",
      });
      return appeal;
    }
    throw new AppError(403, "Not allowed to view this appeal.", "forbidden");
  }

  async listLabAppeals(input: {
    labId: string;
    userId: string;
    role: "ADMIN" | "TA" | "STU";
  }): Promise<AppealView[]> {
    if (!UUID_REGEX.test(input.labId)) {
      throw new AppError(404, "Lab not found.", "lab-not-found");
    }
    if (input.role === "ADMIN") {
      throw new AppError(403, "Not allowed to list appeals.", "forbidden");
    }
    await this.labs.getById({
      labId: input.labId,
      userId: input.userId,
      role: input.role,
    });
    return this.repository.listByLab({
      labId: input.labId,
      ...(input.role === "STU" ? { studentUserId: input.userId } : {}),
    });
  }

  async decideAppeal(input: {
    appealId: string;
    userId: string;
    role: "ADMIN" | "TA" | "STU";
    verdict: string;
    reason: string;
  }): Promise<AppealView> {
    if (input.role !== "TA") {
      throw new AppError(
        403,
        "Only an assigned TA may decide an appeal.",
        "forbidden",
      );
    }
    if (!UUID_REGEX.test(input.appealId)) {
      throw new AppError(404, "Appeal not found.", "not-found");
    }
    if (input.verdict !== "accepted" && input.verdict !== "rejected") {
      throw new AppError(
        422,
        "Appeal verdict must be 'accepted' or 'rejected'.",
        "unprocessable",
      );
    }
    const reason = input.reason.trim();
    if (reason.length < 1 || reason.length > 2000) {
      throw new AppError(
        422,
        "Appeal decision reason must be between 1 and 2000 characters.",
        "unprocessable",
      );
    }

    const existing = await this.repository.getAppealById(input.appealId);
    if (!existing) {
      throw new AppError(404, "Appeal not found.", "not-found");
    }
    await this.labs.getById({
      labId: existing.labId,
      userId: input.userId,
      role: "TA",
    });

    return this.repository.decideAppeal({
      appealId: input.appealId,
      actorUserId: input.userId,
      verdict: input.verdict as AppealDecisionVerdict,
      reason,
      now: this.now(),
    });
  }
}
