import { Elysia } from "elysia";
import { createReviewModule } from "./modules/constraint-review/queue.index";
import { ReviewService } from "./modules/constraint-review/queue.service";
import { DrizzleReviewRepository } from "./modules/constraint-review/queue.repository";
import { createCorsPlugin } from "./plugins/cors.plugin";
import { db, pool } from "./db/db";
import "dotenv/config";
import { openapi } from "@elysia/openapi";
import { createAuthModule } from "./modules/auth/auth.index";
import { createUserModule } from "./modules/user/user.index";
import { createClassModule } from "./modules/class/class.index";
import { createJwtPlugins } from "./plugins/jwt.plugin";
import { ClassRepository } from "./modules/class/class.repository";
import { UserRepository } from "./modules/user/user.repository";
import { UserService } from "./modules/user/user.service";
import { ClassService } from "./modules/class/class.service";
import { createLabModule } from "./modules/lab/lab.index";
import { DrizzleLabRepository } from "./modules/lab/lab.repository";
import { LabService } from "./modules/lab/lab.service";
import { createSubmissionModule } from "./modules/submissions/submission.index";
import { DrizzleSubmissionRepository } from "./modules/submissions/submission.repository";
import { SubmissionService } from "./modules/submissions/submission.service";
import { createPublishModule } from "./modules/publish/publish.index";
import { DrizzlePublishRepository } from "./modules/publish/publish.repository";
import { PublishService } from "./modules/publish/publish.service";
import { createAppealModule } from "./modules/appeal/index";
import { DrizzleAppealRepository } from "./modules/appeal/repository";
import { AppealService } from "./modules/appeal/service";
import { createVersionModule } from "./modules/version/version.index";
import { createUiModule } from "./modules/ui/ui.index";
import { createObservabilityModule } from "./modules/observability/ops.index";
import {
  createDefaultObservabilityHub,
  type ObservabilityHub,
} from "./modules/observability/telemetry";

interface AppDependencies {
  db?: typeof db;
  userService?: UserService;
  classService?: ClassService;
  labService?: LabService;
  submissionService?: SubmissionService;
  publishService?: PublishService;
  appealService?: AppealService;
  observability?: ObservabilityHub;
}
const loadEnv = (name: string) => {
  const env = process.env[name];
  if (!env) throw new Error(`Missing env ${name}`);
  return env;
};

export const createApp = (deps: AppDependencies = {}) => {
  const database = deps.db ?? db;
  const observability =
    deps.observability ?? createDefaultObservabilityHub("leetkob-api");

  const userRepository = new UserRepository(database);
  const userService = deps.userService ?? new UserService(userRepository);

  const jwtPlugins = createJwtPlugins({
    accessSecret: loadEnv("JWT_ACCESS_TOKEN"),
    refreshSecret: loadEnv("JWT_REFRESH_TOKEN"),
    userProvider: userService,
  });

  const classRepository = new ClassRepository(database);
  const classService =
    deps.classService ?? new ClassService(classRepository, userService);
  const labRepository = new DrizzleLabRepository(database);
  const labService =
    deps.labService ?? new LabService(labRepository, classService);
  const submissionRepository = new DrizzleSubmissionRepository(database);
  const submissionService =
    deps.submissionService ??
    new SubmissionService(submissionRepository, labService, classService);
  const publishRepository = new DrizzlePublishRepository(database);
  const publishService =
    deps.publishService ?? new PublishService(publishRepository, labService);
  const appealRepository = new DrizzleAppealRepository(database);
  const appealService =
    deps.appealService ?? new AppealService(appealRepository, labService);

  const reqTimings = new WeakMap<Request, number>();

  return new Elysia()
    .onRequest(({ request }) => {
      reqTimings.set(request, performance.now());
    })
    .onAfterResponse(({ request, set, responseValue }) => {
      const started = reqTimings.get(request) ?? performance.now();
      const durationMs = Math.max(0, Math.round(performance.now() - started));
      const url = new URL(request.url);
      if (url.pathname.startsWith("/ops") || url.pathname === "/metrics") {
        return;
      }
      const status =
        typeof set.status === "number"
          ? set.status
          : responseValue instanceof Response
            ? responseValue.status
            : 200;

      let submissionId: string | undefined;
      if (
        request.method === "POST" &&
        url.pathname.endsWith("/submissions") &&
        typeof set.headers.location === "string"
      ) {
        const match = set.headers.location.match(/\/submissions\/([^/]+)$/);
        if (match) submissionId = match[1];
      }

      observability.recordHttpRequest({
        method: request.method,
        path: url.pathname,
        status,
        durationMs,
        submissionId,
      });

      if (submissionId) {
        const span = observability.startSpan({
          traceId: submissionId,
          submissionId,
          name: "http.post_submission",
          attrs: { method: request.method, path: url.pathname, status },
        });
        span.end(status < 400 ? "ok" : "error", { durationMs });
        observability.logger.info("Submission accepted via HTTP", {
          submissionId,
          traceId: submissionId,
          attrs: { status, durationMs },
        });
      }
    })
    .use(createCorsPlugin())
    .use(openapi())
    .use(createVersionModule())
    .use(createUiModule())
    .use(createObservabilityModule({ hub: observability, pool }))
    .use(
      createAuthModule({
        userProvider: userService,
        accessJwt: jwtPlugins.accessJwt,
        refreshJwt: jwtPlugins.refreshJwt,
        jwtAuth: jwtPlugins.jwtAuth,
      }),
    )
    .use(
      createUserModule({
        userService: userService,
        jwtAuth: jwtPlugins.jwtAuth,
      }),
    )
    .use(
      createClassModule({
        classService: classService,
        jwtAuth: jwtPlugins.jwtAuth,
      }),
    )
    .use(createLabModule({ labService, jwtAuth: jwtPlugins.jwtAuth }))
    .use(
      createReviewModule({
        service: new ReviewService(new DrizzleReviewRepository(db), labService),
        jwtAuth: jwtPlugins.jwtAuth,
      }),
    )
    .use(
      createSubmissionModule({
        submissionService,
        jwtAuth: jwtPlugins.jwtAuth,
      }),
    )
    .use(
      createPublishModule({
        publishService,
        jwtAuth: jwtPlugins.jwtAuth,
      }),
    )
    .use(
      createAppealModule({
        appealService,
        jwtAuth: jwtPlugins.jwtAuth,
      }),
    );
};

