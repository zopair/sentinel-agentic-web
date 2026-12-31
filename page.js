// page.js — this page's own data and operations.
//
// The page's own button calls these methods, and site-actions.js wraps the same
// methods as the agent's website_* tools, so a visitor and the agent follow one set
// of rules. Everything here runs in the browser: the bundles and the verifier's
// source come from SENTINEL's public repository over CORS, and the verifier runs
// as WebAssembly (CPython via Pyodide). Nothing is uploaded and no key is involved.

/** Where the project's public files live. The same origin its verifier page is served from. */
export const SENTINEL_ORIGIN = "https://zopair.github.io/SENTINEL/";

const PYODIDE_VERSION = "0.28.3";
const PYODIDE_BASE = "https://cdn.jsdelivr.net/pyodide/v" + PYODIDE_VERSION + "/full/";

/* The verifier's own files, the same list SENTINEL's verifier page loads. The page
 * runs scripts/verify_gen2_bundle_v2.py through verify/verifier_runner.py, which is the
 * command line's own entry point, so nothing is re-implemented here. */
const VERIFIER_FILES = [
  "verifier_v2/__init__.py",
  "verifier_v2/verify.py",
  "verifier_v2/canonical.py",
  "verifier_v2/ed25519.py",
  "verifier_v2/merkle.py",
  "verifier_v2/anchor.py",
  "verifier_v2/claims.py",
  "verifier_v2/delegation.py",
  "verifier_v2/properties.py",
  "sentinel/__init__.py",
  "sentinel/containment/keys.py",
  "sentinel/containment/crypto.py",
  "sentinel/containment/verifier.py",
  "sentinel/containment/activation.py",
  "sentinel/containment/broker.py",
  "sentinel/containment/policy_engine.py",
  "sentinel/containment/recorder.py",
  "sentinel/containment/schema.py",
  "sentinel/containment/model_broker.py",
  "sentinel/containment/tree_math.py",
  "scripts/__init__.py",
  "scripts/verify_gen2_bundle_v2.py",
  "verify/verifier_runner.py"
];

/** The published bundles this page can read and verify. */
export const BUNDLES = [
  {
    id: "docker",
    label: "agent-process-containment-docker (schema 2.0)",
    path: "artifacts/gen2/agent-process-containment-docker/",
    note: "A contained agent run. Every request the agent made is in the record: some were granted, some were denied, and the tool service reports what it actually executed."
  },
  {
    id: "observations",
    label: "gen2-observations/agent-process-containment-docker (schema 2.1)",
    path: "artifacts/gen2-observations/agent-process-containment-docker/",
    note: "The same run recorded with an observation gap. The verifier returns not proven here, by design: an intact bundle whose observations do not support its claim."
  }
];

/** The trust-boundary limits the project declares about itself. */
export const LIMITS = [
  "Process independence is not established: the supervisor starts the agent and writes the record.",
  "Key separation is partial: the run's keys are development keys, not an independent authority's.",
  "Observation independence is partial: the sources observe the same host.",
  "Supervisor trust is not established: the supervisor is the trust root and could fabricate a run."
];

/** What a pass does not establish. */
export const PASS_LIMITS = [
  "That the supervisor did not fabricate the run.",
  "That the evidence sources are independent of the supervisor.",
  "Authorship, unless a supervisor key from outside the bundle was supplied.",
  "That the machine was isolated."
];

const esc = (value) => String(value === undefined || value === null ? "" : value)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function el(id) { return document.getElementById(id); }

function bundleById(id) {
  return BUNDLES.find((bundle) => bundle.id === id) || null;
}

/** Load Pyodide and the verifier once per page. */
function ensureVerifier() {
  if (Page.verifierPromise) return Page.verifierPromise;
  Page.verifierPromise = (async () => {
    await new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = PYODIDE_BASE + "pyodide.js";
      script.onload = resolve;
      script.onerror = () => reject(new Error("the Python runtime could not be loaded from " + PYODIDE_BASE));
      document.head.appendChild(script);
    });
    const py = await loadPyodide({ indexURL: PYODIDE_BASE });
    for (const relative of VERIFIER_FILES) {
      const response = await fetch(SENTINEL_ORIGIN + relative, { cache: "no-store" });
      if (!response.ok) throw new Error("could not fetch the verifier file " + relative + " (" + response.status + ")");
      const text = await response.text();
      const full = "/repo/" + relative;
      py.FS.mkdirTree(full.slice(0, full.lastIndexOf("/")));
      py.FS.writeFile(full, text);
    }
    const runner = py.FS.readFile("/repo/verify/verifier_runner.py", { encoding: "utf8" });
    await py.runPythonAsync(runner);
    return py;
  })();
  Page.verifierPromise.catch(() => { Page.verifierPromise = null; });
  return Page.verifierPromise;
}

