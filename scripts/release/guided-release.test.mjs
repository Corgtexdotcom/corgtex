import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { approved, fullCiRun, requireAutomaticPlan, trustedRun } from "./guided-release.mjs";
import { SELFSERVE_RELEASE_HOST_ID } from "./managed-azure-selfserve-profile.mjs";

const repo = "Corgtexdotcom/corgtex";
const read = name => parse(readFileSync(".github/workflows/" + name + ".yml", "utf8"));
const sha = "a".repeat(40);
const env = {
  GITHUB_REPOSITORY: repo, GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_ACTOR: "puncar-dev",
  GITHUB_WORKFLOW_REF: repo + "/.github/workflows/guided-release.yml@refs/heads/main",
  GITHUB_REF: "refs/heads/main", GITHUB_REF_PROTECTED: "true", GITHUB_RUN_ID: "42", GITHUB_RUN_ATTEMPT: "1",
  GITHUB_SHA: sha, RELEASE_INPUT_RELEASE_SHA: sha, RELEASE_INPUT_REASON: "Verify delivery",
  RELEASE_INPUT_DEPLOYMENT_ID: SELFSERVE_RELEASE_HOST_ID, RELEASE_INPUT_WORKLOAD_CLASS: "ACTIVE_CLIENT_PRIMARY",
};

