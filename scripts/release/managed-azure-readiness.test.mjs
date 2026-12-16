import { describe, expect, it } from "vitest";
import { bootstrapFailure, readiness } from "./managed-azure-readiness.mjs";
import { SELFSERVE_RELEASE_HOST_ID as deploymentId, SELFSERVE_RELEASE_ORIGIN as origin, SELFSERVE_RELEASE_PROFILE } from "./managed-azure-selfserve-profile.mjs";

const env = {
  CONTROL_PLANE_URL: "https://ops.example.test/",
  CONTROL_PLANE_AGENT_API_KEY: "synthetic-api-key",
  MANAGED_AZURE_ACR_NAME: "registry1",
  MANAGED_AZURE_ACR_RESOURCE_GROUP: "rg-registry",
  RELEASE_INPUT_DEPLOYMENT_ID: deploymentId,
  RELEASE_INPUT_WORKLOAD_CLASS: "ACTIVE_CLIENT_PRIMARY",
  RELEASE_INPUT_RELEASE_SHA: "b".repeat(40),
  RELEASE_INPUT_REASON: "Synthetic release",
};

function fixture() {
  const requests = [];
  const target = {
    acrName: "registry1", acrServer: "registry1.azurecr.io", resourceGroup: "group",
    subscriptionId: "123e4567-e89b-42d3-a456-426614174002", webAppName: "web", workerAppName: "worker",
  };
  const preflight = {
    deploymentId, origin, target, protectedReleaseProfile: SELFSERVE_RELEASE_PROFILE, targetDigest: "d".repeat(64),
    deployment: { deploymentId, workloadClass: "ACTIVE_CLIENT_PRIMARY", deploymentKind: "REMOTE_MANAGED", releaseEligible: true },
    release: { baselineImageTag: "sha-" + "a".repeat(40), baselineVersion: "release-1" },
    authorityDigest: "e".repeat(64), writeIntentProtocolVersion: 3,
  };
  const configured = {
    deploymentId, status: "RECONCILIATION_READY", effects: 0, targetDigest: preflight.targetDigest,
    target: {
      ...target, deploymentId, origin, activationPolicy: "EXCLUSIVE", deploymentKind: "REMOTE_MANAGED",
      acrResourceGroup: env.MANAGED_AZURE_ACR_RESOURCE_GROUP,
      releaseApproval: { gitSha: env.RELEASE_INPUT_RELEASE_SHA, schemaApprovalDigest: "1".repeat(64) },
      recovery: { gitSha: "c".repeat(40), releaseVersion: "prior", schemaCompatibilityApprovalDigest: "2".repeat(64) },
    },
  };
  const recovery = { deploymentId, target, phase: "MUTATING", fence: 5, rollbackRecorded: true, expiresAt: "2026-12-12T00:00:00Z", recovery: "private" };
  const replies = { preflight, reconcile_managed_azure_target: configured, get_recovery: recovery };
  const mock = async (url, request) => {
    const { params, id } = JSON.parse(request.body);
    requests.push({ url, request, params });
    const result = replies[params.arguments.operation || params.name];
    if (result instanceof Response) return result;
    return Response.json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } });
  };
  return { requests, preflight, configured, recovery, replies, mock };
}

