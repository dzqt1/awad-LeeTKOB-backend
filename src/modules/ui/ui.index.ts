import { Elysia } from "elysia";
import { getVersionInfo } from "../version/version.index";

function renderAppHtml(): string {
  const ver = getVersionInfo();
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>LeeTKOB — C++ Constraint Review &amp; Judging</title>
  <style>
    :root { --bg: #0f172a; --card: #1e293b; --muted: #94a3b8; --text: #f8fafc; --accent: #38bdf8; --ok: #22c55e; --warn: #f59e0b; --err: #ef4444; --border: #334155; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); line-height: 1.5; }
    header, footer { background: #020617; border-bottom: 1px solid var(--border); padding: 12px 24px; display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
    footer { border-top: 1px solid var(--border); border-bottom: none; margin-top: 40px; font-size: 0.85rem; color: var(--muted); }
    main { max-width: 1100px; margin: 24px auto; padding: 0 16px; display: grid; gap: 20px; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 18px; }
    h1, h2, h3 { margin: 0 0 10px; }
    label { display: block; font-size: 0.85rem; color: var(--muted); margin-top: 10px; }
    input, textarea, select { width: 100%; padding: 8px 10px; border-radius: 6px; border: 1px solid var(--border); background: #0f172a; color: var(--text); font-family: inherit; margin-top: 4px; }
    textarea { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    button { background: var(--accent); color: #020617; font-weight: 600; border: none; border-radius: 6px; padding: 8px 14px; cursor: pointer; margin-top: 10px; }
    button.secondary { background: #334155; color: var(--text); }
    button.danger { background: var(--err); color: #fff; }
    .row { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 0.8rem; font-weight: 600; background: #334155; }
    .badge.queued { background: #475569; }
    .badge.running { background: var(--warn); color: #020617; }
    .badge.finished, .badge.AC, .badge.accepted { background: var(--ok); color: #020617; }
    .badge.failed, .badge.WA, .badge.TLE, .badge.MLE, .badge.RE, .badge.CE, .badge.rejected, .badge.violation { background: var(--err); color: #fff; }
    .badge.unsure { background: var(--warn); color: #020617; }
    .msg { padding: 10px 12px; border-radius: 6px; margin-top: 10px; font-size: 0.9rem; white-space: pre-wrap; }
    .msg.err { background: rgba(239,68,68,.15); border: 1px solid var(--err); color: #fecaca; }
    .msg.ok { background: rgba(34,197,94,.15); border: 1px solid var(--ok); color: #bbf7d0; }
    pre { background: #020617; padding: 10px; border-radius: 6px; overflow: auto; font-size: 0.85rem; }
    a { color: var(--accent); }
    .hidden { display: none; }
  </style>
</head>
<body>
  <header>
    <div><strong>LeeTKOB</strong> <span class="badge" id="userBadge">Not signed in</span></div>
    <div style="display:flex;gap:14px;align-items:center;">
      <a href="/ops" target="_blank">Observability</a>
      <a href="/version" target="_blank">Version JSON</a>
      <button class="secondary hidden" id="logoutBtn" style="margin:0;">Sign out</button>
    </div>
  </header>

  <main>
    <section class="card" id="loginCard">
      <h2>Sign In</h2>
      <div class="row">
        <div><label>Email<input id="email" type="email" placeholder="ta@example.com" /></label></div>
        <div><label>Password<input id="password" type="password" placeholder="password" /></label></div>
      </div>
      <button id="loginBtn">Sign in</button>
      <div id="loginMsg"></div>
    </section>

    <section class="card hidden" id="workspaceCard">
      <div class="row">
        <div>
          <label>Class<select id="classSelect"></select></label>
        </div>
        <div>
          <label>Lab<select id="labSelect"></select></label>
        </div>
        <div style="display:flex;align-items:end;gap:8px;">
          <button class="secondary" id="refreshBtn">Refresh</button>
        </div>
      </div>
      <div id="workspaceMsg"></div>
    </section>

    <!-- STUDENT PANEL -->
    <section class="card hidden" id="studentPanel">
      <h2>Student Lab &amp; Live Submission</h2>
      <div id="labDetails"></div>
      <p style="font-size:0.85rem;color:var(--muted);">
        Notice (FAQ-06): Accepted code is checked against the lab's constraints using hard rules and a model. Comments and identifying information are removed before model review; a TA reviews decisions before grades are published.
      </p>
      <label>C++17 Source Code
        <textarea id="sourceCode" rows="10">#include &lt;iostream&gt;
int main() {
  int n;
  if (!(std::cin &gt;&gt; n)) return 0;
  std::cout &lt;&lt; n &lt;&lt; "\\n";
  return 0;
}
</textarea>
      </label>
      <button id="submitBtn">Submit Solution</button>
      <div id="liveJudgeBox" class="hidden" style="margin-top:14px;border-top:1px solid var(--border);padding-top:12px;">
        <h3>Live Judge Status (SSE — no reload)</h3>
        <div>Submission ID: <code id="liveSubId"></code> | Status: <span class="badge" id="liveStatus">queued</span> | Verdict: <span class="badge" id="liveVerdict">-</span></div>
        <pre id="liveTests">Waiting for events...</pre>
      </div>

      <div style="margin-top:18px;border-top:1px solid var(--border);padding-top:12px;">
        <h3>Published Grade, Deductions &amp; Appeals</h3>
        <button class="secondary" id="loadGradeBtn">Load Grade &amp; Appeals</button>
        <div id="gradeBox" style="margin-top:10px;"></div>
        <div style="margin-top:12px;">
          <h4>Submit Appeal</h4>
          <div class="row">
            <div><label>Submission ID<input id="appealSubId" placeholder="submission UUID" /></label></div>
            <div><label>Constraint ID<input id="appealConstraintId" placeholder="C1" /></label></div>
          </div>
          <label>Explanation<textarea id="appealExplanation" rows="2" placeholder="Explain why this deduction should be removed"></textarea></label>
          <button id="createAppealBtn">Submit Appeal</button>
          <div id="appealActionMsg"></div>
        </div>
        <div id="studentAppealsBox" style="margin-top:12px;"></div>
      </div>
    </section>

    <!-- TA PANEL -->
    <section class="card hidden" id="taPanel">
      <h2>TA Management: Create Lab, Review Queue, Publish &amp; Appeals</h2>

      <details style="margin-bottom:16px;">
        <summary style="cursor:pointer;font-weight:600;">+ Create New Lab in Selected Class</summary>
        <div class="row">
          <div><label>Title<input id="newLabTitle" value="PA5 Sorting Lab" /></label></div>
          <div><label>Opens At (ISO)<input id="newLabOpens" /></label></div>
          <div><label>Deadline At (ISO)<input id="newLabDeadline" /></label></div>
        </div>
        <label>Statement<textarea id="newLabStmt" rows="2">Sort N integers in ascending order.</textarea></label>
        <label>Constraints JSON<textarea id="newLabConstraints" rows="4">[{"id":"C1","text":"Do not call std::sort.","deduction":3},{"id":"C2","text":"Implement merge sort recursively.","deduction":4}]</textarea></label>
        <label>Tests JSON<textarea id="newLabTests" rows="3">[{"input":"3\\n3 1 2\\n","expectedOutput":"1 2 3\\n"}]</textarea></label>
        <button id="createLabBtn">Create Lab</button>
        <div id="createLabMsg"></div>
      </details>

      <div style="border-top:1px solid var(--border);padding-top:12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
          <h3>Review Queue</h3>
          <div style="display:flex;gap:8px;">
            <button class="secondary" id="loadQueueBtn">Load Review Queue</button>
            <button id="publishBtn">Publish Lab</button>
          </div>
        </div>
        <div id="taActionMsg"></div>
        <div id="queueBox" style="margin-top:10px;"></div>
      </div>

      <div style="margin-top:18px;border-top:1px solid var(--border);padding-top:12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <h3>Student Appeals</h3>
          <button class="secondary" id="loadTaAppealsBtn">Load Appeals</button>
        </div>
        <div id="taAppealsBox" style="margin-top:10px;"></div>
      </div>
    </section>
  </main>

  <footer>
    <div>LeeTKOB · Commit: <code id="footerCommit">${ver.commit}</code> (${ver.shortCommit})${ver.tag ? ` · Tag: <code>${ver.tag}</code>` : ""}</div>
    <div><a href="/version">/version</a> · <a href="/ops">/ops</a> · <a href="/health">/health</a></div>
  </footer>

  <script>
    const state = { token: sessionStorage.getItem("leetkob_token") || "", user: JSON.parse(sessionStorage.getItem("leetkob_user") || "null"), classes: [], labs: [], sseController: null };
    const $ = (id) => document.getElementById(id);

    async function api(path, opts = {}) {
      const headers = { ...(opts.headers || {}) };
      if (state.token) headers["Authorization"] = "Bearer " + state.token;
      if (opts.body !== undefined && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
      const res = await fetch(path, { ...opts, headers });
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = text; }
      if (!res.ok) throw { status: res.status, data };
      return data;
    }

    function showMsg(el, text, isErr = false) {
      el.innerHTML = text ? '<div class="msg ' + (isErr ? 'err' : 'ok') + '">' + String(text).replace(/</g, '&lt;') + '</div>' : '';
    }

    function fmtErr(e) {
      if (e && e.data && typeof e.data === "object") return (e.status || "") + " " + (e.data.title || "") + ": " + (e.data.detail || JSON.stringify(e.data));
      return String(e);
    }

    async function initAfterLogin() {
      $("loginCard").classList.add("hidden");
      $("workspaceCard").classList.remove("hidden");
      $("logoutBtn").classList.remove("hidden");
      $("userBadge").textContent = state.user.displayName + " (" + state.user.role + ")";
      $("studentPanel").classList.toggle("hidden", state.user.role !== "STU");
      $("taPanel").classList.toggle("hidden", state.user.role !== "TA");
      const now = new Date();
      $("newLabOpens").value = new Date(now.getTime() - 60_000).toISOString();
      $("newLabDeadline").value = new Date(now.getTime() + 3600_000).toISOString();
      await loadClasses();
    }

    async function loadClasses() {
      try {
        const res = await api("/classes");
        state.classes = res.classes || res.items || [];
        $("classSelect").innerHTML = state.classes.map(c => '<option value="' + (c.classId || c.id) + '">' + (c.className || c.name || c.title || c.classId) + '</option>').join("");
        await loadLabs();
      } catch (e) { showMsg($("workspaceMsg"), fmtErr(e), true); }
    }

    async function loadLabs() {
      const classId = $("classSelect").value;
      if (!classId) { $("labSelect").innerHTML = ""; return; }
      try {
        const res = await api("/classes/" + classId + "/labs");
        state.labs = res.labs || res.items || [];
        $("labSelect").innerHTML = state.labs.map(l => '<option value="' + (l.labId || l.id) + '">' + l.title + '</option>').join("");
        await onLabChange();
      } catch (e) { showMsg($("workspaceMsg"), fmtErr(e), true); }
    }

    async function onLabChange() {
      const labId = $("labSelect").value;
      if (!labId) return;
      try {
        const res = await api("/labs/" + labId);
        const lab = res.lab || res;
        if (state.user.role === "STU") {
          $("labDetails").innerHTML = "<strong>" + lab.title + "</strong><p>" + (lab.statement || "") + "</p><ul>" + (lab.constraints || []).map(c => "<li><code>" + c.id + "</code> (" + c.deduction + " pts): " + c.text + "</li>").join("") + "</ul>";
          await loadStudentGrade();
        } else if (state.user.role === "TA") {
          await loadQueue();
          await loadTaAppeals();
        }
      } catch (e) { showMsg($("workspaceMsg"), fmtErr(e), true); }
    }

    async function streamSubmission(subId) {
      if (state.sseController) state.sseController.abort();
      state.sseController = new AbortController();
      $("liveJudgeBox").classList.remove("hidden");
      $("liveSubId").textContent = subId;
      $("appealSubId").value = subId;
      const res = await fetch("/submissions/" + subId + "/events", {
        headers: { Authorization: "Bearer " + state.token },
        signal: state.sseController.signal
      });
      if (!res.ok) { $("liveTests").textContent = "SSE failed: HTTP " + res.status; return; }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split("\\n\\n");
        buf = parts.pop() || "";
        for (const block of parts) {
          const dataLine = block.split("\\n").find(l => l.startsWith("data:"));
          if (!dataLine) continue;
          const payload = JSON.parse(dataLine.slice(5).trim());
          $("liveStatus").textContent = payload.status;
          $("liveStatus").className = "badge " + payload.status;
          $("liveVerdict").textContent = payload.overallVerdict || "-";
          $("liveVerdict").className = "badge " + (payload.overallVerdict || "");
          $("liveTests").textContent = JSON.stringify(payload.tests || [], null, 2);
        }
      }
    }

    async function loadStudentGrade() {
      const labId = $("labSelect").value;
      if (!labId) return;
      try {
        const g = await api("/labs/" + labId + "/grade");
        if (!g.published) {
          $("gradeBox").innerHTML = "<em>Lab is not published yet. Deductions are hidden until publish (FAQ-08).</em>";
        } else {
          if (g.grade && g.grade.submissionId) $("appealSubId").value = g.grade.submissionId;
          $("gradeBox").innerHTML = "<div><strong>Published Score:</strong> " + (g.grade ? g.grade.score + " / " + g.grade.baseScore : "N/A") + "</div>" +
            (g.deductions.length ? "<ul>" + g.deductions.map(d => "<li><code>" + d.constraintId + "</code> (-" + d.amount + "): " + d.reason + "</li>").join("") + "</ul>" : "<div>No deductions.</div>");
        }
        const ap = await api("/labs/" + labId + "/appeals");
        $("studentAppealsBox").innerHTML = ap.items.length ? "<h4>Your Appeals</h4>" + ap.items.map(a =>
          '<div class="card" style="margin-top:8px;"><strong>' + a.constraintId + '</strong> <span class="badge ' + a.status + '">' + a.status + '</span><div>Explanation: ' + a.explanation + '</div>' +
          (a.decision ? '<div>Decision by <code>' + a.decision.decidedBy + '</code> at ' + a.decision.decidedAt + ': <strong>' + a.decision.reason + '</strong></div>' : '') + '</div>'
        ).join("") : "";
      } catch (e) { showMsg($("appealActionMsg"), fmtErr(e), true); }
    }

    async function loadQueue() {
      const labId = $("labSelect").value;
      if (!labId) return;
      try {
        const q = await api("/labs/" + labId + "/review-queue?state=all");
        const items = q.items || [];
        $("queueBox").innerHTML = items.length ? items.map(it =>
          '<div class="card" style="margin-top:8px;"><div><code>' + it.constraintId + '</code> · Sub <code>' + it.submissionId.slice(0,8) + '</code> · Proposal: <span class="badge ' + it.proposedVerdict + '">' + it.proposedVerdict + '</span>' + (it.proposalReason ? ' (' + it.proposalReason + ')' : '') + ' · Decision: ' + (it.decision ? '<span class="badge ' + it.decision.verdict + '">' + it.decision.verdict + '</span>' : '<em>pending</em>') + '</div>' +
          '<pre>' + (it.source || "").replace(/</g, "&lt;") + '</pre>' +
          '<div class="row"><input id="reason_' + it.id + '" placeholder="TA reason" value="' + (it.decision ? it.decision.reason : "Reviewed by TA") + '" />' +
          '<button onclick="decideReview(\\'' + it.id + '\\',\\'pass\\')">Mark Pass</button>' +
          '<button class="danger" onclick="decideReview(\\'' + it.id + '\\',\\'violation\\',' + JSON.stringify(JSON.stringify(it.evidence || [])) + ')">Mark Violation</button></div></div>'
        ).join("") : "<em>No review items in queue.</em>";
      } catch (e) { showMsg($("taActionMsg"), fmtErr(e), true); }
    }

    window.decideReview = async (id, verdict, evJson) => {
      try {
        const reason = document.getElementById("reason_" + id).value || "Reviewed by TA";
        const evidence = verdict === "violation" ? JSON.parse(evJson || "[]") : [];
        await api("/review-items/" + id + "/decision", { method: "PUT", body: JSON.stringify({ verdict, reason, evidence }) });
        showMsg($("taActionMsg"), "Saved decision (" + verdict + ")");
        await loadQueue();
      } catch (e) { showMsg($("taActionMsg"), fmtErr(e), true); }
    };

    async function loadTaAppeals() {
      const labId = $("labSelect").value;
      if (!labId) return;
      try {
        const ap = await api("/labs/" + labId + "/appeals");
        $("taAppealsBox").innerHTML = ap.items.length ? ap.items.map(a =>
          '<div class="card" style="margin-top:8px;"><div><code>' + a.constraintId + '</code> · Appeal <code>' + a.id.slice(0,8) + '</code> · <span class="badge ' + a.status + '">' + a.status + '</span></div>' +
          '<div>Student explanation: ' + a.explanation + '</div>' +
          (a.decision ? '<div>Decided: ' + a.decision.verdict + ' — ' + a.decision.reason + '</div>' :
          '<div class="row"><input id="ap_reason_' + a.id + '" placeholder="Decision reason" />' +
          '<button onclick="decideAppeal(\\'' + a.id + '\\',\\'accepted\\')">Accept</button>' +
          '<button class="danger" onclick="decideAppeal(\\'' + a.id + '\\',\\'rejected\\')">Reject</button></div>') + '</div>'
        ).join("") : "<em>No appeals yet.</em>";
      } catch (e) { showMsg($("taActionMsg"), fmtErr(e), true); }
    }

    window.decideAppeal = async (id, verdict) => {
      try {
        const reason = document.getElementById("ap_reason_" + id).value;
        await api("/appeals/" + id + "/decision", { method: "PUT", body: JSON.stringify({ verdict, reason }) });
        showMsg($("taActionMsg"), "Appeal " + verdict);
        await loadTaAppeals();
      } catch (e) { showMsg($("taActionMsg"), fmtErr(e), true); }
    };

    $("loginBtn").onclick = async () => {
      try {
        const res = await api("/auth/login", { method: "POST", body: JSON.stringify({ email: $("email").value, password: $("password").value }) });
        state.token = (res.tokens && res.tokens.accessToken) || res.accessToken || res.token;
        state.user = res.user || (await api("/users/me")).user;
        sessionStorage.setItem("leetkob_token", state.token);
        sessionStorage.setItem("leetkob_user", JSON.stringify(state.user));
        showMsg($("loginMsg"), "");
        await initAfterLogin();
      } catch (e) { showMsg($("loginMsg"), fmtErr(e), true); }
    };

    $("logoutBtn").onclick = () => { sessionStorage.clear(); location.reload(); };
    $("classSelect").onchange = loadLabs;
    $("labSelect").onchange = onLabChange;
    $("refreshBtn").onclick = onLabChange;
    $("loadGradeBtn").onclick = loadStudentGrade;
    $("loadQueueBtn").onclick = loadQueue;
    $("loadTaAppealsBtn").onclick = loadTaAppeals;

    $("submitBtn").onclick = async () => {
      const labId = $("labSelect").value;
      try {
        const res = await api("/labs/" + labId + "/submissions", {
          method: "POST",
          headers: { "Idempotency-Key": "ui-" + crypto.randomUUID() },
          body: JSON.stringify({ source: $("sourceCode").value })
        });
        await streamSubmission(res.submission.id);
      } catch (e) { showMsg($("workspaceMsg"), fmtErr(e), true); }
    };

    $("createAppealBtn").onclick = async () => {
      try {
        const subId = $("appealSubId").value.trim();
        const cid = $("appealConstraintId").value.trim();
        const explanation = $("appealExplanation").value.trim();
        const res = await api("/submissions/" + subId + "/deductions/" + encodeURIComponent(cid) + "/appeals", {
          method: "POST",
          body: JSON.stringify({ explanation })
        });
        showMsg($("appealActionMsg"), "Appeal submitted: " + res.appeal.id);
        await loadStudentGrade();
      } catch (e) { showMsg($("appealActionMsg"), fmtErr(e), true); }
    };

    $("createLabBtn").onclick = async () => {
      const classId = $("classSelect").value;
      try {
        const body = {
          title: $("newLabTitle").value,
          statement: $("newLabStmt").value,
          opensAt: $("newLabOpens").value,
          deadlineAt: $("newLabDeadline").value,
          constraints: JSON.parse($("newLabConstraints").value),
          tests: JSON.parse($("newLabTests").value),
          limits: { cpuSeconds: 1, memoryMb: 256 }
        };
        const res = await api("/classes/" + classId + "/labs", { method: "POST", body: JSON.stringify(body) });
        showMsg($("createLabMsg"), "Created lab: " + (res.lab?.labId || res.lab?.id || JSON.stringify(res)));
        await loadLabs();
      } catch (e) { showMsg($("createLabMsg"), fmtErr(e), true); }
    };

    $("publishBtn").onclick = async () => {
      const labId = $("labSelect").value;
      try {
        const res = await api("/labs/" + labId + "/publish", { method: "POST" });
        showMsg($("taActionMsg"), "Published at " + res.publishedAt);
      } catch (e) { showMsg($("taActionMsg"), fmtErr(e), true); }
    };

    if (state.token && state.user) void initAfterLogin();
  </script>
</body>
</html>`;
}

export const createUiModule = () =>
  new Elysia().get("/", () => {
    return new Response(renderAppHtml(), {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  });
