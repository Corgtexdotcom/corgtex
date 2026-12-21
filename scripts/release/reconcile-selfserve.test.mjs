import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { managedAzureRevisionSuffix, managedAzureTemplateDigest, buildManagedAzureReleaseTemplate } from "./managed-azure-container-app-transport.mjs";
import { SELFSERVE_ARM_TARGET as target } from "./managed-azure-selfserve-baseline.mjs";
import { SELFSERVE_RELEASE_HOST_ID as deploymentId, SELFSERVE_RELEASE_ORIGIN as origin,
  SELFSERVE_RELEASE_PROFILE as protectedReleaseProfile } from "./managed-azure-selfserve-profile.mjs";
import { checkSource, planReconciliation, reconcile } from "./reconcile-selfserve.mjs";
import { retained } from "./retained-selfserve.mjs";

const id = i => "123e4567-e89b-42d3-a456-42661417400" + i;
const release = gitSha => ({ gitSha, imageTag: "sha-" + gitSha, version: "main-" + gitSha.slice(0, 12) });
const baseline = release(retained.baseline);
const incoming = release(retained.sha);
const env = { GITHUB_SHA: "a".repeat(40), GITHUB_RUN_ID: "1234", RELEASE_INPUT_REASON: "Observe approved pair",
  VERIFIED_SHA: retained.sha, FOCUS: "true", OBSERVED: "true", SMOKE: "true", VALIDATION: "success" };

function fixture() {
  const original = { leaseId: id(1), fence: retained.fence };
  const status = { ...original, deploymentId, origin, protectedReleaseProfile, writeIntentProtocolVersion: 3,
    target, phase: "RECOVERY_REQUIRED", rollbackRecorded: true, originatingLease: original, expiresAt: "2026-01-01T00:00:00Z",
    recovery: { stage: "DIAGNOSTIC", code: "MANAGED_RELEASE_DIAGNOSTIC_UNPROVEN" },
    release: { baselineImageTag: baseline.imageTag, baselineVersion: baseline.version,
      target: { kind: "FORWARD", imageTag: incoming.imageTag, version: incoming.version } } };
  const fields = { operationId: id(1), workspaceId: id(2), jobId: id(3), nonce: id(4),
    webGitSha: retained.sha, expectedGitSha: retained.sha };
  const receipt = { ...fields, attempts: 1, status: "COMPLETED", accepted: true, receipt: { ...fields,
    workerGitSha: retained.sha, schemaVersion: 1, completedAt: "2026-12-21T04:00:00Z" } };
  const previous = { releaseVersion: baseline.version };
  const config = { web: "sha256:" + "1".repeat(64), worker: "sha256:" + "2".repeat(64) };
  const rollback = { schemaVersion: 3, target, previous,
    exclusiveActivation: { originalMode: "Single", temporaryMode: "Multiple", configurationDigests: config },
    incoming: { webDigest: retained.web, workerDigest: retained.worker, schemaApprovalDigest: retained.schema },
    compatibleRecovery: { gitSha: retained.recovery, activationPolicy: "EXCLUSIVE", schemaCompatibilityApprovalDigest: retained.compatibility,
      web: { digest: retained.recoveryWeb }, worker: { digest: retained.recoveryWorker },
      acceptancePolicy: "AUTHENTICATED_WEB_AND_WORKER_IDENTITY_SCHEMA_V1" } };
  const apps = {};
  for (const role of ["web", "worker"]) {
    const appName = target[role + "AppName"];
    const revisionSuffix = managedAzureRevisionSuffix({ ...original, role, phase: "forward" });
    const prefix = target.acrServer + "/corgtex/" + role + "@";
    const image = prefix + retained[role];
    const old = { revisionSuffix: "old", containers: [{ name: role, image: prefix + retained.baselineWeb,
      env: [{ name: "CORGTEX_STARTUP_MODE", value: role }, { name: "CORGTEX_RELEASE_GIT_SHA", value: baseline.gitSha },
        { name: "CORGTEX_RELEASE_IMAGE_TAG", value: baseline.imageTag }, { name: "CORGTEX_RELEASE_VERSION", value: baseline.version }] }] };
    previous[role] = { image: old.containers[0].image, containerName: role, readyRevision: appName + "--old",
      templateDigest: managedAzureTemplateDigest(old) };
    const template = buildManagedAzureReleaseTemplate({ baseline: { role, template: old }, role, image,
      release: incoming, revisionSuffix, migrateWeb: role === "web" });
    apps[role] = { appName, role, containerName: role, image, imageDigest: retained[role], revisionSuffix,
      revisionName: appName + "--" + revisionSuffix, template, templateDigest: managedAzureTemplateDigest(template) };
  }
  const claim = { leaseId: id(5), deploymentId, fence: retained.fence + 1, phase: "RECOVERY_REQUIRED",
    expiresAt: new Date(Date.now() + 300_000).toISOString(), capability: "test" };
  const result = { status: "SUCCEEDED", deploymentId, fence: claim.fence, releaseImageTag: incoming.imageTag, releaseVersion: incoming.version };
  const deps = { owner: "test", status: vi.fn(async () => structuredClone(status)),
    receipt: vi.fn(async () => structuredClone(receipt)), authPreflight: async () => ({ workspaceId: fields.workspaceId }),
    readApp: async ({ role }) => apps[role], registryDigest: async role => retained[role], health: async () => true,
    readRevisionState: async () => ({ kind: "READY" }),
    readExclusiveState: vi.fn(async ({ role }) => {
      const revisionName = apps[role].revisionName;
      return { mode: "Single", provisioningState: "Succeeded", latestRevisionName: revisionName, latestReadyRevisionName: revisionName,
        revisions: [{ revisionName, active: true, replicaCount: 1 }], configurationDigest: config[role] };
    }),
    lease: vi.fn(async op => {
      if (op === "claim_recovery" || op === "heartbeat") return claim;
      if (op === "get_rollback") return rollback;
      if (op === "finalize_success") return result;
      throw new Error("Unexpected operation");
    }),
    observeNewRelease: vi.fn(async ({ onProgress, durationMs }) => { await onProgress(); return { verified: true, durationMs }; }),
  };
  return { status, receipt, apps, rollback, result, claim, deps, ops: () => deps.lease.mock.calls.map(([op]) => op) };
}

