import { Elysia } from "elysia";
import { mapApiError } from "../../libs/errors/problem-details";
import type { JwtPlugins } from "../../plugins/jwt.plugin";
import { rbac } from "../../plugins/role.plugin";
import * as SubmissionModel from "./submission.model";
import type { SubmissionService } from "./submission.service";

export const createSubmissionModule = (deps: {
  submissionService: SubmissionService;
  jwtAuth: JwtPlugins["jwtAuth"];
  ssePollIntervalMs?: number;
  sseHeartbeatMs?: number;
}) => {
  const pollIntervalMs = deps.ssePollIntervalMs ?? 350;
  const heartbeatMs = deps.sseHeartbeatMs ?? 15_000;

  const handleEvents = async ({
    jwtPayload,
    params,
    request,
  }: {
    jwtPayload: { userId: string; role: "ADMIN" | "TA" | "STU" };
    params: { submissionId: string };
    request: Request;
  }) => {
    // Authenticate & authorize before establishing the SSE stream.
    const initial = await deps.submissionService.getOwn({
      submissionId: params.submissionId,
      studentUserId: jwtPayload.userId,
    });

    const encoder = new TextEncoder();
    const isTerminal = (status: string) =>
      status === "finished" || status === "failed";
    const fingerprint = (snap: typeof initial) =>
      `${snap.status}|${snap.overallVerdict ?? ""}|${snap.tests.length}`;

    let closed = false;
    let pollTimer: ReturnType<typeof setInterval> | undefined;
    let heartbeatTimer: ReturnType<typeof setInterval> | undefined;

    const cleanup = () => {
      closed = true;
      if (pollTimer) clearInterval(pollTimer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
    };

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let version = 1;
        let lastKey = fingerprint(initial);

        const sendEvent = (event: string, data: unknown) => {
          if (closed) return;
          controller.enqueue(
            encoder.encode(
              `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
            ),
          );
        };

        sendEvent("submission.snapshot", { ...initial, version });

        if (isTerminal(initial.status)) {
          cleanup();
          controller.close();
          return;
        }

        request.signal.addEventListener("abort", () => {
          cleanup();
          try {
            controller.close();
          } catch {
            // Stream already closed.
          }
        });

        heartbeatTimer = setInterval(() => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(": heartbeat\n\n"));
          } catch {
            cleanup();
          }
        }, heartbeatMs);

        pollTimer = setInterval(() => {
          if (closed) return;
          void deps.submissionService
            .getOwn({
              submissionId: params.submissionId,
              studentUserId: jwtPayload.userId,
            })
            .then((next) => {
              if (closed) return;
              const nextKey = fingerprint(next);
              if (nextKey !== lastKey) {
                lastKey = nextKey;
                version += 1;
                sendEvent("submission.updated", { ...next, version });
              }
              if (isTerminal(next.status)) {
                cleanup();
                controller.close();
              }
            })
            .catch(() => {
              cleanup();
              try {
                controller.close();
              } catch {
                // Stream already closed.
              }
            });
        }, pollIntervalMs);
      },
      cancel() {
        cleanup();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      },
    });
  };

  return new Elysia({ prefix: "/" })
    .use(deps.jwtAuth)
    .use(rbac)
    .onError(({ error, set }) => mapApiError(error, set))
    .post(
      "/labs/:labId/submissions",
      {
        jwtAuth: "access",
        rbac: ["STU"],
        params: SubmissionModel.CreateSubmissionSchema.Params,
        body: SubmissionModel.CreateSubmissionSchema.Body,
      },
      async ({ jwtPayload, params, body, request, set }) => {
        const submission = await deps.submissionService.submit({
          labId: params.labId,
          studentUserId: jwtPayload.userId,
          role: jwtPayload.role,
          source: body.source,
          idempotencyKey: request.headers.get("idempotency-key"),
        });
        set.status = 202;
        set.headers.location = `/submissions/${submission.id}`;
        return { submission };
      },
    )
    .get(
      "/submissions/:submissionId",
      {
        jwtAuth: "access",
        rbac: ["STU"],
        params: SubmissionModel.GetSubmissionSchema.Params,
      },
      async ({ jwtPayload, params }) => ({
        submission: await deps.submissionService.getOwn({
          submissionId: params.submissionId,
          studentUserId: jwtPayload.userId,
        }),
      }),
    )
    .get(
      "/submissions/:submissionId/events",
      {
        jwtAuth: "access",
        rbac: ["STU"],
        params: SubmissionModel.GetSubmissionSchema.Params,
      },
      handleEvents,
    )
    .get(
      "/api/v1/submissions/:submissionId/events",
      {
        jwtAuth: "access",
        rbac: ["STU"],
        params: SubmissionModel.GetSubmissionSchema.Params,
      },
      handleEvents,
    );
};
