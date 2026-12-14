import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { describe, expect, it, vi } from "vitest";
import { inspectSelfserveRecovery } from "./inspect-selfserve-recovery.mjs";
import { managedAzureRevisionSuffix } from "./managed-azure-container-app-transport.mjs";
import { SELFSERVE_ARM_TARGET as target } from "./managed-azure-selfserve-baseline.mjs";
import { SELFSERVE_RELEASE_HOST_ID as deploymentId, SELFSERVE_RELEASE_ORIGIN as origin, SELFSERVE_RELEASE_PROFILE } from "./managed-azure-selfserve-profile.mjs";

const env = { AZURE_SUBSCRIPTION_ID: target.subscriptionId, MANAGED_AZURE_ACR_NAME: target.acrName,
  CONTROL_PLANE_URL: "https://ops.corgtex.com", CONTROL_PLANE_AGENT_API_KEY: "private-token" };
const id = i => "123e4567-e89b-42d3-a456-42661417400" + i;
const release = { gitSha: "a".repeat(40), imageTag: "sha-" + "a".repeat(40), version: "v2" };
const digest = role => "sha256:" + (role === "web" ? "d" : "e").repeat(64);

function fixture() {
  const status = { deploymentId, origin, protectedReleaseProfile: SELFSERVE_RELEASE_PROFILE, writeIntentProtocolVersion: 3,
    target: { ...target }, phase: "RECOVERY_REQUIRED", leaseId: id(1), fence: 41, rollbackRecorded: true,
    originatingLease: { leaseId: id(2), fence: 40 }, expiresAt: "2025-01-01T12:00:00Z",
    recovery: { stage: "FENCING", code: "MANAGED_RELEASE_CONTROL_PLANE_REJECTED" },
    release: { baselineImageTag: "sha-" + "b".repeat(40), target: { kind: "FORWARD", imageTag: release.imageTag, version: release.version } } };
  const fields = { operationId: id(2), workspaceId: id(3), jobId: id(4), nonce: id(5), webGitSha: release.gitSha, expectedGitSha: release.gitSha };
  const receipt = { ...fields, status: "COMPLETED", accepted: true, receipt: { ...fields, workerGitSha: release.gitSha } };
  const health = { status: "ok", service: "web", database: "up", schema: "ready", app: "corgtex",
    release: { ...release, runtime: { gitSha: release.gitSha, evidence: "baked" }, configured: { gitSha: release.gitSha } } };
  const requests = [];
  const fetchImpl = async (url, options) => {
    if (url === origin + "/api/health" && options.method === "GET" && options.redirect === "error") return Response.json(health);
    const { params, id } = JSON.parse(options.body);
    requests.push({ url, params, redirect: options.redirect });
    const value = params.name === "managed_release_lease" ? status : receipt;
    return Response.json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(value) }] } });
  };
  const app = role => ({ revisionName: "private-revision", template: { private: true }, imageDigest: digest(role),
    revisionSuffix: managedAzureRevisionSuffix({ ...status.originatingLease, role, phase: "forward" }) });
  const azure = {
    readApp: vi.fn(async ({ role }) => app(role)),
    readRevisionState: vi.fn(async () => ({ kind: "READY" })),
    registryDigest: vi.fn(async role => digest(role)),
  };
  return { status, receipt, health, azure, app, requests, run: (settings = env) => inspectSelfserveRecovery(settings, fetchImpl, azure) };
}