describe("late diagnostic reconciliation", () => {
  it("checks the same original receipt, real templates and ownership on both sides of fresh observation", async () => {
    const f = fixture();
    const { plan } = await planReconciliation(env, f.deps);
    expect(f.ops()).toEqual([]);
    await expect(reconcile({ ...env, APPROVED_PLAN: plan }, f.deps)).resolves.toBe(plan);
    expect(f.deps.lease.mock.calls[0][1]).toMatchObject({ expectedLeaseId: id(1), expectedFence: retained.fence, deploymentId });
    expect(f.ops()).toEqual(["claim_recovery", "heartbeat", "get_rollback", "heartbeat", "heartbeat", "finalize_success"]);
    expect(f.deps.observeNewRelease.mock.calls[0][0]).toMatchObject({ durationMs: 900_000, release: incoming });
    expect(f.deps.readExclusiveState).toHaveBeenCalledTimes(4);
    expect(f.deps.receipt.mock.calls).toEqual(Array(3).fill([id(1), retained.sha]));
  });

  it.each([
    ["pending", f => { f.receipt.accepted = false; }], ["another worker", f => { f.receipt.receipt.workerGitSha = env.GITHUB_SHA; }],
    ["another workspace", f => { f.receipt.workspaceId = f.receipt.receipt.workspaceId = id(8); }],
    ["retry", f => { f.receipt.attempts++; }], ["fence", f => { f.status.fence++; }],
    ["intervening write", f => { f.status.recovery.intents = [{}]; }],
    ["unexpired", f => { f.status.expiresAt = "2099-01-01T00:00:00Z"; }],
    ["different deployment", f => { f.apps.web.revisionSuffix = "other"; }],
    ["digest drift", f => { f.deps.registryDigest = async () => retained.worker; }],
    ["health", f => { f.deps.health = async () => false; }],
  ])("rejects %s before claiming", async (_, change) => {
    const f = fixture();
    const { plan } = await planReconciliation(env, f.deps);
    change(f);
    await expect(reconcile({ ...env, APPROVED_PLAN: plan }, f.deps)).rejects.toThrow();
    expect(f.ops()).toEqual([]);
  });

  it.each([{ FOCUS: "false" }, { OBSERVED: "false" }, { VERIFIED_SHA: env.GITHUB_SHA }, { SMOKE: "" },
    { GITHUB_RUN_ID: "4567" }, { GITHUB_SHA: retained.sha }, { APPROVED_PLAN: "b".repeat(64) }])("requires bound proof %j", async change => {
    const f = fixture();
    const { plan } = await planReconciliation(env, f.deps);
    await expect(reconcile({ ...env, APPROVED_PLAN: plan, ...change }, f.deps)).rejects.toThrow();
    expect(f.ops()).toEqual([]);
  });

  it.each([
    ["lost admission", f => { f.claim.expiresAt = "2000-01-01"; }],
    ["schema", f => { f.rollback.incoming.schemaApprovalDigest = retained.compatibility; }],
    ["recovery image", f => { f.rollback.compatibleRecovery.worker.digest = retained.worker; }],
    ["baseline", f => { f.rollback.previous.web.templateDigest = retained.web; }],
    ["changed template", f => { f.apps.worker.template.containers[0].env.push({ name: "FLAG", value: "true" }); }],
    ["other revisions", f => { f.deps.readExclusiveState.mockResolvedValueOnce({ mode: "Multiple" }); }],
    ["short observation", f => { f.deps.observeNewRelease.mockResolvedValue({ verified: true, durationMs: 1 }); }],
    ["late drift", f => { f.deps.observeNewRelease.mockImplementation(async () => {
      f.receipt.nonce = f.receipt.receipt.nonce = id(7);
      return { verified: true, durationMs: 900_000 };
    }); }],
  ])("retains the lock after %s", async (_, change) => {
    const f = fixture();
    const { plan } = await planReconciliation(env, f.deps);
    change(f);
    await expect(reconcile({ ...env, APPROVED_PLAN: plan }, f.deps)).rejects.toThrow();
    expect(f.ops()[0]).toBe("claim_recovery");
    expect(f.ops()).not.toContain("finalize_success");
  });

  it("never retries an ambiguous finalization", async () => {
    const f = fixture();
    const { plan } = await planReconciliation(env, f.deps);
    const original = f.deps.lease.getMockImplementation();
    f.deps.lease.mockImplementation(async op => {
      if (op === "finalize_success") throw new Error("lost reply");
      return original(op);
    });
    await expect(reconcile({ ...env, APPROVED_PLAN: plan }, f.deps)).rejects.toThrow("FINALIZATION_UNCONFIRMED");
    expect(f.ops().filter(x => x === "finalize_success")).toHaveLength(1);
  });

  it("checks CI on both protected sources and matches the exact failed run and historical approval", async () => {
    const repo = "Corgtexdotcom/corgtex";
    const workflow = ".github/workflows/guided-release.yml";
    const settings = { ...env, GITHUB_REPOSITORY: repo, GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_ACTOR: "Corgtex-builder",
      GITHUB_WORKFLOW_REF: repo + "/" + workflow + "@refs/heads/main", GITHUB_REF: "refs/heads/main", GITHUB_REF_PROTECTED: "true",
      GITHUB_RUN_ATTEMPT: "1", RELEASE_INPUT_RELEASE_SHA: env.GITHUB_SHA, RELEASE_INPUT_DEPLOYMENT_ID: deploymentId,
      RELEASE_INPUT_WORKLOAD_CLASS: "ACTIVE_CLIENT_PRIMARY", AUTO_OPERATION: "reconcile", AUTO_CREDENTIAL_SOURCE: "dedicated",
      AUTO_RECORD_ACCEPTANCE: "true", AZURE_SUBSCRIPTION_ID: target.subscriptionId, MANAGED_AZURE_ACR_NAME: target.acrName,
      CONTROL_PLANE_URL: "https://ops.corgtex.com" };
    const path = "actions/runs/" + retained.run;
    const checks = ["Lint, Typecheck & Native Checks", "Lint, Typecheck & Test", "Build application and site",
      "Verify database fixtures and schema", ...Array.from({ length: 5 }, (_, i) => "Unit & Integration Tests (" + (i + 1) + "/5)")];
    const evidence = {
      "branches/main": { protected: true, commit: { sha: env.GITHUB_SHA, commit: { verification: { verified: true } } } },
      [path]: { path: workflow, head_branch: "main", event: "workflow_dispatch", run_attempt: 1,
        conclusion: "failure", head_sha: retained.sha, actor: { login: "Corgtex-builder" } },
      [path + "/attempts/1/jobs?per_page=100"]: { jobs: [
        { name: "Approve Selfserve plan " + retained.originalPlan, conclusion: "success" },
        { name: "Recheck the approved plan and run the existing managed transaction", conclusion: "failure" }] },
      [path + "/approvals"]: [{ state: "approved", user: { login: "puncar-dev" }, environments: [{ name: "selfserve-release-approval" }] }],
    };
    for (const [index, sha] of [[1, env.GITHUB_SHA], [2, retained.sha]]) {
      evidence["actions/workflows/ci.yml/runs?branch=main&head_sha=" + sha + "&per_page=100"] = { workflow_runs: [
        { id: index, head_sha: sha, head_branch: "main", head_repository: { full_name: repo }, path: ".github/workflows/ci.yml",
          event: "push", status: "completed", conclusion: "success" }] };
      evidence["actions/runs/" + index + "/jobs?per_page=100"] = { jobs: checks.map(name => ({ name, conclusion: "success" })) };
    }
    const read = async key => evidence[key];
    await checkSource(settings, read);
    for (const invalid of [{ GITHUB_ACTOR: "github-actions[bot]" }, { GITHUB_RUN_ATTEMPT: "2" },
      { AUTO_CREDENTIAL_SOURCE: "fleet" }, { GITHUB_RUN_ID: retained.run }]) {
      await expect(checkSource({ ...settings, ...invalid }, read)).rejects.toThrow();
    }
    evidence[path + "/approvals"] = [];
    await expect(checkSource(settings, read)).rejects.toThrow(/Missing owner/);
    evidence[path].run_attempt = 2;
    await expect(checkSource(settings, read)).rejects.toThrow("ORIGINAL_RUN");
    evidence["actions/runs/2/jobs?per_page=100"].jobs.pop();
    await expect(checkSource(settings, read)).rejects.toThrow("SOURCE");
  });

  it("isolates the new manual operation and keeps the original validation and approval controls", () => {
    const { jobs } = parse(readFileSync(".github/workflows/guided-release.yml", "utf8"));
    expect(jobs.source.if).toContain("inputs.operation != 'reconcile'");
    expect(jobs["reconcile-plan"].if).toContain("github.actor != 'github-actions[bot]'");
    const validation = jobs["reconcile-validation"];
    expect(validation.needs).toContain("reconcile-check");
    expect(validation.uses).toBe(jobs.validation.uses);
    expect(validation.with).toMatchObject({ use_fleet_credentials: false, expected_git_sha: "${{ needs.reconcile-plan.outputs.serving_sha }}",
      web_digest: "${{ needs.reconcile-plan.outputs.web_digest }}", reconcile_plan: "${{ needs.reconcile-plan.outputs.plan }}" });
    const called = parse(readFileSync(validation.uses, "utf8"));
    expect(called.on.workflow_dispatch.inputs.reconcile_plan).toBeUndefined();
    expect(called.jobs["selfserve-live"].steps.find(s => s.id === "focus").env).toMatchObject({
      SELFSERVE_RECONCILE_PLAN: "${{ inputs.reconcile_plan }}", SELFSERVE_RECONCILE_WEB_DIGEST: "${{ inputs.web_digest }}",
    });
    const approval = jobs["reconcile-approve"];
    expect(approval.environment).toBe("selfserve-release-approval");
    expect(approval.steps).toEqual(jobs.approve.steps);
    expect(approval.if).toContain("needs.reconcile-validation.outputs.focus_passed == 'true'");
    expect(jobs.reconcile.needs).toContain("reconcile-approve");
    expect(jobs["reconcile-record"].needs).toContain("reconcile");
    expect(jobs["reconcile-result"].steps[0].run).toContain("Do not reclaim");
  });
});
