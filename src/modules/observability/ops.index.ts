import { Elysia } from "elysia";
import type { Pool } from "pg";
import type { ObservabilityHub } from "./telemetry";

function checkObserverAuth(request: Request): boolean {
  const expectedUser = process.env.OBSERVER_USERNAME ?? "observer";
  const expectedPass =
    process.env.OBSERVER_PASSWORD ?? "leetkob-readonly-observer";

  const auth = request.headers.get("authorization") ?? "";
  if (auth.startsWith("Basic ")) {
    const decoded = Buffer.from(auth.slice(6), "base64").toString("utf8");
    const sep = decoded.indexOf(":");
    if (sep !== -1) {
      const user = decoded.slice(0, sep);
      const pass = decoded.slice(sep + 1);
      if (user === expectedUser && pass === expectedPass) return true;
    }
  }
  return false;
}

function unauthorizedResponse(): Response {
  return new Response("Authentication required for read-only observability", {
    status: 401,
    headers: {
      "www-authenticate": 'Basic realm="LeeTKOB Observability (Read-Only)"',
      "content-type": "text/plain; charset=utf-8",
    },
  });
}

function renderOpsHtml(initialData?: {
  dashboard: unknown;
  logs: unknown[];
}): string {
  const initialJson = JSON.stringify(initialData ?? null).replace(
    /</g,
    "\\u003c",
  );
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>LeeTKOB — Read-Only Observability Dashboard</title>
  <style>
    :root { --bg: #0b1120; --card: #111827; --border: #1f2937; --text: #f3f4f6; --muted: #9ca3af; --accent: #38bdf8; --ok: #22c55e; --warn: #f59e0b; --err: #ef4444; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); }
    header { padding: 14px 24px; background: #020617; border-bottom: 1px solid var(--border); display: flex; justify-content: space-between; align-items: center; }
    main { max-width: 1200px; margin: 20px auto; padding: 0 16px; display: grid; gap: 18px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 14px; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 16px; }
    .kpi { font-size: 1.7rem; font-weight: 700; margin-top: 6px; }
    .muted { color: var(--muted); font-size: 0.85rem; }
    .ok { color: var(--ok); }
    .err { color: var(--err); }
    input { padding: 8px 10px; border-radius: 6px; border: 1px solid var(--border); background: #020617; color: var(--text); min-width: 280px; }
    button { padding: 8px 14px; border-radius: 6px; border: none; background: var(--accent); color: #020617; font-weight: 600; cursor: pointer; }
    table { width: 100%; border-collapse: collapse; font-size: 0.85rem; margin-top: 10px; }
    th, td { text-align: left; padding: 8px; border-bottom: 1px solid var(--border); vertical-align: top; }
    pre { margin: 0; white-space: pre-wrap; font-size: 0.8rem; color: #cbd5e1; }
    .bar-track { background: #1e293b; height: 14px; border-radius: 4px; position: relative; min-width: 180px; }
    .bar-fill { background: var(--accent); height: 100%; border-radius: 4px; }
  </style>
</head>
<body>
  <header>
    <div><strong>LeeTKOB Observability</strong> <span class="muted">(Read-Only · Logs, Metrics, Traces &amp; SLO Alerts)</span></div>
    <div><button onclick="refreshAll()">Refresh Now</button></div>
  </header>
  <main>
    <div class="grid" id="kpis">Loading metrics...</div>

    <section class="card">
      <h3>SLO &amp; Alert History</h3>
      <div id="sloSummary" class="muted"></div>
      <table>
        <thead><tr><th>Fired At</th><th>Alert</th><th>Severity</th><th>Observed</th><th>Threshold</th><th>Message</th></tr></thead>
        <tbody id="alertsBody"></tbody>
      </table>
    </section>

    <section class="card">
      <h3>Model Spend vs. Per-Lab Cap</h3>
      <table>
        <thead><tr><th>Lab / Scope</th><th>Spend (USD)</th><th>Cap (USD)</th><th>% of Cap</th></tr></thead>
        <tbody id="spendBody"></tbody>
      </table>
    </section>

    <section class="card">
      <h3>Distributed Trace Lookup (HTTP → Queue → Worker → Sandbox → Hard Rules → Model → Verdict)</h3>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <input id="traceSubId" placeholder="Enter submissionId..." />
        <button onclick="loadTraceAndLogs()">Inspect Submission</button>
      </div>
      <div id="traceWaterfall" style="margin-top:12px;"></div>
    </section>

    <section class="card">
      <h3>Structured Logs (JSON)</h3>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <input id="logFilterId" placeholder="Filter by submissionId / id (optional)" />
        <button onclick="loadLogs()">Search Logs</button>
      </div>
      <table>
        <thead><tr><th>Time</th><th>Level</th><th>Service</th><th>ID</th><th>Message &amp; Attrs</th></tr></thead>
        <tbody id="logsBody"></tbody>
      </table>
    </section>
  </main>

  <script>
    const INITIAL_DATA = ${initialJson};

    function renderDashboard(d) {
      document.getElementById("kpis").innerHTML = [
        { label: "HTTP Requests / Errors", val: d.http.totalRequests + " (" + d.http.errorRatePercent + "% err)", sub: "4xx: " + d.http.error4xx + " · 5xx: " + d.http.error5xx + " · avg " + d.http.avgLatencyMs + "ms" },
        { label: "Queue Depth / Oldest Job", val: d.queue.depth + " queued", sub: "Running: " + d.queue.running + " · Oldest: " + d.queue.oldestJobAgeSec + "s" },
        { label: "Judge Latency (p50 / p95)", val: d.judge.p50Ms + "ms / " + d.judge.p95Ms + "ms", sub: "Completed: " + d.judge.completed + " · Max: " + d.judge.maxMs + "ms" },
        { label: "Model Calls & Timeouts", val: d.model.calls + " calls", sub: "Avg: " + d.model.avgLatencyMs + "ms · Errors: " + d.model.errors + " · Timeouts: " + d.model.timeouts },
        { label: "Unsure Share", val: d.model.unsureSharePercent + "%", sub: d.model.unsureCount + " / " + d.model.totalReviews + " reviews" },
        { label: "Total Model Spend", val: "$" + d.model.totalSpendUsd.toFixed(4), sub: "Per-lab cap: $" + d.model.labCapUsd.toFixed(2) }
      ].map(k => '<div class="card"><div class="muted">' + k.label + '</div><div class="kpi">' + k.val + '</div><div class="muted">' + k.sub + '</div></div>').join("");

      document.getElementById("sloSummary").innerHTML =
        'SLO: <strong>' + d.slo.name + '</strong> — Observed: <strong class="' + (d.slo.compliant ? 'ok' : 'err') + '">' + d.slo.observedPercent + '%</strong> (samples: ' + d.slo.sampleCount + ', p95: ' + d.slo.p95JudgeMs + 'ms)';

      document.getElementById("alertsBody").innerHTML = d.alerts.length
        ? d.alerts.map(a => '<tr><td>' + a.firedAt + '</td><td><code>' + a.alertName + '</code></td><td>' + a.severity + '</td><td>' + a.observedValue + 'ms</td><td>' + a.threshold + 'ms</td><td>' + a.message + '</td></tr>').join("")
        : '<tr><td colspan="6" class="muted">No alerts fired yet.</td></tr>';

      document.getElementById("spendBody").innerHTML = d.model.spendByLab.length
        ? d.model.spendByLab.map(s => '<tr><td><code>' + s.labId + '</code></td><td>$' + s.spendUsd.toFixed(6) + '</td><td>$' + s.capUsd.toFixed(2) + '</td><td>' + s.percentOfCap + '%</td></tr>').join("")
        : '<tr><td colspan="4" class="muted">No model spend recorded yet.</td></tr>';
    }

    function renderLogs(items) {
      document.getElementById("logsBody").innerHTML = items.length
        ? items.map(l => '<tr><td>' + l.time + '</td><td>' + l.level + '</td><td><code>' + l.service + '</code></td><td><code>' + l.id + '</code></td><td><strong>' + l.msg + '</strong><pre>' + (l.attrs ? JSON.stringify(l.attrs) : "") + '</pre></td></tr>').join("")
        : '<tr><td colspan="5" class="muted">No matching logs.</td></tr>';
    }

    async function refreshAll() {
      const res = await fetch("/ops/api/dashboard", { credentials: "include" });
      if (!res.ok) return;
      renderDashboard(await res.json());
      await loadLogs();
    }

    async function loadLogs() {
      const id = document.getElementById("logFilterId").value.trim();
      const qs = id ? "?id=" + encodeURIComponent(id) : "";
      const res = await fetch("/ops/api/logs" + qs, { credentials: "include" });
      if (!res.ok) return;
      const data = await res.json();
      renderLogs(data.items || []);
    }

    async function loadTraceAndLogs() {
      const id = document.getElementById("traceSubId").value.trim();
      if (!id) return;
      document.getElementById("logFilterId").value = id;
      const res = await fetch("/ops/api/traces/" + encodeURIComponent(id), { credentials: "include" });
      if (!res.ok) return;
      const data = await res.json();
      const spans = data.spans || [];
      if (!spans.length) {
        document.getElementById("traceWaterfall").innerHTML = '<div class="muted">No spans found for submission ' + id + '.</div>';
      } else {
        const totalMs = Math.max(1, spans.reduce((m, s) => Math.max(m, s.durationMs), 1));
        document.getElementById("traceWaterfall").innerHTML = '<table><thead><tr><th>Service</th><th>Span</th><th>Duration</th><th>Timeline</th><th>Attributes</th></tr></thead><tbody>' +
          spans.map(s => '<tr><td><code>' + s.service + '</code></td><td><strong>' + s.name + '</strong> (' + s.status + ')</td><td>' + s.durationMs + 'ms</td><td><div class="bar-track"><div class="bar-fill" style="width:' + Math.max(4, Math.min(100, Math.round((s.durationMs / totalMs) * 100))) + '%"></div></div></td><td><pre>' + (s.attrs ? JSON.stringify(s.attrs) : "") + '</pre></td></tr>').join("") +
          '</tbody></table>';
      }
      await loadLogs();
    }

    if (INITIAL_DATA) {
      renderDashboard(INITIAL_DATA.dashboard);
      renderLogs(INITIAL_DATA.logs || []);
    }
    refreshAll();
    setInterval(refreshAll, 5000);
  </script>
</body>
</html>`;
}

export const createObservabilityModule = (deps: {
  hub: ObservabilityHub;
  pool?: Pool;
}) => {
  const guard = (request: Request) =>
    checkObserverAuth(request) ? null : unauthorizedResponse();

  return new Elysia()
    .get("/ops", async ({ request }) => {
      const denied = guard(request);
      if (denied) return denied;
      const [dashboard, logs] = await Promise.all([
        deps.hub.getDashboardSnapshot(deps.pool),
        deps.hub.store.queryLogs({ limit: 30 }),
      ]);
      return new Response(renderOpsHtml({ dashboard, logs }), {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    })
    .get("/ops/api/dashboard", async ({ request }) => {
      const denied = guard(request);
      if (denied) return denied;
      return deps.hub.getDashboardSnapshot(deps.pool);
    })
    .get("/ops/api/logs", async ({ request, query }) => {
      const denied = guard(request);
      if (denied) return denied;
      const items = await deps.hub.store.queryLogs({
        id: typeof query.id === "string" ? query.id : undefined,
        service: typeof query.service === "string" ? query.service : undefined,
        limit: query.limit ? Number(query.limit) : 200,
      });
      return { items };
    })
    .get("/ops/api/traces/:submissionId", async ({ request, params }) => {
      const denied = guard(request);
      if (denied) return denied;
      const spans = await deps.hub.store.getTraceBySubmission(
        params.submissionId,
      );
      return { submissionId: params.submissionId, spans };
    })
    .get("/ops/api/alerts", async ({ request }) => {
      const denied = guard(request);
      if (denied) return denied;
      const items = await deps.hub.store.listAlerts(100);
      return { items };
    })
    .get("/metrics", async ({ request }) => {
      const denied = guard(request);
      if (denied) return denied;
      const snap = await deps.hub.getDashboardSnapshot(deps.pool);
      const lines = [
        `# HELP leetkob_http_requests_total Total HTTP requests`,
        `# TYPE leetkob_http_requests_total counter`,
        `leetkob_http_requests_total ${snap.http.totalRequests}`,
        `leetkob_http_errors_4xx_total ${snap.http.error4xx}`,
        `leetkob_http_errors_5xx_total ${snap.http.error5xx}`,
        `leetkob_queue_depth ${snap.queue.depth}`,
        `leetkob_queue_oldest_job_age_seconds ${snap.queue.oldestJobAgeSec}`,
        `leetkob_judge_latency_p50_ms ${snap.judge.p50Ms}`,
        `leetkob_judge_latency_p95_ms ${snap.judge.p95Ms}`,
        `leetkob_model_calls_total ${snap.model.calls}`,
        `leetkob_model_errors_total ${snap.model.errors}`,
        `leetkob_model_timeouts_total ${snap.model.timeouts}`,
        `leetkob_review_unsure_share_percent ${snap.model.unsureSharePercent}`,
        `leetkob_model_spend_usd ${snap.model.totalSpendUsd}`,
        `leetkob_slo_observed_percent ${snap.slo.observedPercent}`,
        `leetkob_slo_alerts_total ${snap.alerts.length}`,
      ];
      return new Response(`${lines.join("\n")}\n`, {
        status: 200,
        headers: { "content-type": "text/plain; version=0.0.4; charset=utf-8" },
      });
    });
};
