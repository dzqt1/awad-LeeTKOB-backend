import { t } from "elysia";

export const CreateAppealSchema = {
  Params: t.Object({
    submissionId: t.String({ minLength: 1 }),
    constraintId: t.String({ minLength: 1 }),
  }),
  Body: t.Object({
    explanation: t.String(),
  }),
};

export const AppealIdParamSchema = t.Object({
  appealId: t.String({ minLength: 1 }),
});

export const LabAppealsParamSchema = t.Object({
  labId: t.String({ minLength: 1 }),
});

export const DecideAppealSchema = {
  Params: AppealIdParamSchema,
  Body: t.Object({
    verdict: t.String(),
    reason: t.String(),
  }),
};