export const app = createApp();
export type App = typeof app;

// import {
//   denyAllAuthenticator,
//   type Authenticator,
//   type Principal,
// } from "./plugins/auth.plugin";
// import {
//   InMemoryLabRepository,
//   type LabRepository,
// } from "./repositories/lab.repository";
//
// type AppDependencies = {
//   authenticate?: Authenticator;
//   labs?: LabRepository;
//   now?: () => Date;
// };
//
// type ProblemSlug =
//   | "authentication-required"
//   | "forbidden"
//   | "lab-not-found"
//   | "validation"
//   | "deadline-not-passed"
//   | "reviews-pending"
//   | "internal";
//
// const problemMetadata: Record<ProblemSlug, { status: number; title: string }> =
//   {
//     "authentication-required": {
//       status: 401,
//       title: "Authentication required",
//     },
//     forbidden: { status: 403, title: "Forbidden" },
//     "lab-not-found": { status: 404, title: "Lab not found" },
//     validation: { status: 400, title: "Invalid request" },
//     "deadline-not-passed": {
//       status: 409,
//       title: "Submission deadline has not passed",
//     },
//     "reviews-pending": { status: 409, title: "Reviews are still pending" },
//     internal: { status: 500, title: "Internal error" },
//   };
//
// function problem(slug: ProblemSlug, detail: string): Response {
//   const metadata = problemMetadata[slug];
//   return Response.json(
//     {
//       type: `https://leetkob.example/problems/${slug}`,
//       title: metadata.title,
//       status: metadata.status,
//       detail,
//     },
//     {
//       status: metadata.status,
//       headers: {
//         "content-type": "application/problem+json",
//         ...(slug === "authentication-required"
//           ? { "www-authenticate": "Bearer" }
//           : {}),
//       },
//     },
//   );
// }
//
// function publishedResponse(labId: number, publishedAt: string): Response {
//   return Response.json(
//     { labId, status: "published", publishedAt },
//     { status: 200, headers: { "content-type": "application/json" } },
//   );
// }
//
// function parseLabId(raw: string): number | null {
//   if (!/^[1-9]\d*$/.test(raw)) return null;
//   const id = Number(raw);
//   return Number.isSafeInteger(id) ? id : null;
// }
//
// function mayManageLab(principal: Principal, classId: number): boolean {
//   return principal.role === "ta" && principal.classIds.includes(classId);
// }
//
// export function createApp(dependencies: AppDependencies = {}) {
//   const authenticate = dependencies.authenticate ?? denyAllAuthenticator;
//   const labs = dependencies.labs ?? new InMemoryLabRepository();
//   const now = dependencies.now ?? (() => new Date());
//
//   return new Elysia()
//     .use(openapi())
//     .post("/api/v1/labs/:labId/publish", async ({ params, request }) => {
//       try {
//         const principal = await authenticate(
//           request.headers.get("authorization"),
//         );
//         if (!principal) {
//           return problem(
//             "authentication-required",
//             "Provide valid bearer credentials to publish this lab.",
//           );
//         }
//
//         if (principal.role !== "ta") {
//           return problem(
//             "forbidden",
//             "Only a TA assigned to the lab's class may publish it.",
//           );
//         }
//
//         const labId = parseLabId(params.labId);
//         const lab = labId === null ? null : labs.findById(labId);
//         if (!lab || !mayManageLab(principal, lab.classId)) {
//           return problem(
//             "lab-not-found",
//             "No lab is available for this TA to publish.",
//           );
//         }
//
//         if ((await request.text()).length > 0) {
//           return problem(
//             "validation",
//             "This endpoint does not accept a request body.",
//           );
//         }
//
//         if (lab.publishedAt) return publishedResponse(lab.id, lab.publishedAt);
//
//         const nowDate = now();
//         const deadline = Date.parse(lab.deadline);
//         if (!Number.isFinite(deadline)) {
//           return problem(
//             "internal",
//             "The lab could not be published. Please try again.",
//           );
//         }
//         if (nowDate.getTime() < deadline) {
//           return problem(
//             "deadline-not-passed",
//             "The lab can be published after its submission deadline.",
//           );
//         }
//
//         if (lab.pendingReviews > 0) {
//           return problem(
//             "reviews-pending",
//             "Resolve every review queue item before publishing.",
//           );
//         }
//
//         const publishedAt = nowDate.toISOString();
//         const published = labs.publish(lab.id, publishedAt);
//         if (!published) {
//           return problem(
//             "internal",
//             "The lab could not be published. Please try again.",
//           );
//         }
//         if (!published.publishedAt) {
//           return problem(
//             "internal",
//             "The lab could not be published. Please try again.",
//           );
//         }
//
//         return publishedResponse(published.id, published.publishedAt);
//       } catch {
//         return problem(
//           "internal",
//           "The lab could not be published. Please try again.",
//         );
//       }
//     });
// }
//
// // Production remains closed until a real authentication provider is configured.
// // Tests inject a deterministic authenticator and repository.
// export const app = createApp();
//
// export type App = ReturnType<typeof createApp>;