describe("read-only managed Azure readiness", () => {
  const blocked = "MANAGED_RELEASE_RECOVERY_REQUIRED";
  const request = { deploymentId, workloadClass: "ACTIVE_CLIENT_PRIMARY", acrName: "registry1", acrServer: "registry1.azurecr.io" };

  it("reads only the retained Selfserve lease and preserves the rejection on expiry", async () => {
    const { mock, requests, recovery } = fixture();
    recovery.phase = "RECOVERY_REQUIRED";
    recovery.leaseId = "private-lease";
    const error = await bootstrapFailure(409, blocked, request, env, mock);
    expect(requests.map(r => r.params)).toEqual([{ name: "managed_release_lease", arguments: {
      deploymentId, operation: "get_recovery", acrName: "registry1", acrServer: "registry1.azurecr.io",
    } }]);
    expect(error).toContain(blocked);
    expect(error).toContain("Phase RECOVERY_REQUIRED, fence 5, lease expiry 2026-12-12T00:00:00.000Z. Rollback record present.");
    expect(error).not.toMatch(/private|synthetic-api-key|registry1/);
  });

  it("does not probe recovery for other failures, hosts, registries or permissions", async () => {
    const { mock, requests } = fixture();
    for (const [status, code, change] of [
      [409, "MANAGED_RELEASE_TARGET_OVERLAP", {}], [403, blocked, {}],
      [409, blocked, { deploymentId: "123e4567-e89b-42d3-a456-426614174003" }],
      [409, blocked, { workloadClass: "ACTIVE_CLIENT_CANARY" }],
      [409, blocked, { acrServer: "other.azurecr.io" }],
    ]) await bootstrapFailure(status, code, { ...request, ...change }, env, mock);
    expect(requests).toHaveLength(0);
  });

  it("keeps the original block when the read fails or cannot prove the same target and rollback record", async () => {
    for (const change of [{ target: { acrName: "other" } }, { rollbackRecorded: false }, { phase: "private" }, { fence: 0 }]) {
      const { mock, recovery } = fixture();
      Object.assign(recovery, change);
      expect(await bootstrapFailure(409, blocked, request, env, mock)).toMatch(/MANAGED_RELEASE_RECOVERY_REQUIRED.*Recovery status unverified\.$/);
    }
    const error = await bootstrapFailure(409, blocked, request, env, async () => { throw new Error("private"); });
    expect(error).toContain("Recovery status unverified.");
    expect(error).not.toMatch(/private|fence/);
  });

  it("binds the approval and recovery evidence before any freeze or build", async () => {
    const { requests, mock } = fixture();
    expect(await readiness("check", env, mock)).toEqual({ outputs: {
      baseline_sha: "a".repeat(40), baseline_version: "release-1", recovery_sha: "c".repeat(40), already_current: false,
      target_digest: "d".repeat(64), schema_approval_digest: "1".repeat(64), recovery_approval_digest: "2".repeat(64),
    } });
    expect(requests.map(r => r.params)).toEqual([
      { name: "managed_release_lease", arguments: { operation: "preflight", deploymentId,
        workloadClass: "ACTIVE_CLIENT_PRIMARY", acrName: "registry1", acrServer: "registry1.azurecr.io" } },
      { name: "reconcile_managed_azure_target", arguments: { deploymentId, execute: false, reason: env.RELEASE_INPUT_REASON } },
    ]);
    for (const { url, request } of requests) {
      expect(url).toBe("https://ops.example.test/api/control-plane/mcp");
      expect(request.redirect).toBe("error");
      expect(request.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("identifies an already recorded release without a write or a live verification claim", async () => {
    const { preflight, mock } = fixture();
    preflight.release.baselineImageTag = "sha-" + env.RELEASE_INPUT_RELEASE_SHA;
    expect((await readiness("check", env, mock)).outputs.already_current).toBe(true);
  });

  it("allows proof preparation before candidate registration but requires approval before freeze", async () => {
    const { configured, mock } = fixture();
    configured.target.releaseApproval.gitSha = "a".repeat(40);
    expect((await readiness("prepare", env, mock)).outputs.schema_approval_digest).toBe("");
    expect((await readiness("check", env, mock)).error).toContain("MANAGED_RELEASE_SCHEMA_APPROVAL_REQUIRED");
    configured.target.recovery.gitSha = env.RELEASE_INPUT_RELEASE_SHA;
    expect((await readiness("prepare", env, mock)).error).toContain("MANAGED_RELEASE_RECOVERY_PREFLIGHT_FAILED");
  });

  it("accepts one other protected dedicated primary with matching target identity", async () => {
    const { preflight, configured, mock } = fixture();
    const dedicated = "123e4567-e89b-42d3-a456-426614174003";
    preflight.deploymentId = preflight.deployment.deploymentId = configured.deploymentId = configured.target.deploymentId = dedicated;
    preflight.origin = configured.target.origin = "https://dedicated.example.test";
    preflight.deployment.deploymentKind = configured.target.deploymentKind = "HOSTED_DEDICATED";
    delete preflight.targetDigest;
    delete preflight.protectedReleaseProfile;
    configured.target.activationPolicy = "STANDARD";
    expect((await readiness("check", { ...env, RELEASE_INPUT_DEPLOYMENT_ID: dedicated }, mock)).outputs.target_digest).toBe(configured.targetDigest);
  });

  it.each([
    ["wrong host", f => { f.preflight.origin = "https://unrelated.example.test"; }],
    ["unprotected host", f => { delete f.preflight.protectedReleaseProfile; }],
    ["changed binding", f => { f.configured.targetDigest = "a".repeat(64); }],
    ["wrong registry", f => { f.configured.target.acrName = "registry2"; }],
    ["different worker", f => { f.configured.target.workerAppName = "worker2"; }],
    ["ineligible", f => { f.preflight.deployment.releaseEligible = false; }],
    ["unsafe activation", f => { f.configured.target.activationPolicy = "STANDARD"; }],
    ["unexpected effects", f => { f.configured.effects = 1; }],
  ])("rejects %s", async (_, change) => {
    const f = fixture();
    change(f);
    expect((await readiness("check", env, f.mock)).error).toContain("MANAGED_RELEASE_TARGET_CONFIG_CONFLICT");
  });

  it("distinguishes missing schema approval from unsafe recovery", async () => {
    const { configured, mock } = fixture();
    configured.target.releaseApproval.gitSha = "0".repeat(40);
    expect((await readiness("check", env, mock)).error).toContain("MANAGED_RELEASE_SCHEMA_APPROVAL_REQUIRED");
    configured.target.releaseApproval.gitSha = env.RELEASE_INPUT_RELEASE_SHA;
    for (const gitSha of [env.RELEASE_INPUT_RELEASE_SHA, "a".repeat(40) + "\nextended=true", ["a".repeat(40)]]) {
      configured.target.recovery.gitSha = gitSha;
      expect((await readiness("check", env, mock)).error).toContain("MANAGED_RELEASE_RECOVERY_PREFLIGHT_FAILED");
    }
  });

  it("rejects invalid release inputs or non-HTTPS Ops before connecting", async () => {
    const { requests, mock } = fixture();
    for (const invalid of [
      { RELEASE_INPUT_WORKLOAD_CLASS: "ACTIVE_CLIENT_CANARY" }, { RELEASE_INPUT_RELEASE_SHA: "main" },
      { RELEASE_INPUT_REASON: "" }, { CONTROL_PLANE_URL: "http://ops.example.test" },
    ]) expect((await readiness("check", { ...env, ...invalid }, mock)).error).toBeDefined();
    expect(requests).toHaveLength(0);
  });

  it("reports only a known Ops code and never the raw diagnostic", async () => {
    const { replies, mock, requests } = fixture();
    replies.preflight = Response.json({ error: { code: "MANAGED_RELEASE_ACCOUNT_AUTHORITY_REQUIRED", message: "private" } }, { status: 409 });
    const { error } = await readiness("check", env, mock);
    expect(error).toContain("MANAGED_RELEASE_ACCOUNT_AUTHORITY_REQUIRED");
    expect(error).not.toContain("private");
    expect(requests).toHaveLength(1);
  });

  describe("ineligible Selfserve primary", () => {
    const code = "MANAGED_RELEASE_TARGET_INELIGIBLE";
    const rejection = (status = 409) => Response.json({ error: { code, message: "private detail" } }, { status });
    const row = {
      id: deploymentId, url: origin, cloudProvider: "AZURE", environment: "production", deploymentKind: "REMOTE_MANAGED",
      customerAccountId: "private-account", deploymentStatus: "ACTIVE", provisioningStatus: "active",
      releaseLeaseOwner: "private-owner", notes: "private\n::notice::injected",
    };

    it("reads only the exact deployment after a refused preflight and keeps the block", async () => {
      const { replies, mock, requests } = fixture();
      replies.preflight = rejection();
      replies.get_customer_deployment_status = { ...row, url: `${origin}/`, deploymentStatus: "DEGRADED" };
      const result = await readiness("prepare", env, mock);
      expect(requests.map(r => r.params)).toEqual([
        { name: "managed_release_lease", arguments: { ...request, operation: "preflight" } },
        { name: "get_customer_deployment_status", arguments: { deploymentId } },
      ]);
      expect(result).toEqual({ error: `${code} Verify this is the active managed primary host. Ops reports degraded Selfserve health. Review the last health check and the serving web and worker versions.` });
    });

    it.each([
      [{ ...row, deploymentStatus: "SUSPENDED" }, "suspended or retired"],
      [{ ...row, deploymentStatus: "PROVISIONING" }, "incomplete Selfserve setup"],
      [{ ...row, provisioningStatus: "private\n::notice::injected" }, "provisioning is not active"],
      [{ ...row, customerAccountId: null }, "customer account binding"],
      [{ ...row, deploymentKind: "HOSTED_DEDICATED" }, "provider, environment and deployment kind"],
      [row, "Reconcile the rejected preflight"],
      [{ ...row, id: "other" }, "status unverified"],
      [{ ...row, url: `${origin}/private` }, "status unverified"],
      [{ ...row, deploymentStatus: "private" }, "status unverified"],
      [rejection(403), "status unverified"],
      [null, "status unverified"],
    ])("keeps the original block and emits only fixed guidance for case %#", async (status, detail) => {
      const { replies, mock, requests } = fixture();
      replies.preflight = rejection();
      replies.get_customer_deployment_status = status;
      const result = await readiness("check", env, mock);
      expect(result.outputs).toBeUndefined();
      expect(result.error).toMatch(/^MANAGED_RELEASE_TARGET_INELIGIBLE /);
      expect(result.error).toContain(detail);
      expect(result.error).not.toMatch(/private|injected|synthetic-api-key|\n/);
      expect(requests).toHaveLength(2);
    });

    it("skips the status lookup for other deployments and permission denials", async () => {
      for (const [id, status] of [["123e4567-e89b-42d3-a456-426614174003", 409], [deploymentId, 403]]) {
        const { replies, mock, requests } = fixture();
        replies.preflight = rejection(status);
        const result = await readiness("prepare", { ...env, RELEASE_INPUT_DEPLOYMENT_ID: id }, mock);
        expect(result.error).toContain(status === 403 ? "CONTROL_PLANE_PERMISSION_DENIED" : code);
        expect(requests).toHaveLength(1);
      }
    });
  });

  it("checks retained recovery once on generic rejection and prints only the bound phase, fence and expiry", async () => {
    const { replies, mock, requests } = fixture();
    replies.preflight = Response.json({ error: { code: "PRIVATE", message: "private" } }, { status: 409 });
    const { error } = await readiness("check", env, mock);
    expect(error).toContain("MUTATING, fence 5, lease expiry 2026-12-12T00:00:00.000Z");
    expect(error).not.toMatch(/private|synthetic-api-key/i);
    expect(requests.map(r => r.params.arguments.operation)).toEqual(["preflight", "get_recovery"]);
  });

  it("never infers a stale lock from an ambiguous freeze failure", async () => {
    const { replies, recovery, mock } = fixture();
    recovery.deploymentId = "different";
    expect((await readiness("diagnose", env, mock)).error).toMatch(/^UNKNOWN/);
    replies.get_recovery = Response.json({ error: { code: "MANAGED_RELEASE_RECOVERY_REQUIRED" } }, { status: 409 });
    expect((await readiness("diagnose", env, mock)).error).toMatch(/^UNKNOWN/);
    expect((await readiness("diagnose", env, async () => { throw new Error("private"); })).error).toMatch(/^UNKNOWN/);
  });
});
