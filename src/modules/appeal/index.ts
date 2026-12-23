import { Elysia } from "elysia";
import { mapApiError } from "../../libs/errors/problem-details";
import type { JwtPlugins } from "../../plugins/jwt.plugin";
import { rbac } from "../../plugins/role.plugin";
import * as AppealModel from "./model";
import type { AppealService } from "./service";

export const createAppealModule = (deps: {
  appealService: AppealService;
  jwtAuth: JwtPlugins["jwtAuth"];
}) => {
  const handleCreate = async ({
    jwtPayload,
    params,
    body,
    set,
  }: {
    jwtPayload: { userId: string; role: "ADMIN" | "TA" | "STU" };
    params: { submissionId: string; constraintId: string };
    body: { explanation: string };
    set: {
      status?: number | string;
      headers: Record<string, string | number | string[]>;
    };
  }) => {
    const appeal = await deps.appealService.createAppeal({
      submissionId: params.submissionId,
      constraintId: params.constraintId,
      studentUserId: jwtPayload.userId,
      role: jwtPayload.role,
      explanation: body.explanation,
    });
    set.status = 201;
    set.headers.location = `/appeals/${appeal.id}`;
    return { appeal };
  };

  const handleGet = async ({
    jwtPayload,
    params,
  }: {
    jwtPayload: { userId: string; role: "ADMIN" | "TA" | "STU" };
    params: { appealId: string };
  }) => ({
    appeal: await deps.appealService.getAppeal({
      appealId: params.appealId,
      userId: jwtPayload.userId,
      role: jwtPayload.role,
    }),
  });

  const handleListByLab = async ({
    jwtPayload,
    params,
  }: {
    jwtPayload: { userId: string; role: "ADMIN" | "TA" | "STU" };
    params: { labId: string };
  }) => ({
    items: await deps.appealService.listLabAppeals({
      labId: params.labId,
      userId: jwtPayload.userId,
      role: jwtPayload.role,
    }),
  });

  const handleDecide = async ({
    jwtPayload,
    params,
    body,
  }: {
    jwtPayload: { userId: string; role: "ADMIN" | "TA" | "STU" };
    params: { appealId: string };
    body: { verdict: string; reason: string };
  }) => ({
    appeal: await deps.appealService.decideAppeal({
      appealId: params.appealId,
      userId: jwtPayload.userId,
      role: jwtPayload.role,
      verdict: body.verdict,
      reason: body.reason,
    }),
  });

  return new Elysia()
    .use(deps.jwtAuth)
    .use(rbac)
    .onError(({ error, set }) => mapApiError(error, set))
    .post(
      "/submissions/:submissionId/deductions/:constraintId/appeals",
      {
        jwtAuth: "access",
        rbac: ["STU"],
        params: AppealModel.CreateAppealSchema.Params,
        body: AppealModel.CreateAppealSchema.Body,
      },
      handleCreate,
    )
    .post(
      "/api/v1/submissions/:submissionId/deductions/:constraintId/appeals",
      {
        jwtAuth: "access",
        rbac: ["STU"],
        params: AppealModel.CreateAppealSchema.Params,
        body: AppealModel.CreateAppealSchema.Body,
      },
      handleCreate,
    )
    .get(
      "/appeals/:appealId",
      {
        jwtAuth: "access",
        rbac: ["STU", "TA"],
        params: AppealModel.AppealIdParamSchema,
      },
      handleGet,
    )
    .get(
      "/api/v1/appeals/:appealId",
      {
        jwtAuth: "access",
        rbac: ["STU", "TA"],
        params: AppealModel.AppealIdParamSchema,
      },
      handleGet,
    )
    .get(
      "/labs/:labId/appeals",
      {
        jwtAuth: "access",
        rbac: ["STU", "TA"],
        params: AppealModel.LabAppealsParamSchema,
      },
      handleListByLab,
    )
    .get(
      "/api/v1/labs/:labId/appeals",
      {
        jwtAuth: "access",
        rbac: ["STU", "TA"],
        params: AppealModel.LabAppealsParamSchema,
      },
      handleListByLab,
    )
    .put(
      "/appeals/:appealId/decision",
      {
        jwtAuth: "access",
        rbac: ["TA"],
        params: AppealModel.DecideAppealSchema.Params,
        body: AppealModel.DecideAppealSchema.Body,
      },
      handleDecide,
    )
    .put(
      "/api/v1/appeals/:appealId/decision",
      {
        jwtAuth: "access",
        rbac: ["TA"],
        params: AppealModel.DecideAppealSchema.Params,
        body: AppealModel.DecideAppealSchema.Body,
      },
      handleDecide,
    );
};
