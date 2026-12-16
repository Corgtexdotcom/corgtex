import { spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { parse } from "yaml";
import { validationRunTarget, selfserveReadRequestAllowed, SELFSERVE_VALIDATION_TARGET as target } from "./lib/selfserve-validation-target.mjs";
import { navigationFailureKind } from "./selfserve-validation-navigation.mjs";
import { buildObservationSummary } from "./post-deploy-observation-gate.mjs";
import { scheduledHealth } from "./production-scheduled-health.mjs";
import { OPS_HEALTH_URL } from "./ops-public-health.mjs";
import { databaseIdentity } from "./accepted-core-baseline.mjs";

const ci = parse(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"));
const validation = parse(readFileSync(new URL("../.github/workflows/production-validation.yml", import.meta.url), "utf8"));
const SHA = "b".repeat(40), SOURCE = "a".repeat(40);
const health = () => ({ status: "ok", service: "web", database: "up", schema: "ready", app: "corgtex", auth: "password-session",
  release: { gitSha: SHA, configured: { gitSha: SHA }, runtime: { gitSha: SHA, evidence: "baked" } } });

describe("scheduled public health", () => {
  it("uses a credential-free job and skips the entire authenticated chain", () => {
    const schedule = validation.jobs["scheduled-health"];
    expect(schedule.if).toContain("github.event_name == 'schedule'");
    expect(schedule.permissions).toEqual({ contents: "read" });
    expect(schedule.environment).toBeUndefined();
    expect(JSON.stringify(schedule)).not.toMatch(/secrets\.|id-token|workflow_dispatch|git push/);
    expect(schedule.steps.at(-1).env).toEqual({ SELFSERVE_VALIDATION_ACCEPTED_SHA: "${{ vars.SELFSERVE_VALIDATION_ACCEPTED_SHA }}" });
    expect(schedule.steps.at(-1).run).toBe("node scripts/production-scheduled-health.mjs");
    expect(validation.jobs["validation-context"].if).toBe(
      "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && github.repository == 'Corgtexdotcom/corgtex'");
    for (const [name, job] of Object.entries(validation.jobs)) {
      if (name !== "scheduled-health" && name !== "validation-context") expect(job.needs).toContain("validation-context");
    }
  });
  it("reads only pinned public health endpoints and distinguishes the accepted and baked versions", async () => {
    const urls = [];
    const fetchImpl = async (url, opts) => {
      expect(opts).toMatchObject({ method: "GET", redirect: "error" });
      expect(opts.headers).toEqual({ Accept: "application/json", "Cache-Control": "no-cache" });
      urls.push(url);
      return Response.json(health());
    };
    expect((await scheduledHealth({ acceptedSha: SHA, fetchImpl })).ok).toBe(true);
    expect(urls).toEqual([`${target.origin}/api/health`, OPS_HEALTH_URL]);
    const drift = await scheduledHealth({ acceptedSha: SOURCE, fetchImpl });
    expect(drift.ok).toBe(false);
    expect(drift.summary).toContain(SHA);
    expect(drift.summary).toContain(SOURCE);
    expect(drift.summary).toContain("Reconcile");
  });
  it.each(["ops", "configured-only", "drift", "unhealthy", "bad-json", "bad-accepted"])(
    "fails safely on %s without exposing response or input values", async (scenario) => {
      const marker = "PRIVATE_UNTRUSTED_VALUE";
      const fetchImpl = async (url) => {
        const payload = { ...health(), marker };
        if (url === OPS_HEALTH_URL) {
          if (scenario === "ops") payload.schema = "down";
        } else {
          if (scenario === "bad-json") return new Response(marker, { headers: { "content-type": "application/json" } });
          if (scenario === "configured-only") delete payload.release.runtime;
          if (scenario === "drift") payload.release.configured.gitSha = marker;
          if (scenario === "unhealthy") payload.database = "down";
        }
        return Response.json(payload);
      };
      const result = await scheduledHealth({ acceptedSha: scenario === "bad-accepted" ? marker : SHA, fetchImpl });
      expect(result.ok).toBe(false);
      expect(result.summary).not.toContain(marker);
    });
});

describe("guided release validation settings", () => {
  const check = parse(readFileSync(new URL("../.github/actions/check-guided-validation/action.yml", import.meta.url), "utf8"));
  const run = (index, env) => spawnSync("bash", ["-ec", check.runs.steps[index].run], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
  it("uses the same Azure-hosted runner as live validation whenever preflight opens the auditor connection", () => {
    const runner = validation.jobs["selfserve-live"]["runs-on"];
    const guided = parse(readFileSync(".github/workflows/guided-release.yml", "utf8")).jobs["acceptance-settings"];
    const readiness = parse(readFileSync(".github/workflows/release-readiness.yml", "utf8")).jobs.validation;
    expect(readiness["runs-on"]).toBe(runner);
    expect(guided["runs-on"]).toBe("${{ inputs.record_acceptance && '" + runner + "' || 'ubuntu-24.04' }}");
    for (const job of [readiness, guided]) {
      expect(job.steps[0]).toMatchObject({ shell: "bash", run: "git config --global core.autocrlf false" });
      expect(job.steps.at(-1).with["check-auditor"]).toBe(job === guided ? "${{ inputs.record_acceptance }}" : "true");
    }
    expect(check.runs.steps.every(step => step.shell === "bash")).toBe(true);
  });
  it("checks pinned fixture images before deployment", () => {
    const env = { SELFSERVE_ISOLATED_BROWSER_IMAGE: "mcr.microsoft.com/playwright@sha256:" + "2".repeat(64),
      SELFSERVE_ISOLATED_PG_IMAGE: "pgvector/pgvector@sha256:" + "3".repeat(64) };
    expect(run(0, env).status).toBe(0);
    expect(run(0, { ...env, SELFSERVE_ISOLATED_PG_IMAGE: "pgvector/pgvector:latest" }).status).not.toBe(0);
  });
  it("checks dedicated credentials and schema binding locally and sanitizes URL errors", () => {
    const url = "postgresql://auditor:synthetic@localhost/corgtex?schema=public&sslmode=verify-full";
    const env = { SELFSERVE_VALIDATION_EMAIL: "owner@example.invalid", SELFSERVE_VALIDATION_PASSWORD: "fixture",
      SELFSERVE_DATABASE_IDENTITY_SHA256: databaseIdentity(url), SELFSERVE_SCHEMA_AUDITOR_URL: url };
    expect(run(1, env).status).toBe(0);
    for (const bad of [{ SELFSERVE_VALIDATION_PASSWORD: "" }, { SELFSERVE_SCHEMA_AUDITOR_URL: "PRIVATE_SECRET" },
      { SELFSERVE_DATABASE_IDENTITY_SHA256: "0".repeat(64) }]) {
      const result = run(1, { ...env, ...bad });
      expect(result.status).not.toBe(0);
      expect(result.stderr + result.stdout).not.toMatch(/PRIVATE_SECRET|synthetic/);
    }
  });
});

describe("one pinned target through the entire automatic validation chain", () => {
  it("keeps the live auditor on Azure with the same source bytes and Bash arguments", () => {
    const live = validation.jobs["selfserve-live"];
    expect(live["runs-on"]).toBe("windows-2025");
    expect(live.defaults.run.shell).toBe("bash");
    const preserveBytes = live.steps.findIndex(step => step.run === "git config --global core.autocrlf false");
    expect(preserveBytes).toBeGreaterThanOrEqual(0);
    expect(preserveBytes).toBeLessThan(live.steps.findIndex(step => step.uses === "actions/checkout@v5"));
    expect(live.steps.some(step => step.run === "npx playwright install chromium")).toBe(true);
    expect(live.steps.some(step => step["working-directory"] === ".accepted-source")).toBe(false);
  });
  it("observes only a completed Selfserve proof from a trusted production validation run", () => {
    const observe = validation.jobs["observe-prod"];
    expect(ci.jobs["observe-prod"]).toBeUndefined();
    expect(observe.needs).toEqual(["validation-context", "selfserve-outcome"]);
    expect(observe.if).toContain("github.ref == 'refs/heads/main'");
    expect(observe.if).toContain("github.event_name == 'workflow_dispatch'");
    expect(observe.if).not.toContain("schedule");
    expect(observe.environment).toBe("${{ github.workflow_ref == 'Corgtexdotcom/corgtex/.github/workflows/guided-release.yml@refs/heads/main' && 'managed-azure-release-production' || 'fleet-release-production' }}");
    expect(validation.on.workflow_call.inputs.expected_git_sha.required).toBe(true);
    expect(validation.on.workflow_call.inputs.web_digest.required).toBe(true);
    expect(validation.jobs["selfserve-isolated"].env.SELFSERVE_ISOLATED_WEB_IMAGE)
      .toContain("format('ghcr.io/corgtexdotcom/corgtex/web@{0}', inputs.web_digest)");
    expect(validation.on.workflow_call.outputs.observed.value).toBe("${{ jobs.observe-prod.outputs.observed }}");
    expect(observe.steps.at(-1).run).toContain("observed=true");
    expect(observe.if).toContain("needs.validation-context.outputs.target == 'selfserve-validation'");
    expect(observe.if).toContain("!cancelled()");
    expect(observe.if).toContain("needs.selfserve-outcome.result == 'success'");
    expect(observe.if).toContain("needs.selfserve-outcome.outputs.available == 'true'");
    expect(observe.env.PRODUCTION_VALIDATION_TARGET).toBe("${{ needs.validation-context.outputs.target }}");
    expect(observe.env.SELFSERVE_VALIDATION_EXPECTED_SHA).toBe("${{ needs.validation-context.outputs.expected_git_sha }}");
    expect(() => validationRunTarget({ eventName: "workflow_dispatch", configuredTarget: "core" })).toThrow("UNKNOWN");
    expect(validationRunTarget({ eventName: "schedule" })).toBe(target.name);
  });
  it("preserves the non-cancelling internal parity lock", () => {
    expect(validation.jobs["selfserve-parity"].concurrency).toEqual({
      group: "production-validation-work-item-parity-corgtex-validation", "cancel-in-progress": false,
    });
  });
});

describe("executed observation shell requires fresh baked health before manifest", () => {
  const script = validation.jobs["observe-prod"].steps.find((step) => step.name === "Run post-deploy observation gate").run;
  function observe(payload, mode = target.name, httpFailure = false) {
    // Only network/provider boundaries are stubbed. Run the actual shell, Node
    // health validator and manifest; never invoke curl or an observation provider.
    return spawnSync("bash", ["-c", `
      curl() { printf "%s" "$HEALTH"; ${httpFailure ? "return 22" : "return 0"}; }
      node() {
        if [[ "$1" == "scripts/post-deploy-observation-gate.mjs" ]]; then printf "%s\\n" "$@";
        elif [[ "$1" == "scripts/ops-public-health.mjs" ]]; then printf "%s\\n" "$GITHUB_SHA" "sha-$GITHUB_SHA" "main-\${GITHUB_SHA:0:12}";
        else command node "$@"; fi
      }
      ${script}`], { encoding: "utf8", env: { PATH: process.env.PATH, HEALTH: JSON.stringify(payload),
      PRODUCTION_VALIDATION_TARGET: mode, SELFSERVE_VALIDATION_EXPECTED_SHA: SHA,
      GITHUB_SHA: SOURCE, OBSERVATION_SINCE: "2026-09-16T00:00:00Z" } });
  }
  it("observes accepted baked runtime, not undeployed source, after the fresh health read", () => {
    expect(script).toContain('curl_args+=(-H "Cache-Control: no-cache")');
    const result = observe(health());
    expect(result.status, result.stderr).toBe(0);
    const manifest = JSON.parse(result.stdout.split("\n").find((line) => line.startsWith('{"gitSha"')));
    expect(manifest.gitSha).toBe(SHA);
    const summary = buildObservationSummary({ manifest, targets: "azure-selfserve,ops", since: new Date(), rows: [SHA, SOURCE].map((sha) => ({
      source: "azure_monitor", provider: "azure", instance_id: "azure-selfserve", event: "corgtex_route_error", status: "500", release_git_sha: sha,
    })) });
    expect(summary.blockingFailures.map((row) => row.release_git_sha)).toEqual([SHA]);
    expect(summary.advisoryFailures.map((row) => row.release_git_sha)).toEqual([SOURCE]);
  });
  it.each([
    ["configured-only", (h) => { delete h.release.runtime; }],
    ["provider fallback", (h) => { h.release.runtime.evidence = "legacy-provider"; }],
    ["runtime replaced", (h) => { h.release.runtime.gitSha = SOURCE; }],
    ["configured drift", (h) => { h.release.configured.gitSha = SOURCE; }],
    ["reported drift", (h) => { h.release.drift = { version: true }; }],
    ["unhealthy", (h) => { h.database = "down"; }],
  ])("stops before observation for %s", (_name, mutate) => {
    const payload = health(); mutate(payload);
    const result = observe(payload);
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("--manifest-json");
  });
  it("fails transport or a legacy target before observation", () => {
    expect(observe(health(), target.name, true).status).not.toBe(0);
    const payload = health(); delete payload.release.runtime;
    const core = observe(payload, "core");
    expect(core.status).not.toBe(0);
    expect(core.stdout).not.toContain("--manifest-json");
  });
});

describe("hydration assets and conservative navigation failure attribution", () => {
  // Public asset paths retained from runtime-4's synthetic briefing HTML.
  it.each(["layout-d21f42df678e56f4", "error-336738149b9676d3", "page-32a2abc36e398153"])("allows the retained encoded Next %s chunk", (file) => {
    const url = `${target.origin}/_next/static/chunks/app/%5Blocale%5D/workspaces/%5BworkspaceId%5D/${file}.js?dpl=1fe0d6f4b362cb5a9989e6bd98d58d8d0e41316e`;
    expect(selfserveReadRequestAllowed(url)).toBe(true);
    expect(selfserveReadRequestAllowed(url, "HEAD")).toBe(true);
    expect(selfserveReadRequestAllowed(url, "POST")).toBe(false);
    expect(selfserveReadRequestAllowed(url.replace(target.origin, "https://other.invalid"))).toBe(false);
  });
  it("retains both page and API cross-workspace denial", () => {
    for (const path of ["/en/workspaces/other", "/api/workspaces/other/support-access",
      "/_next/static/chunks%2f..%2f..%2f..%2fapi/workspaces/other"]) {
      expect(selfserveReadRequestAllowed(`${target.origin}${path}`)).toBe(false);
    }
  });
  it.each([false, true])("executes the navigation wrapper with fresh report=%s; stale or capture-only failure stays unattributed", (fresh) => {
    const directory = mkdtempSync(join(tmpdir(), "validation-navigation-"));
    const route = `/workspaces/${target.workspaceId}/meetings`;
    const row = { name: "desktop-meetings", route, status: 500 };
    const report = { baseUrl: target.origin, routeResults: [row], findings: [{ ...row, route: `${target.origin}/en${route}` }] };
    try {
      const script = `
        import { mkdirSync, writeFileSync } from "node:fs";
        import { runSelfserveNavigation } from ${JSON.stringify(new URL("./selfserve-validation-navigation.mjs", import.meta.url).href)};
        mkdirSync(".artifacts/selfserve-validation/navigation", { recursive: true });
        writeFileSync(".artifacts/selfserve-validation/live.receipt.json", JSON.stringify({ status: "passed", identityVerified: true }));
        const reportPath = ".artifacts/selfserve-validation/navigation/qa-results.json";
        const report = ${JSON.stringify(report)};
        writeFileSync(reportPath, JSON.stringify(report));
        await runSelfserveNavigation(() => {
          if (${fresh}) writeFileSync(reportPath, JSON.stringify(report));
          throw new Error("Network.getResponseBody no data");
        });
      `;
      const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: directory, encoding: "utf8", env: {} });
      expect(result.status).toBe(1);
      const receipt = JSON.parse(readFileSync(join(directory, ".artifacts/selfserve-validation/live.receipt.json"), "utf8"));
      expect(receipt.navigationPassed).toBe(false);
      expect(receipt.failureKind).toBe(fresh ? "confirmed-route" : "infrastructure-unattributed");
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
  it("requires matching confirmed HTTP findings, not browser timeout/body capture/console failures", () => {
    const route = `/workspaces/${target.workspaceId}/meetings`;
    const row = { name: "desktop-meetings", route, status: 500 };
    const report = { baseUrl: target.origin, routeResults: [row], findings: [{ ...row, route: `${target.origin}/en${route}` }] };
    expect(navigationFailureKind(report)).toBe("confirmed-route");
    for (const value of [null, {}, { ...report, baseUrl: "https://other.invalid" }, { ...report, routeResults: [] },
      { ...report, findings: [{ ...report.findings[0], status: "navigation-failed", error: "Network.getResponseBody no data" }] },
      { ...report, findings: [], consoleErrors: ["timeout"] }]) {
      expect(navigationFailureKind(value)).toBe("infrastructure-unattributed");
    }
  });
});