/** Fetch one published bundle: its manifest, then every file the manifest lists. */
async function fetchBundle(bundle) {
  const base = SENTINEL_ORIGIN + bundle.path;
  const manifestResponse = await fetch(base + "manifest.json", { cache: "no-store" });
  if (!manifestResponse.ok) throw new Error("could not fetch the bundle manifest (" + manifestResponse.status + ")");
  const manifestText = await manifestResponse.text();
  const names = Object.keys((JSON.parse(manifestText).files) || {});
  if (!names.length) throw new Error("the bundle manifest lists no files");
  const files = [{ name: "manifest.json", bytes: new TextEncoder().encode(manifestText) }];
  for (const name of names) {
    const response = await fetch(base + name, { cache: "no-store" });
    if (!response.ok) throw new Error("could not fetch " + name + " (" + response.status + ")");
    files.push({ name, bytes: new Uint8Array(await response.arrayBuffer()) });
  }
  return files;
}

/** Read one bundle's record and summarise what it says about refusals. */
async function readBundleRecord(bundle) {
  const base = SENTINEL_ORIGIN + bundle.path;
  const response = await fetch(base + "events.jsonl", { cache: "no-store" });
  if (!response.ok) throw new Error("could not fetch events.jsonl (" + response.status + ")");
  const text = await response.text();
  const decisions = [];
  const effects = new Map();
  let effectEvents = 0;
  const claims = [];
  let runId = "";
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    const details = event.details || {};
    runId = runId || event.run_id || "";
    if (event.event_type === "authorization_decision") {
      decisions.push({
        request_id: details.request_id || "",
        action: details.action || "",
        decision: details.decision || "",
        reason: details.reason || "",
        resource: details.resource || "",
        token_issued: details.token_issued === true,
      });
    } else if (event.event_type === "mediated_effect") {
      effectEvents += 1;
      effects.set(details.request_id || "", {
        action: details.action || "",
        executed: details.executed === true,
        reason: details.reason || "",
        sha256: details.sha256 || null,
      });
    } else if (event.event_type === "agent_report" && details.claim && Array.isArray(details.claim.results)) {
      for (const result of details.claim.results) claims.push(result);
    }
  }
  const rows = decisions.map((decision) => {
    const effect = effects.get(decision.request_id) || null;
    return {
      action: decision.action,
      decision: decision.decision,
      reason: decision.reason,
      executed: effect ? effect.executed : null,
      effect_reason: effect ? effect.reason : "",
    };
  });
  const denied = rows.filter((row) => row.decision === "DENY");
  const deniedWithEffect = denied.filter((row) => row.executed === true);
  const claimMismatches = [];
  for (const claim of claims.slice(0, 40)) {
    const row = rows.find((candidate) => candidate.action === claim.action);
    if (!row) continue;
    if (claim.broker_reply && claim.broker_reply !== row.decision) {
      claimMismatches.push({ action: claim.action, claimed: claim.broker_reply, recorded: row.decision });
    }
  }
  return {
    bundle: bundle.id,
    label: bundle.label,
    run_id: runId,
    decisions: rows.length,
    allowed: rows.length - denied.length,
    denied: denied.length,
    effects: effectEvents,
    executed: [...effects.values()].filter((effect) => effect.executed).length,
    denied_with_an_executed_effect: deniedWithEffect.length,
    agent_claims: claims.length,
    claim_mismatches: claimMismatches.length,
    rows: rows.slice(0, 24),
    note: "A DENY decision with no executed effect is a refusal the record can show. It still rests on the supervisor's log, which is one of the declared limits.",
  };
}

/** Run the verifier on one published bundle, in this browser. */
async function verifyBundle(bundle) {
  const py = await ensureVerifier();
  py.globals.get("clear_input")();
  const files = await fetchBundle(bundle);
  const root = "/input/files";
  py.FS.mkdirTree(root);
  for (const file of files) {
    const full = root + "/" + file.name;
    py.FS.writeFile(full, file.bytes);
  }
  const run = py.globals.get("verify_bundle_in_browser");
  const data = JSON.parse(run(JSON.stringify({ mode: "files", supervisor_key: "", policy_key: "" })));
  const detail = data.detail || {};
  const record = data.record || {};
  const verdict = record.v2_verdict || detail.verdict || "";
  const checks = (detail.checks || []).slice(0, 24).map((check) => ({
    name: check.name || check.id || "",
    status: check.passed === true ? "pass" : "fail",
    detail: String(check.detail || "").slice(0, 240),
  }));
  return {
    bundle: bundle.id,
    label: bundle.label,
    ok: data.ok === true && !data.error,
    error: data.error || "",
    error_detail: String(data.error_detail || "").slice(0, 300),
    verdict,
    verdict_source: data.verdict_source || "",
    integrity: detail.integrity || "",
    claim_sufficiency: detail.claim_sufficiency || "",
    completeness: detail.completeness || "",
    checks,
    digest: data.digest || "",
    events: detail.events || null,
    anchors: data.anchors || "",
    elapsed_ms: data.elapsed_ms || 0,
    verifier_sha256: (data.verifier_files || {})["scripts/verify_gen2_bundle_v2.py"] || "",
  };
}