describe("read-only Selfserve recovery inspection", () => {
  it("uses the original host registry for inspection, readiness, preview and execution despite shared defaults", async () => {
    const workflow = file => parse(readFileSync(".github/workflows/" + file + ".yml", "utf8"));
    const inspect = workflow("inspect-selfserve-recovery").jobs.inspect.steps.at(-1);
    const guided = workflow("guided-release");
    expect(inspect.env.MANAGED_AZURE_ACR_NAME).toBe(target.acrName);
    expect(guided.env).toMatchObject({
      RELEASE_INPUT_DEPLOYMENT_ID: deploymentId, MANAGED_AZURE_ACR_NAME: target.acrName,
      MANAGED_AZURE_ACR_RESOURCE_GROUP: "rg-corgtex-selfserve-staging-wus3",
    });
    for (const name of ["readiness", "preview", "execute"]) {
      const job = guided.jobs[name];
      for (const scope of [job, ...job.steps]) {
        expect(scope.env?.MANAGED_AZURE_ACR_NAME).toBeUndefined();
        expect(scope.env?.MANAGED_AZURE_ACR_RESOURCE_GROUP).toBeUndefined();
      }
    }
    const f = fixture();
    const settings = { ...env, MANAGED_AZURE_ACR_NAME: inspect.env.MANAGED_AZURE_ACR_NAME };
    expect((await f.run(settings)).ok).toBe(true);
    expect(f.requests[0].params.arguments.acrServer).toBe(target.acrServer);
  });

  it("uses only status reads and binds each forward revision, image and original receipt across a renewed fence", async () => {
    const f = fixture();
    const report = await f.run();
    expect(report.ok).toBe(true);
    expect(report.summary).toContain("RECOVERY_REQUIRED");
    expect(report.summary).toContain("matched at release time");
    expect(report.summary).not.toMatch(/123e4567|private|azurecr/);
    const status = { name: "managed_release_lease", arguments: { deploymentId, operation: "get_recovery", acrName: target.acrName, acrServer: target.acrServer } };
    expect(f.requests.map(r => r.params)).toEqual([status, { name: "read_managed_release_auth",
      arguments: { deploymentId, operationId: id(2), mode: "status", expectedGitSha: release.gitSha } }, status]);
    expect(f.requests.every(r => r.url === env.CONTROL_PLANE_URL + "/api/control-plane/mcp" && r.redirect === "error")).toBe(true);
    for (const role of ["web", "worker"]) {
      expect(report.summary).toContain(digest(role));
      expect(f.azure.readApp).toHaveBeenCalledWith({ role, target, release });
      expect(f.azure.readRevisionState).toHaveBeenCalledWith({ role, target, revisionName: "private-revision", expectedTemplate: { private: true } });
      expect(f.azure.registryDigest).toHaveBeenCalledWith(role, release.imageTag);
    }
  });

  it("stops before Ops for unbound settings", async () => {
    const f = fixture();
    for (const [key, label] of [["AZURE_SUBSCRIPTION_ID", "subscription"], ["MANAGED_AZURE_ACR_NAME", "registry"], ["CONTROL_PLANE_URL", "Ops origin"]]) {
      const report = await f.run({ ...env, [key]: "https://other.test" });
      expect(report.ok).toBe(false);
      expect(report.summary).toContain(label + " mismatch");
      expect(report.summary).not.toContain("other.test");
    }
    expect(f.requests).toHaveLength(0);
  });

  it.each([{ deploymentId: id(2) }, { origin: "https://other.test" }, { target: { ...target, workerAppName: "unrelated" } },
    { protectedReleaseProfile: null }, { writeIntentProtocolVersion: 1 }, { phase: "MUTATING" }, { rollbackRecorded: false },
    { expiresAt: "2100-01-01T00:00:00Z" }, { expiresAt: "bad" }, { leaseId: "private" }, { fence: 39 },
    { originatingLease: null }, { release: { target: { kind: "ROLLBACK" } } }, { status: "RECOVERED_COMPATIBLE", phase: null }])(
    "rejects ambiguous or mismatched lease %j before contacting the apps", async change => {
      const f = fixture();
      Object.assign(f.status, change);
      expect((await f.run()).ok).toBe(false);
      expect(f.requests).toHaveLength(1);
      expect(f.azure.readApp).not.toHaveBeenCalled();
    });

  it("discards all results if the fence changes during the inspection", async () => {
    const f = fixture();
    f.azure.readRevisionState.mockImplementationOnce(async () => { f.status.fence++; return { kind: "READY" }; });
    const report = await f.run();
    expect(report.ok).toBe(false);
    expect(report.summary).not.toContain(digest("web"));
  });

  it.each([
    f => { f.receipt.receipt.workspaceId = id(6); },
    f => { f.receipt.receipt.workerGitSha = "b".repeat(40); },
    f => { f.receipt.accepted = false; },
    f => { f.health.release.runtime.gitSha = "b".repeat(40); },
    f => { f.health.schema = "unknown"; },
    f => { f.azure.readApp.mockResolvedValueOnce({ ...f.app("web"), revisionSuffix: "other" }); },
    f => { f.azure.readRevisionState.mockResolvedValueOnce({ kind: "PROVISIONING" }); },
    f => { f.azure.registryDigest.mockResolvedValueOnce(digest("worker")); },
    f => { f.azure.readApp.mockRejectedValueOnce(new Error("private-token")); },
  ])("never accepts partial, stale or inconsistent evidence #%#", async change => {
    const f = fixture();
    f.status.recovery.code = "private\n::warning::redacted";
    change(f);
    const report = await f.run();
    expect(report.ok).toBe(false);
    expect(report.summary).not.toMatch(/private-token|private-revision|warning|123e4567/);
    expect(report.summary).toContain(digest("worker"));
  });

  it("isolates inspection from release, recovery, package writes and untrusted inputs", () => {
    const workflow = parse(readFileSync(".github/workflows/inspect-selfserve-recovery.yml", "utf8"));
    expect(workflow.on).toEqual({ workflow_dispatch: null });
    expect(workflow.permissions).toEqual({ contents: "read", "id-token": "write" });
    expect(workflow.concurrency.group).toBe("inspect-selfserve-recovery");
    expect(Object.keys(workflow.jobs)).toEqual(["inspect"]);
    const job = workflow.jobs.inspect;
    expect(job.environment).toBe("managed-azure-release-production");
    expect(job.if).toContain("github.ref == 'refs/heads/main'");
    expect(job.if).toContain("github.ref_protected");
    expect(job.if).toContain("github.actor == 'puncar-dev'");
    expect(job.steps.filter(s => s.run).map(s => s.run)).toEqual(["node scripts/release/inspect-selfserve-recovery.mjs"]);
    expect(JSON.stringify(job).match(/secrets\.\w+/g)).toEqual(["secrets.CONTROL_PLANE_AGENT_API_KEY"]);
  });
});
