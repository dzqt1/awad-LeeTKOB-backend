/**
 * LeeTKOB PA#5 Load Test — 80 distinct student accounts submitting within 10 seconds.
 *
 * Required environment variables:
 *   BASE_URL          e.g. https://leetkob.example.com
 *   ADMIN_EMAIL       Admin account email (creates class & assigns TA)
 *   ADMIN_PASSWORD    Admin password
 *   TA_EMAIL          TA account email (creates lab)
 *   TA_PASSWORD       TA password
 *
 * Optional environment variables:
 *   STUDENT_COUNT     Default: 80
 *   STUDENT_PREFIX    Default: loadtest-student
 *   STUDENT_PASSWORD  Default: LoadTestPass123!
 *   OBSERVER_USERNAME Read-only observability username (to read model calls & cost)
 *   OBSERVER_PASSWORD Read-only observability password
 *   MAX_WAIT_MS       Default: 900000 (15 minutes)
 *   BURST_WINDOW_MS   Default: 9000 (spread 80 requests within <= 10s)
 */

const BASE_URL = (process.env.BASE_URL ?? "").replace(/\/+$/, "");
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? "";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? "";
const TA_EMAIL = process.env.TA_EMAIL ?? "";
const TA_PASSWORD = process.env.TA_PASSWORD ?? "";
const STUDENT_COUNT = Number(process.env.STUDENT_COUNT ?? 80);
const STUDENT_PREFIX = process.env.STUDENT_PREFIX ?? "loadtest-stu";
const STUDENT_PASSWORD = process.env.STUDENT_PASSWORD ?? "LoadTestPass123!";
const OBSERVER_USERNAME = process.env.OBSERVER_USERNAME ?? "";
const OBSERVER_PASSWORD = process.env.OBSERVER_PASSWORD ?? "";
const MAX_WAIT_MS = Number(process.env.MAX_WAIT_MS ?? 900_000);
const BURST_WINDOW_MS = Math.min(
  9_500,
  Number(process.env.BURST_WINDOW_MS ?? 6_000),
);

if (!BASE_URL || !ADMIN_EMAIL || !ADMIN_PASSWORD || !TA_EMAIL || !TA_PASSWORD) {
  console.error(
    "Missing required env vars: BASE_URL, ADMIN_EMAIL, ADMIN_PASSWORD, TA_EMAIL, TA_PASSWORD",
  );
  process.exit(1);
}

const SAMPLE_CPP = `#include <iostream>
#include <vector>
void merge_sort(std::vector<int>& a, int l, int r) {
  if (r - l <= 1) return;
  int m = l + (r - l) / 2;
  merge_sort(a, l, m);
  merge_sort(a, m, r);
  std::vector<int> tmp;
  int i = l, j = m;
  while (i < m && j < r) tmp.push_back(a[i] <= a[j] ? a[i++] : a[j++]);
  while (i < m) tmp.push_back(a[i++]);
  while (j < r) tmp.push_back(a[j++]);
  for (int k = 0; k < (int)tmp.size(); ++k) a[l + k] = tmp[k];
}
int main() {
  int n;
  if (!(std::cin >> n)) return 0;
  std::vector<int> a(n);
  for (int i = 0; i < n; ++i) std::cin >> a[i];
  merge_sort(a, 0, n);
  for (int i = 0; i < n; ++i) std::cout << a[i] << (i + 1 == n ? "\\n" : " ");
  return 0;
}
`;