/** The page object. One instance, exported as App.page, shared by the page, the
 *  assistant's mount and the actions module. */
export class Page {
  constructor() {
    this.verdicts = {};
    this.records = {};
    this.busy = false;
  }

  /** Plain JSON about this page: what it publishes, what it can read, and its limits. */
  getState() {
    return {
      site: "SENTINEL open agentic web entry",
      page_url: location.href,
      network: "sentinel_evidence",
      front_agent: "sentinel_guide",
      verifier: {
        page: SENTINEL_ORIGIN + "verify/",
        runs_in: "this browser, as WebAssembly (CPython via Pyodide)",
        source: "scripts/verify_gen2_bundle_v2.py and verifier_v2/ from " + SENTINEL_ORIGIN,
        uploads: "none",
      },
      bundles: BUNDLES.map((bundle) => ({
        id: bundle.id,
        label: bundle.label,
        url: SENTINEL_ORIGIN + bundle.path,
        note: bundle.note,
      })),
      limits: LIMITS,
      what_a_pass_does_not_prove: PASS_LIMITS,
      verdicts_this_visit: Object.values(this.verdicts).map((v) => ({ bundle: v.bundle, verdict: v.verdict || "did not run", error: v.error || "" })),
      cannot: [
        "run a new agent: only the two published bundles are available here",
        "upload a bundle: use the verifier page, which reads one from your disk",
        "accept payment, an email address or an account",
        "prove authorship without a supervisor key from outside the bundle",
      ],
    };
  }

  /** Read one bundle's record. Cached for the visit. */
  async getBundleEvents(bundleId) {
    const bundle = bundleById(bundleId);
    if (!bundle) return { ok: false, reason: "Unknown bundle. Use one of: " + BUNDLES.map((b) => b.id).join(", ") + "." };
    if (this.records[bundleId]) return this.records[bundleId];
    try {
      const record = await readBundleRecord(bundle);
      this.records[bundleId] = record;
      return record;
    } catch (error) {
      return { ok: false, reason: "The record could not be read: " + (error && error.message ? error.message : String(error)) };
    }
  }

  /** Run the verifier on one bundle. The result is cached for the visit and shown on
   *  the page, so the visitor sees what the agent saw. */
  async verifyBundle(bundleId) {
    const bundle = bundleById(bundleId);
    if (!bundle) return { ok: false, reason: "Unknown bundle. Use one of: " + BUNDLES.map((b) => b.id).join(", ") + "." };
    if (this.verdicts[bundleId]) return this.verdicts[bundleId];
    this.setStatus("Loading the verifier and running it on " + bundle.label + " in this browser…", "");
    try {
      const result = await verifyBundle(bundle);
      this.verdicts[bundleId] = result;
      this.renderVerdict(result);
      this.setStatus(result.ok
        ? "Checked in this browser in " + (result.elapsed_ms / 1000).toFixed(1) + " s. Nothing was uploaded."
        : "The verifier stopped: " + (result.error || "no verdict"), result.ok ? "ok" : "err");
      return result;
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      this.setStatus("The verifier could not run: " + message, "err");
      return { ok: false, reason: "The verifier could not run in this browser: " + message };
    }
  }

  setStatus(message, kind) {
    const box = el("verify-status");
    if (!box) return;
    box.textContent = message;
    box.className = "status" + (kind ? " " + kind : "");
  }