describe("guided main-only release", () => {
  it("rejects every untrusted source, different target, or replay", async () => {
    await expect(trustedRun(env)).resolves.toBeUndefined();
    for (const key of Object.keys(env).filter(key => key !== "GITHUB_RUN_ID")) {
      await expect(trustedRun({ ...env, [key]: "other" })).rejects.toThrow();
    }
  });

  it("accepts repository administrators as operators while retaining owner review", async () => {
    const user = { login: "release-admin", id: 71 };
    const actor = { ...env, GITHUB_ACTOR: user.login, GITHUB_ACTOR_ID: "71" };
    await trustedRun(actor, async () => ({ permission: "admin", user }));
    await expect(trustedRun(actor, async () => ({ permission: "maintain", user }))).rejects.toThrow();
    await expect(approved(actor, async () => [{ state: "approved", user,
      environments: [{ name: "selfserve-release-approval" }] }])).rejects.toThrow(/Missing owner/);
    const { jobs } = read("guided-release");
    for (const job of ["source", "record-check", "preview", "approve", "automatic", "execute", "record"]) {
      const step = jobs[job].steps.find(item => /(?:guided-release|accepted-selfserve)\.mjs /.test(item.run));
      expect(step.env.GITHUB_TOKEN).toBe("${{ github.token }}");
      expect(jobs[job].permissions.actions).toBe("read");
    }
  });

  it("does not accept an empty or auto-created approval environment", async () => {
    const good = { state: "approved", user: { login: "puncar-dev" }, environments: [{ name: "selfserve-release-approval" }] };
    await approved(env, async path => {
      expect(path).toBe("actions/runs/42/approvals");
      return [good];
    });
    await expect(approved({ ...env, GITHUB_ACTOR: "github-actions[bot]" }, async () => [good]))
      .rejects.toThrow(/cannot use manual approval/);
    for (const reviews of [[], [{ ...good, user: { login: "outsider" } }], [{ ...good, state: "rejected" }],
      [{ ...good, environments: [{ name: "fleet-release-production" }] }]]) {
      await expect(approved(env, async () => reviews)).rejects.toThrow(/Missing owner/);
    }
  });

  it("requires a fresh dedicated preview and acceptance recording for the automatic gate", () => {
    const gate = { ...env, GITHUB_ACTOR: "github-actions[bot]", AUTO_OPERATION: "release",
      AUTO_CREDENTIAL_SOURCE: "dedicated", AUTO_RECORD_ACCEPTANCE: "true",
      APPROVED_PLAN: "a".repeat(64), INVENTORY_EXPIRY: "2026-01-01T01:00:00Z" };
    const now = () => Date.parse("2026-01-01T00:00:00Z");
    expect(() => requireAutomaticPlan(gate, now)).not.toThrow();
    for (const change of [{ GITHUB_ACTOR: "puncar-dev" }, { AUTO_OPERATION: "preview" },
      { AUTO_CREDENTIAL_SOURCE: "fleet" }, { AUTO_RECORD_ACCEPTANCE: "false" },
      { APPROVED_PLAN: "" }, { APPROVED_PLAN: "x".repeat(64) }, { INVENTORY_EXPIRY: "" },
      { INVENTORY_EXPIRY: "2026-01-01T00:00:00Z" }]) {
      expect(() => requireAutomaticPlan({ ...gate, ...change }, now)).toThrow();
    }
  });

  it("separates owner review from verified automatic dispatches and binds both to the preview", () => {
    const { jobs, env: inputs } = read("guided-release");
    expect(inputs).toMatchObject({
      AUTO_REQUEST_ID: "${{ inputs.request_id }}", AUTO_OPERATION: "${{ inputs.operation }}",
      AUTO_CREDENTIAL_SOURCE: "${{ inputs.credential_source }}", AUTO_RECORD_ACCEPTANCE: "${{ inputs.record_acceptance }}",
    });
    expect(jobs.approve.if).toContain("github.actor != 'github-actions[bot]'");
    expect(jobs.automatic.needs).toBe("preview");
    expect(jobs.automatic.if).toContain("github.actor == 'github-actions[bot]'");
    expect(jobs.automatic.if).toContain("inputs.operation == 'release'");
    expect(jobs.automatic.if).toContain("needs.preview.result == 'success'");
    expect(jobs.automatic.environment).toBeUndefined();
    expect(jobs.automatic.permissions).toEqual({ contents: "read", actions: "read" });
    expect(jobs.automatic.steps.at(-1)).toMatchObject({
      run: "node scripts/release/guided-release.mjs automatic",
      env: { APPROVED_PLAN: "${{ needs.preview.outputs.plan }}", INVENTORY_EXPIRY: "${{ needs.preview.outputs.expires }}" },
    });
    for (const job of [jobs.execute, jobs.record]) {
      expect(job.needs).toEqual(expect.arrayContaining(["approve", "automatic", "preview"]));
      expect(job.if).toContain("github.actor == 'github-actions[bot]' && needs.automatic.result == 'success' && needs.approve.result == 'skipped'");
      expect(job.if).toContain("github.actor != 'github-actions[bot]' && needs.approve.result == 'success' && needs.automatic.result == 'skipped'");
      expect(job.steps.at(-1).env.APPROVED_PLAN).toBe("${{ needs.preview.outputs.plan }}");
    }
    const steps = jobs.preview.steps;
    const registration = steps.findIndex(step => step.run === "node scripts/release/managed-azure-readiness.mjs check");
    expect(registration).toBeGreaterThanOrEqual(0);
    expect(registration).toBeLessThan(steps.findIndex(step => step.id === "inventory"));
  });

  it("does not promote a docs pass, wrong SHA, partial rerun or cancelled run as full CI", async () => {
    const run = { head_sha: sha, head_branch: "main", event: "push", id: 5, head_repository: { full_name: repo },
      conclusion: "success", status: "completed" };
    const checks = ["Lint, Typecheck & Native Checks", "Lint, Typecheck & Test", "Build application and site",
      "Verify database fixtures and schema", ...[1,2,3,4,5].map(i => "Unit & Integration Tests (" + i + "/5)")];
    const check = (candidate, jobs = checks) => fullCiRun(sha, async path => path.includes("/jobs")
      ? { jobs: jobs.map(name => ({ name, conclusion: "success" })) } : { workflow_runs: [candidate] });
    expect(await check(run)).toBe(5);
    expect(await check({ ...run, event: "workflow_dispatch" })).toBe(5);
    for (const override of [{ head_sha: "b".repeat(40) }, { head_branch: "other" }, { event: "pull_request" },
      { conclusion: "cancelled" }, { status: "in_progress" }]) {
      expect(await check({ ...run, ...override })).toBeNull();
    }
    expect(await check(run, ["Build", "Database Sync", "Lint, Typecheck & Test"])).toBeNull();
    expect(await check(run, checks.slice(0, -1))).toBeNull();
  });

  it("only offers protected fleet credentials by explicit choice after the readiness check", () => {
    const { on, jobs } = read("guided-release");
    expect(on.workflow_dispatch.inputs.credential_source).toMatchObject({
      type: "choice", required: true, options: ["dedicated", "fleet"], default: "dedicated",
    });
    const check = jobs.source.steps.find(step => step.id === "check");
    expect(check.env.CREDENTIAL_SOURCE).toBe("${{ inputs.credential_source }}");
    // Stub checkout and CI evidence, then exercise the actual dispatch validation.
    const run = source => spawnSync("bash", ["-ec", `git() { echo "$GITHUB_SHA"; }
      node() { :; }
      ${check.run}`], { env: { GITHUB_SHA: sha, CREDENTIAL_SOURCE: source } });
    for (const source of ["dedicated", "fleet"]) expect(run(source).status).toBe(0);
    for (const source of ["", "FLEET", "fleet-release-production", "other"]) expect(run(source).status).toBe(1);
    expect(jobs.readiness.needs).toBe("source");
    const settings = jobs["acceptance-settings"];
    expect(settings.needs).toBe("readiness");
    expect(settings.if).toBeUndefined();
    expect(settings.environment).toBe("${{ inputs.credential_source == 'fleet' && 'fleet-release-production' || 'selfserve-release-validation' }}");
    expect(jobs.images.if).toContain("needs.acceptance-settings.result == 'success'");
    for (const [job, names] of [
      [jobs.images, ["NEXT_SERVER_ACTIONS_ENCRYPTION_KEY"]],
      [jobs.validation, ["SELFSERVE_VALIDATION_EMAIL", "SELFSERVE_VALIDATION_PASSWORD", "SELFSERVE_SCHEMA_AUDITOR_URL"]],
    ]) {
      expect(job.with.use_fleet_credentials).toBe("${{ inputs.credential_source == 'fleet' }}");
      const called = parse(readFileSync(job.uses, "utf8"));
      // Environment-only secrets also need a named pass through the reusable workflow boundary.
      expect(job.secrets).toEqual(Object.fromEntries(names.map(name => [name, "${{ secrets." + name + " }}"])));
      expect(called.on.workflow_call.secrets).toEqual(Object.fromEntries(names.map(name => [name, { required: true }])));
      expect(called.on.workflow_call.inputs.use_fleet_credentials).toEqual({ type: "boolean", required: true });
      expect(called.on.workflow_dispatch?.inputs.use_fleet_credentials).toBeUndefined();
    }
    for (const job of [jobs.readiness, jobs.preview, jobs.execute]) expect(job.environment).toBe("managed-azure-release-production");
  });

  it("uses one dispatch, one frozen inventory and an approval before the existing transaction", () => {
    const workflow = read("guided-release");
    const { jobs } = workflow;
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(workflow.on.workflow_dispatch.inputs.operation.default).toBe("preview");
    expect(workflow.concurrency).toEqual({ group: "managed-azure-release-" + SELFSERVE_RELEASE_HOST_ID, "cancel-in-progress": false });
    expect(JSON.stringify(workflow).match(/freeze_managed_release_inventory/g)).toHaveLength(1);
    expect(jobs.approve.environment).toBe("selfserve-release-approval");
    expect(jobs.approve.needs).toBe("preview");
    expect(jobs.execute.needs).toContain("approve");
    expect(jobs.execute.if).toContain("needs.approve.result == 'success'");
    expect(jobs.execute.steps.at(-1).env.INVENTORY_REF).toContain("needs.preview.outputs.ref");
    expect(jobs.execute.steps.at(-1).env.APPROVED_PLAN).toContain("needs.preview.outputs.plan");
    expect(jobs.validation.with.web_digest).toContain("needs.images.outputs.web_digest");
    expect(jobs.validation.with.expected_git_sha).toContain("github.sha");
    expect(jobs.result.steps[0].run).toContain("success:success:true:true");
    for (const job of Object.values(read("managed-azure-release").jobs)) {
      const steps = JSON.stringify(job.steps);
      expect(steps).toContain("managed-azure-readiness.mjs diagnose");
      if (steps.includes("--execute true")) {
        expect(steps.indexOf("--execute false")).toBeLessThan(steps.indexOf("--execute true"));
        expect(steps).toContain("managed-azure-single-run-preflight.mjs preflight");
      }
    }
  });
});