async function requestJson(
  path: string,
  options: {
    method?: string;
    token?: string;
    basicAuth?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {},
) {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.basicAuth) headers.authorization = `Basic ${options.basicAuth}`;
  if (options.body !== undefined) headers["content-type"] = "application/json";

  const res = await fetch(`${BASE_URL}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

async function login(
  email: string,
  password: string,
): Promise<{ token: string; userId: string }> {
  const res = await requestJson("/auth/login", {
    method: "POST",
    body: { email, password },
  });
  if (res.status !== 200 || !res.json) {
    throw new Error(`Login failed for ${email}: HTTP ${res.status} ${res.text}`);
  }
  const tokensObj = res.json.tokens as Record<string, unknown> | undefined;
  const userObj = res.json.user as Record<string, unknown> | undefined;
  const token = (tokensObj?.accessToken ??
    res.json.accessToken ??
    res.json.token) as string | undefined;
  const userId = String(userObj?.userId ?? res.json.userId ?? "");
  if (!token) throw new Error(`No accessToken returned for ${email}`);
  return { token, userId };
}

async function signupOrLoginStudent(index: number) {
  const email = `${STUDENT_PREFIX}-${String(index).padStart(3, "0")}@loadtest.leetkob.local`;
  const displayName = `Load Student ${index}`;
  const signup = await requestJson("/auth/signup", {
    method: "POST",
    body: { email, password: STUDENT_PASSWORD, displayName },
  });
  if (signup.status !== 201 && signup.status !== 200 && signup.status !== 409) {
    throw new Error(
      `Student signup failed (${email}): HTTP ${signup.status} ${signup.text}`,
    );
  }
  const { token } = await login(email, STUDENT_PASSWORD);
  return { index, email, token };
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return Math.round(sorted[idx]);
}

async function readOpsMetrics(basicAuth: string | null) {
  if (!basicAuth) return null;
  const res = await requestJson("/ops/api/dashboard", { basicAuth });
  if (res.status !== 200 || !res.json) return null;
  return res.json as {
    model?: { calls?: number; totalSpendUsd?: number };
  };
}

async function main() {
  const runId = Date.now();
  const basicAuth =
    OBSERVER_USERNAME && OBSERVER_PASSWORD
      ? Buffer.from(`${OBSERVER_USERNAME}:${OBSERVER_PASSWORD}`).toString(
          "base64",
        )
      : null;

  console.log(`Starting LeeTKOB load test against ${BASE_URL}`);
  const versionRes = await requestJson("/version");
  console.log(
    `Target version: ${versionRes.status === 200 ? JSON.stringify(versionRes.json) : "unavailable"}`,
  );

  const { token: adminToken } = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
  const { token: taToken, userId: taUserId } = await login(
    TA_EMAIL,
    TA_PASSWORD,
  );

  // 1. Create class, assign TA, create lab.
  const clsRes = await requestJson("/classes", {
    method: "POST",
    token: adminToken,
    body: { className: `PA5 Load Test ${runId}` },
  });
  if (clsRes.status !== 201 && clsRes.status !== 200) {
    throw new Error(`Create class failed: HTTP ${clsRes.status} ${clsRes.text}`);
  }
  const clsObj = (clsRes.json?.class ?? clsRes.json) as Record<string, unknown>;
  const classId = (clsObj.classId ?? clsObj.id) as string;
  const invitationCode = (clsObj.invitationCode ??
    clsObj.inviteCode) as string;

  const assignRes = await requestJson(`/classes/${classId}/tas/${taUserId}`, {
    method: "PUT",
    token: adminToken,
  });
  if (assignRes.status >= 400 && assignRes.status !== 409) {
    throw new Error(
      `Assign TA failed: HTTP ${assignRes.status} ${assignRes.text}`,
    );
  }

  const now = Date.now();
  const labRes = await requestJson(`/classes/${classId}/labs`, {
    method: "POST",
    token: taToken,
    body: {
      title: `Load Test Lab ${runId}`,
      statement: "Sort N integers in ascending order using merge sort.",
      opensAt: new Date(now - 60_000).toISOString(),
      deadlineAt: new Date(now + 3_600_000).toISOString(),
      constraints: [
        { id: "C1", text: "Do not call std::sort.", deduction: 3 },
        { id: "C2", text: "Implement merge sort recursively.", deduction: 4 },
      ],
      limits: { cpuSeconds: 1, memoryMb: 256 },
      tests: [
        { input: "5\n5 4 3 2 1\n", expectedOutput: "1 2 3 4 5\n" },
        { input: "3\n10 -2 7\n", expectedOutput: "-2 7 10\n" },
      ],
    },
  });
  if (labRes.status !== 201 && labRes.status !== 200) {
    throw new Error(`Create lab failed: HTTP ${labRes.status} ${labRes.text}`);
  }
  const labObj = (labRes.json?.lab ?? labRes.json) as Record<string, unknown>;
  const labId = (labObj.labId ?? labObj.id) as string;

  // 2. Provision & enroll STUDENT_COUNT distinct students before the 10s burst.
  console.log(
    `Provisioning and enrolling ${STUDENT_COUNT} distinct student accounts...`,
  );
  const students: Array<{ index: number; email: string; token: string }> = [];
  for (let i = 1; i <= STUDENT_COUNT; i++) {
    const stu = await signupOrLoginStudent(i);
    const joinRes = await requestJson("/classes/join", {
      method: "POST",
      token: stu.token,
      body: { invitationCode },
    });
    if (joinRes.status >= 400 && joinRes.status !== 409) {
      throw new Error(
        `Student ${i} join failed: HTTP ${joinRes.status} ${joinRes.text}`,
      );
    }
    students.push(stu);
  }

  const opsBefore = await readOpsMetrics(basicAuth);

  // 3. Fire all STUDENT_COUNT submissions within <= 10 seconds!
  console.log(
    `Firing ${STUDENT_COUNT} submissions within ${BURST_WINDOW_MS}ms...`,
  );
  const burstStart = performance.now();
  const statusCounts = new Map<number, number>();
  const accepted: Array<{
    studentIndex: number;
    token: string;
    submissionId: string;
    submittedAt: number;
  }> = [];
  const failed: Array<{ studentIndex: number; status: number }> = [];
  const idempotencyKeys = new Map<number, string>();

  await Promise.all(
    students.map(async (stu, idx) => {
      const staggerMs = Math.floor((idx / STUDENT_COUNT) * BURST_WINDOW_MS);
      await Bun.sleep(staggerMs);
      const key = `load-${runId}-stu-${stu.index}`;
      idempotencyKeys.set(stu.index, key);
      const submittedAt = performance.now();

      for (let attempt = 1; attempt <= 6; attempt++) {
        const res = await requestJson(`/labs/${labId}/submissions`, {
          method: "POST",
          token: stu.token,
          headers: { "Idempotency-Key": key },
          body: { source: SAMPLE_CPP },
        });
        statusCounts.set(res.status, (statusCounts.get(res.status) ?? 0) + 1);
        if (res.status === 202 || res.status === 200) {
          const sub = (res.json?.submission ?? res.json) as Record<
            string,
            unknown
          >;
          accepted.push({
            studentIndex: stu.index,
            token: stu.token,
            submissionId: String(sub.id),
            submittedAt,
          });
          return;
        }
        if (res.status === 429 && attempt < 6) {
          await Bun.sleep(250 * attempt);
          continue;
        }
        failed.push({ studentIndex: stu.index, status: res.status });
        return;
      }
    }),
  );

  const burstDurationMs = Math.round(performance.now() - burstStart);
  const uniqueSubmissionIds = new Set(accepted.map((a) => a.submissionId));
  const duplicateCount = accepted.length - uniqueSubmissionIds.size;

  console.log(
    `Burst completed in ${burstDurationMs}ms: accepted=${accepted.length}/${STUDENT_COUNT}, failed=${failed.length}, duplicates=${duplicateCount}`,
  );

  // 4. Poll until all accepted submissions reach a terminal judge state (or MAX_WAIT_MS).
  const completedLatenciesMs: number[] = [];
  const verdicts = new Map<string, number>();
  const pending = new Map(accepted.map((a) => [a.submissionId, a]));

  const deadline = performance.now() + MAX_WAIT_MS;
  while (pending.size > 0 && performance.now() < deadline) {
    await Promise.all(
      [...pending.values()].map(async (item) => {
        const res = await requestJson(`/submissions/${item.submissionId}`, {
          token: item.token,
        });
        if (res.status !== 200 || !res.json) return;
        const sub = (res.json.submission ?? res.json) as {
          status?: string;
          overallVerdict?: string | null;
        };
        if (sub.status === "finished" || sub.status === "failed") {
          const latencyMs = Math.round(performance.now() - item.submittedAt);
          completedLatenciesMs.push(latencyMs);
          const v = sub.overallVerdict ?? sub.status;
          verdicts.set(v, (verdicts.get(v) ?? 0) + 1);
          pending.delete(item.submissionId);
        }
      }),
    );
    if (pending.size > 0) await Bun.sleep(1000);
  }

  const queueDrainMs = Math.round(performance.now() - burstStart);
  const opsAfter = await readOpsMetrics(basicAuth);

  const modelCallsDelta =
    opsBefore?.model?.calls !== undefined &&
    opsAfter?.model?.calls !== undefined
      ? Math.max(0, opsAfter.model.calls - opsBefore.model.calls)
      : null;
  const modelSpendDeltaUsd =
    opsBefore?.model?.totalSpendUsd !== undefined &&
    opsAfter?.model?.totalSpendUsd !== undefined
      ? Number(
          Math.max(
            0,
            opsAfter.model.totalSpendUsd - opsBefore.model.totalSpendUsd,
          ).toFixed(6),
        )
      : null;

  const report = {
    runAt: new Date().toISOString(),
    baseUrl: BASE_URL,
    labId,
    studentCount: STUDENT_COUNT,
    burstDurationMs,
    acceptedCount: accepted.length,
    finalJudgeResultCount: completedLatenciesMs.length,
    stillPendingCount: pending.size,
    failedCount: failed.length,
    failuresByStatus: Object.fromEntries(
      failed.reduce((acc, f) => {
        acc.set(String(f.status), (acc.get(String(f.status)) ?? 0) + 1);
        return acc;
      }, new Map<string, number>()),
    ),
    httpStatusCounts: Object.fromEntries(
      [...statusCounts.entries()].map(([k, v]) => [String(k), v]),
    ),
    createdTwiceCount: duplicateCount,
    verdicts: Object.fromEntries(verdicts.entries()),
    submitToJudgeLatencyMs: {
      p50: percentile(completedLatenciesMs, 50),
      p95: percentile(completedLatenciesMs, 95),
    },
    queueDrainMs,
    modelCalls: modelCallsDelta ?? "unavailable (provide OBSERVER_USERNAME/PASSWORD)",
    modelCostUsd:
      modelSpendDeltaUsd ?? "unavailable (provide OBSERVER_USERNAME/PASSWORD)",
  };

  console.log("\n=== PA5 LOAD TEST REPORT ===");
  console.log(JSON.stringify(report, null, 2));

  if (
    accepted.length !== STUDENT_COUNT ||
    completedLatenciesMs.length !== STUDENT_COUNT ||
    duplicateCount > 0 ||
    failed.length > 0
  ) {
    process.exitCode = 1;
  }
}

await main();