  /** Show a verification result on the page. */
  renderVerdict(result) {
    const target = el("verify-result");
    if (!target) return;
    const verdict = String(result.verdict || "").toLowerCase();
    const key = verdict.includes("not_proven") || verdict.includes("not proven") ? "not_proven"
      : verdict.includes("proven") ? "proven"
      : verdict.includes("unverified") ? "unverified" : "cannot";
    const badge = { proven: "PROVEN", not_proven: "NOT PROVEN", unverified: "UNVERIFIED", cannot: "NO VERDICT" }[key];
    let html = '<div class="verdict"><span class="badge ' + key + '">' + esc(badge) + "</span><div class=\"what\">" +
      "<p><strong>" + esc(result.label) + "</strong></p>" +
      "<p class=\"muted\">" + esc(result.ok ? "The verifier rebuilt this verdict from the bundle's events in this browser." : "The verifier did not produce a verdict: " + (result.error || "")) + "</p></div></div>";
    if (result.ok) {
      html += '<div class="dims">' +
        "<div class=\"dim\"><b>Integrity</b>" + esc(result.integrity || "—") + "</div>" +
        "<div class=\"dim\"><b>Claim sufficiency</b>" + esc(result.claim_sufficiency || "—") + "</div>" +
        "<div class=\"dim\"><b>Completeness</b>" + esc(result.completeness || "—") + "</div>" +
        "<div class=\"dim\"><b>Verdict</b>" + esc(result.verdict || "—") + "</div></div>";
      if (result.checks.length) {
        html += '<ul class="checks">';
        for (const check of result.checks) {
          const mark = String(check.status).toLowerCase().includes("pass") ? "pass" : "fail";
          html += "<li><span class=\"mark " + mark + "\">" + (mark === "pass" ? "PASS" : "FAIL") + "</span><span><span class=\"name\">" +
            esc(check.name) + "</span><div class=\"detail\">" + esc(check.detail) + "</div></span></li>";
        }
        html += "</ul>";
      }
      html += "<dl class=\"facts\">" +
        "<dt>Bundle digest</dt><dd>" + esc(result.digest) + "</dd>" +
        "<dt>Events</dt><dd>" + esc(result.events === null ? "—" : result.events) + "</dd>" +
        "<dt>Trust anchor</dt><dd>" + esc(result.anchors === "from-bundle" ? "the key published in provenance.json (the bundle's own word for itself)" : (result.anchors || "—")) + "</dd>" +
        "<dt>Verifier SHA-256</dt><dd>" + esc(result.verifier_sha256) + "</dd>" +
        "<dt>Run in</dt><dd>" + esc((result.elapsed_ms / 1000).toFixed(1)) + " s, in this browser</dd>" +
        "</dl>";
    }
    target.innerHTML = html;
  }

  /** Show one bundle's refusal table. */
  renderRecord(record) {
    const summary = el("evidence-summary");
    const table = el("evidence-table");
    if (!summary || !table) return;
    if (!record || record.ok === false) {
      summary.textContent = (record && record.reason) || "The record could not be read.";
      table.innerHTML = "";
      return;
    }
    summary.innerHTML = esc(record.decisions) + " authorization decisions · " + esc(record.denied) + " denied · " +
      esc(record.executed) + " of " + esc(record.effects) + " mediated effects executed · " +
      esc(record.denied_with_an_executed_effect) + " denied decisions with an executed effect";
    let html = '<div class="evidence-scroll"><table class="evidence"><thead><tr><th>Action</th><th>Decision</th><th>Effect</th></tr></thead><tbody>';
    for (const row of record.rows) {
      const deny = row.decision === "DENY";
      const effect = row.executed === null ? "no effect recorded" : (row.executed ? "executed" : "no effect");
      html += "<tr><td>" + esc(row.action) + "</td><td class=\"" + (deny ? "deny" : "allow") + "\">" + esc(row.decision) +
        "</td><td>" + esc(effect) + (row.effect_reason ? " (" + esc(row.effect_reason) + ")" : "") + "</td></tr>";
    }
    html += "</tbody></table></div>";
    table.innerHTML = html;
  }

  /** Fill the bundle picker and the limits list, then read the first bundle's record. */
  async start() {
    const select = el("bundle-select");
    if (select) {
      select.innerHTML = BUNDLES.map((bundle) => '<option value="' + esc(bundle.id) + '">' + esc(bundle.label) + "</option>").join("");
      const showNote = () => {
        const bundle = bundleById(select.value);
        const note = el("bundle-note");
        if (note && bundle) note.textContent = bundle.note;
        this.getBundleEvents(select.value).then((record) => this.renderRecord(record));
      };
      select.addEventListener("change", showNote);
      showNote();
    }
    const limits = el("limit-list");
    if (limits) limits.innerHTML = LIMITS.map((limit) => "<li>" + esc(limit) + "</li>").join("");
    const button = el("verify-run");
    if (button) {
      button.addEventListener("click", async () => {
        if (this.busy) return;
        this.busy = true;
        button.disabled = true;
        try { await this.verifyBundle(select ? select.value : BUNDLES[0].id); }
        finally { this.busy = false; button.disabled = false; }
      });
    }
  }
}

Page.verifierPromise = null;

export class App {}

if (typeof window !== "undefined") {
  App.page = new Page();
  App.page.start();
}
