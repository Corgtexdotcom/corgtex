import { guidedTransaction } from "./guided-release.mjs";
import * as adoption from "./managed-azure-selfserve-baseline.mjs";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  ManagedAzureContainerAppError,
  assertManagedAzureTemplateDelta,
  buildManagedAzureReleaseTemplate,
  canonicalizeManagedAzureContainerAppState,
  createManagedAzureContainerAppTransport,
  managedAzureRevisionSuffix,
  managedAzureTemplateDigest,
} from "./managed-azure-container-app-transport.mjs";
import { runtimeDependencies, managedAzureFailureDetail, managedAzureCliResultAccepted, managedAzureHealthReady, runManagedAzureReleaseTransaction, writeManagedAzureCliResult } from "./managed-azure-release-transaction.mjs";

import { SELFSERVE_RELEASE_HOST_ID, SELFSERVE_RELEASE_ORIGIN, SELFSERVE_RELEASE_PROFILE } from "./managed-azure-selfserve-profile.mjs";

const deploymentId = "123e4567-e89b-42d3-a456-426614174001";
const inventoryRef = "123e4567-e89b-42d3-a456-426614174002";
const leaseId = "123e4567-e89b-42d3-a456-426614174003";
const baseSha = "a".repeat(40); const nextSha = "b".repeat(40);
const recoverySha = "c".repeat(40);
const inventoryBytesBase64 = "e30=";
const inventorySha256 = createHash("sha256").update(Buffer.from(inventoryBytesBase64, "base64")).digest("hex");
const input = Object.freeze({ inventoryRef, inventorySha256, deploymentId, workloadClass: "ACTIVE_CLIENT_PRIMARY", releaseSha: nextSha, releaseVersion: "release-2", reason: "Approved exact target release.", execute: false, acrName: "acr12", acrResourceGroup: "rg-acr" });
const target = Object.freeze({ subscriptionId: "123e4567-e89b-42d3-a456-426614174000", resourceGroup: "rg.Safe_1", acrName: "acr12", acrServer: "acr12.azurecr.io", webAppName: "web-app", workerAppName: `w${"o".repeat(31)}` });
const digests = { web: `sha256:${"1".repeat(64)}`, worker: `sha256:${"2".repeat(64)}`, nextWeb: `sha256:${"3".repeat(64)}`, nextWorker: `sha256:${"4".repeat(64)}` };
const transportBaseRelease = Object.freeze({ gitSha: baseSha, imageTag: `sha-${baseSha}`, version: "release-1" });
const transportNextRelease = Object.freeze({ gitSha: nextSha, imageTag: `sha-${nextSha}`, version: "release-2" });

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}

function preflightDigest(preflight) {
  return `sha256:${createHash("sha256").update(canonicalJson(preflight)).digest("hex")}`;
}

function template(role, releaseSha, version, imageDigest, suffix) {
  return {
    revisionSuffix: suffix,
    containers: [{
      name: role,
      image: `${target.acrServer}/corgtex/${role}@${imageDigest}`,
      env: [
        { name: "CORGTEX_STARTUP_MODE", value: role === "web" ? "web" : "worker" },
        { name: "PRIVATE_CONFIG", secretRef: "private-config" },
        { name: "CORGTEX_RELEASE_GIT_SHA", value: releaseSha },
        { name: "CORGTEX_RELEASE_IMAGE_TAG", value: `sha-${releaseSha}` },
        { name: "CORGTEX_RELEASE_VERSION", value: version },
      ],
      resources: { cpu: 1, memory: "2Gi" },
    }],
    scale: { minReplicas: 1, maxReplicas: 2 },
  };
}

function state(role, kind, expectedTemplate = null) {
  const baseDigest = role === "web" ? digests.web : digests.worker;
  const nextDigest = role === "web" ? digests.nextWeb : digests.nextWorker;
  const selected = expectedTemplate ?? (kind === "BASELINE"
    ? template(role, baseSha, "release-1", baseDigest, `base-${role}`)
    : template(role, nextSha, "release-2", nextDigest, `next-${role}`));
  const appName = role === "web" ? target.webAppName : target.workerAppName;
  return {
    appName,
    location: "West US",
    role,
    revisionName: `${appName}--${selected.revisionSuffix}`,
    revisionSuffix: selected.revisionSuffix,
    containerName: role,
    image: selected.containers[0].image,
    imageDigest: selected.containers[0].image.split("@")[1],
    template: selected,
    templateDigest: managedAzureTemplateDigest(selected),
  };
}

function rawApp(role = "web", release = transportBaseRelease, digest = digests.web, suffix = "base") {
  const appName = role === "web" ? target.webAppName : target.workerAppName;
  return {
    id: `/subscriptions/private/resourceGroups/${target.resourceGroup}/providers/Microsoft.App/containerApps/${appName}`,
    location: "West US",
    properties: {
      provisioningState: "Succeeded",
      runningStatus: "Running",
      latestRevisionName: `${appName}--${suffix}`,
      latestReadyRevisionName: `${appName}--${suffix}`,
      configuration: { activeRevisionsMode: "Single", ingress: { external: false } },
      template: {
        revisionSuffix: suffix,
        terminationGracePeriodSeconds: 45,
        containers: [{
          name: role,
          image: `${target.acrServer}/corgtex/${role}@${digest}`,
          command: ["node"],
          args: [role === "web" ? "server.js" : "worker.js"],
          env: [
        { name: "CORGTEX_STARTUP_MODE", value: role === "web" ? "web" : "worker" },
            { name: "DATABASE_URL", secretRef: "database-url" },
            { name: "CORGTEX_RELEASE_GIT_SHA", value: release.gitSha },
            { name: "CORGTEX_RELEASE_IMAGE_TAG", value: release.imageTag },
            { name: "CORGTEX_RELEASE_VERSION", value: release.version },
          ],
          resources: { cpu: 1, memory: "2Gi" },
          probes: [{ type: "Liveness", httpGet: { path: "/api/health", port: 3000 } }],
        }],
        scale: { minReplicas: 1, maxReplicas: 3, rules: [] },
        volumes: [{ name: "tmp", storageType: "EmptyDir" }],
      },
    },
  };
}

function transportResponse(status, body, headers = {}) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function dependencies(options = {}) {
  const deploymentId = options.selfserve ? SELFSERVE_RELEASE_HOST_ID : "123e4567-e89b-42d3-a456-426614174001";
  const events = [];
  const current = { web: "BASELINE", worker: "BASELINE" };
  const currentTemplates = { web: null, worker: null };
  let patchCount = 0;
  const intents = new Map();
  const pendingRoles = new Set();
  const releaseKind = (sha) => sha === baseSha ? "BASELINE" : sha === recoverySha ? "RECOVERY" : "FORWARD";
  const hosted = !options.selfserve && options.hosted !== false;
  const targetDigest = "7".repeat(64);
  const deployment = { deploymentId, deploymentKind: hosted ? "HOSTED_DEDICATED" : "REMOTE_MANAGED", cloudProvider: "AZURE", environment: "production", deploymentStatus: "ACTIVE", provisioningStatus: "active", releaseEligible: true, provider: "azure", group: hosted ? "hosted-dedicated" : "managed-customers", workload: hosted ? "hosted-dedicated" : "managed-customers", workloadClass: "ACTIVE_CLIENT_PRIMARY" };
  const preflight = { ...(Object.hasOwn(options, "protocolVersion") && options.protocolVersion === undefined ? {} : { writeIntentProtocolVersion: options.protocolVersion ?? 3 }), deploymentId, deployment, authorityDigest: "e".repeat(64), origin: options.selfserve ? SELFSERVE_RELEASE_ORIGIN : "https://customer.example", ...(options.selfserve && !options.oldServer ? { protectedReleaseProfile: SELFSERVE_RELEASE_PROFILE, targetDigest } : {}), release: { baselineImageTag: `sha-${baseSha}`, baselineVersion: "release-1" }, target };
  const modes = { web: "Single", worker: "Single" };
  const inactive = new Set();
  const deps = {
    readExclusiveState: vi.fn(async ({ role }) => {
      const selected = state(role, current[role], currentTemplates[role]).revisionName;
      return { mode: modes[role], configurationDigest: `sha256:${"f".repeat(64)}`, provisioningState: "Succeeded",
        latestRevisionName: selected, latestReadyRevisionName: selected,
        revisions: [{ revisionName: selected, active: !inactive.has(selected), replicaCount: inactive.has(selected) ? 0 : 1 }] };
    }),
    setRevisionMode: vi.fn(async ({ role, mode }) => { events.push(`mode:${role}:${mode}`); modes[role] = mode; }),
    owner: "github:42:1",
    intentClock: () => 0,
    intentSleep: async () => {},
    templateDigest: managedAzureTemplateDigest,
    loadInventory: vi.fn(async (request) => { if (request.workloadClass === "ACTIVE_CLIENT_CANARY") Object.assign(deployment, { workloadClass: request.workloadClass, deploymentKind: "HOSTED_DEDICATED", group: "hosted-dedicated", workload: "active-client-canary", releaseEligible: false }); return ({ inventoryRef, sha256: input.inventorySha256, bytesBase64: inventoryBytesBase64, evaluation: {
      workloadClass: request.workloadClass,
      canonicalDigest: `sha256:${"d".repeat(64)}`,
      preflightDigest: options.inventoryPreflightDigest ?? preflightDigest(preflight),
    } }); }),
    targetConfig: vi.fn(async () => ({ status: "RECONCILIATION_READY", effects: 0, targetDigest: options.targetDigest ?? targetDigest, target: { ...target, acrResourceGroup: input.acrResourceGroup, activationPolicy: options.activationPolicy ?? "STANDARD",
      releaseApproval: options.releaseApproval ?? { gitSha: nextSha, schemaApprovalDigest: "8".repeat(64) },
      recovery: { gitSha: recoverySha, releaseVersion: "recovery-1", schemaCompatibilityApprovalDigest: "9".repeat(64) } } })),
    drainBaseline: vi.fn(async () => options.drain ?? { terminal: true, succeeded: true }),
    setRevisionActive: vi.fn(async ({ revisionName, active }) => {
      if (options.drain && !active) return options.drain;
      if (active) inactive.delete(revisionName); else inactive.add(revisionName);
      return { terminal: true, succeeded: true, replicaCount: active ? 1 : 0 };
    }),
    lease: vi.fn(async (operation, args) => {
      events.push(`lease:${operation}`);
      if (operation === "preflight") return preflight;
      if (operation === "acquire") return { deploymentId, leaseId, capability: "private-capability", fence: 7 };
      if (operation === "get_target") return { deploymentId, deployment: options.leasedDeployment ?? deployment, authorityDigest: options.leasedAuthorityDigest ?? "e".repeat(64), targetDigest: options.leasedTargetDigest ?? targetDigest, target: options.leasedTarget ?? target, release: { baselineImageTag: `sha-${baseSha}` } };
      if (operation === "record_recovery_intent") {
        const prior = intents.get(args.intent.role);
        if (prior && canonicalJson(prior) !== canonicalJson(args.intent)) throw new Error("intent conflict");
        intents.set(args.intent.role, structuredClone(args.intent));
        if (options.lostIntentReceipt) throw new Error("lost receipt");
        return { deploymentId, leaseId, fence: 7, phase: "RECOVERY_REQUIRED", created: !prior, intent: args.intent };
      }
      if (operation === "finalize_compatible_recovery") return { status: "RECOVERED_COMPATIBLE", fence: 7 };
      if (operation === "finalize_rollback") return { status: "ROLLED_BACK", fence: 7 };
      return { deploymentId, operation, args };
    }),
    resolveRelease: vi.fn(async ({ gitSha }) => ({ roles: {
      web: { role: "web", digest: gitSha === nextSha ? digests.nextWeb : digests.web, image: `${target.acrServer}/corgtex/web@${gitSha === nextSha ? digests.nextWeb : digests.web}`, destinationState: options.webDestination ?? "MATCH" },
      worker: { role: "worker", digest: gitSha === nextSha ? digests.nextWorker : digests.worker, image: `${target.acrServer}/corgtex/worker@${gitSha === nextSha ? digests.nextWorker : digests.worker}`, destinationState: options.workerDestination ?? "MATCH" },
    } })),
    importRole: vi.fn(async (role) => { events.push(`import:${role.role}`); return options.importResult ?? { terminal: true, succeeded: true, ambiguous: false, code: "IMPORT_VERIFIED" }; }),
    verifyImport: vi.fn(async (role) => {
      events.push(`verifyImport:${role.role}`);
      return options.verifyImportResult ?? { terminal: true, succeeded: true, ambiguous: false, code: "IMPORT_VERIFIED" };
    }),
    readApp: vi.fn(async ({ role, release }) => {
      events.push(`read:${role}:${release.imageTag === `sha-${baseSha}` ? "base" : "next"}`);
      if (current[role] === "UNKNOWN") throw new Error("private-provider-state");
      const wanted = releaseKind(release.gitSha);
      if (current[role] !== wanted) throw new Error("state-mismatch");
      return state(role, wanted, currentTemplates[role]);
    }),
    patchTemplate: vi.fn(async ({ role, template: candidate }) => {
      patchCount += 1;
      const releaseEntry = candidate.containers[0].env.find((entry) => entry.name === "CORGTEX_RELEASE_GIT_SHA");
      const phase = releaseEntry.value === nextSha ? "forward" : "rollback";
      events.push(`patch:${role}:${phase}`);
      const configured = options.patchResults?.[patchCount - 1];
      if (configured) {
        if (configured.state) current[role] = configured.state;
        if (configured.materializes) currentTemplates[role] = candidate;
        if (!configured.result.terminal && !configured.materializes) pendingRoles.add(role);
        return configured.result;
      }
      current[role] = releaseKind(releaseEntry.value);
      currentTemplates[role] = candidate;
      return { terminal: true, succeeded: true, code: "AZURE_PATCH_SUCCEEDED" };
    }),
    readRevisionState: vi.fn(async ({ role, revisionName, expectedTemplate }) => {
      if (options.rollbackReadbackFails) throw new ManagedAzureContainerAppError("AZURE_READ_FAILED");
      const actual = currentTemplates[role];
      if (!actual || revisionName !== `${role === "web" ? target.webAppName : target.workerAppName}--${actual.revisionSuffix}`) return { kind: "ABSENT" };
      if (managedAzureTemplateDigest(actual) !== managedAzureTemplateDigest(expectedTemplate)) return { kind: "UNKNOWN" };
      return { kind: "READY" };
    }),
    waitForState: vi.fn(async ({ role, release, expectedTemplate }) => {
      events.push(`wait:${role}:${release.imageTag === `sha-${baseSha}` ? "base" : "next"}`);
      if (pendingRoles.has(role)) throw new Error("readback timeout");
      if (options.rollbackReadbackFails && release.imageTag === `sha-${baseSha}`) throw new Error("rollback readback failed");
      current[role] = releaseKind(release.gitSha);
      currentTemplates[role] = expectedTemplate;
      return state(role, current[role], expectedTemplate);
    }),
    healthProbe: vi.fn(async () => options.health ?? { ok: true }),
    authPreflight: vi.fn(async () => options.authPreflight ?? { ok: true }),
    acceptanceProbe: vi.fn(async ({ operationId, release }) => options.acceptance ?? { accepted: true, webGitSha: release.gitSha, receipt: { workerGitSha: release.gitSha, operationId } }),
    observeNewRelease: vi.fn(async () => options.observation ?? { verified: true }),
  };
  return { deps, events, current };
}

describe("managed Azure single-target transaction", () => {
  it("refuses either overlength recovery name on an older server before reservation or drain", async () => {
    const { deps } = dependencies({ protocolVersion: 2 });
    await expect(runManagedAzureReleaseTransaction({ ...input, execute: true }, deps)).rejects.toThrow("RECOVERY_INTENT_PROTOCOL_UNAVAILABLE");
    expect(deps.lease).not.toHaveBeenCalledWith("acquire", expect.anything());
    expect(deps.setRevisionMode).not.toHaveBeenCalled();
    expect(deps.setRevisionActive).not.toHaveBeenCalled();
    expect(deps.patchTemplate).not.toHaveBeenCalled();
  });
  it("rejects the old REMOTE server even when its generic write-intent protocol is current", async () => {
    const { deps } = dependencies({ selfserve: true, oldServer: true, activationPolicy: "EXCLUSIVE" });
    await expect(runManagedAzureReleaseTransaction({ ...input, deploymentId: SELFSERVE_RELEASE_HOST_ID, execute: true }, deps))
      .rejects.toMatchObject({ code: "SELFSERVE_PROTECTED_RELEASE_PROTOCOL_REQUIRED" });
    expect(deps.lease.mock.calls.map(([operation]) => operation)).toEqual(["preflight"]);
    expect(deps.patchTemplate).not.toHaveBeenCalled();
    expect(deps.resolveRelease).not.toHaveBeenCalled();
  });

  it("protects configured REMOTE selfserve with persisted ownership and both drained roles before migration", async () => {
    const { deps, events } = dependencies({ selfserve: true, activationPolicy: "EXCLUSIVE" });
    const deactivate = deps.setRevisionActive.getMockImplementation();
    deps.setRevisionActive.mockImplementation(async (request) => { events.push(`active:${request.role}:${request.active}`); return deactivate(request); });
    const result = await runManagedAzureReleaseTransaction({ ...input, deploymentId: SELFSERVE_RELEASE_HOST_ID, execute: true }, deps);
    expect(result.status).toBe("SUCCEEDED");
    expect(events.indexOf("lease:record_rollback")).toBeLessThan(events.indexOf("mode:web:Multiple"));
    expect(events.indexOf("mode:worker:Multiple")).toBeLessThan(events.indexOf("active:worker:false"));
    expect(events.indexOf("active:worker:false")).toBeLessThan(events.indexOf("active:web:false"));
    expect(events.indexOf("active:web:false")).toBeLessThan(events.indexOf("patch:web:forward"));
    expect(events.indexOf("patch:worker:forward")).toBeLessThan(events.indexOf("mode:web:Single"));
    expect(deps.lease.mock.calls.find(([op]) => op === "record_rollback")[1].rollback.schemaVersion).toBe(3);
    expect(deps.lease).toHaveBeenCalledWith("acquire", expect.objectContaining({ expectedTargetDigest: "7".repeat(64) }));
    expect(deps.authPreflight).toHaveBeenCalled();
    expect(deps.acceptanceProbe).toHaveBeenCalled();
  });

  it.each(["success", "recovery", "reactivation-denied"])("retains the tagged original and writes digest-only revisions (%s)", async (scenario) => {
    const { deps } = dependencies({ selfserve: true, activationPolicy: "EXCLUSIVE", ...(scenario === "recovery"
      ? { patchResults: [null, { state: "BASELINE", result: { terminal: true, succeeded: false, code: "AZURE_PATCH_REJECTED" } }] } : {}) });
    const pins = {};
    for (const role of ["web", "worker"]) {
      const base = state(role, "BASELINE");
      base.template.containers[0].image = base.image.replace("@" + base.imageDigest, ":sha-" + baseSha);
      base.templateDigest = managedAzureTemplateDigest(base.template);
      pins[role] = base;
    }
    const spy = vi.spyOn(adoption, "selfserveBaselineBinding").mockImplementation((_s, _r, _p, role, previous) =>
      !previous || (previous.templateDigest === pins[role].templateDigest && previous.image === pins[role].image) ? pins[role] : undefined);
    const read = deps.readApp.getMockImplementation();
    deps.readApp.mockImplementation(async (request) => {
      const current = await read(request);
      if (request.release.gitSha !== baseSha) { expect(request.originalBaseline).toBeUndefined(); return current; }
      expect(request.originalBaseline).toBe(pins[request.role]);
      return structuredClone(pins[request.role]);
    });
    if (scenario === "reactivation-denied") {
      deps.setRevisionMode.mockRejectedValueOnce(new Error("partial mode change"));
      deps.readAppTemplate = vi.fn(async () => { throw new Error("historical tag no longer locked"); });
    }
    try {
      const request = { ...input, deploymentId: SELFSERVE_RELEASE_HOST_ID };
      expect(await runManagedAzureReleaseTransaction(request, deps)).toMatchObject({ status: "DRY_RUN_READY", effects: 0 });
      expect(deps.patchTemplate).not.toHaveBeenCalled();
      const actual = await runManagedAzureReleaseTransaction({ ...request, execute: true }, deps);
      expect(actual.status).toBe({ success: "SUCCEEDED", recovery: "RECOVERED_COMPATIBLE", "reactivation-denied": "RECOVERY_REQUIRED" }[scenario]);
      if (scenario === "reactivation-denied") {
        expect(actual.code).toBe("BASELINE_REACTIVATION_AMBIGUOUS");
        expect(deps.setRevisionActive).not.toHaveBeenCalled(); expect(deps.patchTemplate).not.toHaveBeenCalled();
      }
      const { rollback } = deps.lease.mock.calls.find(([op]) => op === "record_rollback")[1];
      for (const role of ["web", "worker"]) {
        expect(rollback.previous[role]).toMatchObject({ image: pins[role].image, readyRevision: pins[role].revisionName, templateDigest: pins[role].templateDigest });
      }
      expect(deps.patchTemplate.mock.calls.every(([r]) => r.template.containers[0].image.includes("@sha256:"))).toBe(true);
    } finally { spy.mockRestore(); }
  });

  it("fences migration191 importer index replacement before migrate-and-web activation", async () => {
    const migration = readFileSync(new URL("../../prisma/migrations/20261014070000_transcript_source_native_authority/migration.sql", import.meta.url), "utf8");
    expect(migration).toContain('DROP INDEX "MeetingTranscriptSourceRecord_workspaceId_provider_external_key"');
    expect(migration).toContain('CREATE UNIQUE INDEX "MeetingTranscriptSourceRecord_published_content_key"');
    const { deps, events } = dependencies({ selfserve: true, activationPolicy: "EXCLUSIVE" });
    const inspect = deps.readExclusiveState.getMockImplementation();
    const patch = deps.patchTemplate.getMockImplementation();
    let migrationStartupObserved = false;
    deps.patchTemplate.mockImplementation(async request => {
      if (request.role === "web") {
        expect(request.template.containers[0].env).toContainEqual({ name: "CORGTEX_STARTUP_MODE", value: "migrate-and-web" });
        for (const role of ["web", "worker"]) {
          const inventory = await inspect({ role });
          expect(inventory.mode).toBe("Multiple");
          expect(inventory.revisions.every(revision => !revision.active && revision.replicaCount === 0)).toBe(true);
        }
        migrationStartupObserved = true;
      }
      return patch(request);
    });
    const result = await runManagedAzureReleaseTransaction({ ...input, deploymentId: SELFSERVE_RELEASE_HOST_ID, execute: true }, deps);
    expect(result.status).toBe("SUCCEEDED");
    expect(migrationStartupObserved).toBe(true);
    expect(events.indexOf("lease:record_rollback")).toBeLessThan(events.indexOf("patch:web:forward"));
    expect(deps.lease.mock.calls.find(([op]) => op === "record_rollback")[1].rollback.schemaVersion).toBe(3);
  });

  it.each(["unknown", "pending"])("blocks migration191 promotion when importer revision inventory is %s", async scenario => {
    const { deps } = dependencies({ selfserve: true, activationPolicy: "EXCLUSIVE" });
    const inspect = deps.readExclusiveState.getMockImplementation();
    deps.readExclusiveState.mockImplementation(async request => {
      const inventory = await inspect(request);
      if (request.role !== "worker") return inventory;
      return scenario === "unknown"
        ? { ...inventory, revisions: [...inventory.revisions, { revisionName: "unowned-importer", active: true, replicaCount: 1 }] }
        : { ...inventory, latestReadyRevisionName: "pending-importer" };
    });
    await expect(runManagedAzureReleaseTransaction({ ...input, deploymentId: SELFSERVE_RELEASE_HOST_ID, execute: true }, deps))
      .rejects.toMatchObject({ code: "AZURE_EXCLUSIVE_BASELINE_NOT_QUIESCENT" });
    expect(deps.patchTemplate).not.toHaveBeenCalled();
    expect(deps.setRevisionActive).not.toHaveBeenCalled();
    expect(deps.setRevisionMode).not.toHaveBeenCalled();
  });

  it.each([{ activationPolicy: "STANDARD" }, { activationPolicy: "EXCLUSIVE", targetDigest: "8".repeat(64) }])("rejects selfserve policy or configuration drift before provider effects: %j", async (options) => {
    const { deps } = dependencies({ selfserve: true, ...options });
    await expect(runManagedAzureReleaseTransaction({ ...input, deploymentId: SELFSERVE_RELEASE_HOST_ID, execute: true }, deps))
      .rejects.toMatchObject({ code: "SELFSERVE_PROTECTED_RELEASE_PROTOCOL_REQUIRED" });
    expect(deps.resolveRelease).not.toHaveBeenCalled();
    expect(deps.patchTemplate).not.toHaveBeenCalled();
  });

  it("retains a structured failure when compensation observation throws, without disclosing its message", async () => {
    const { deps } = dependencies();
    deps.acceptanceProbe.mockResolvedValueOnce({ accepted: false }).mockImplementation(async ({ operationId, release }) => ({
      accepted: true, webGitSha: release.gitSha, receipt: { workerGitSha: release.gitSha, operationId } }));
    deps.observeNewRelease.mockRejectedValue(new TypeError("Bearer private-secret database URL"));
    const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
    expect(result).toMatchObject({ status: "RECOVERY_REQUIRED", code: "TRANSACTION_AMBIGUOUS",
      originatingPhase: "DIAGNOSTIC", originatingCode: "AUTHENTICATED_RELEASE_DIAGNOSTIC_FAILED", failureClass: "TYPE_ERROR" });
    expect(JSON.stringify(result)).not.toContain("private-secret");
    expect(deps.lease).not.toHaveBeenCalledWith("finalize_compatible_recovery", expect.anything());
    expect(managedAzureFailureDetail(Object.assign(new Error("secret"), { code: "ATTACKER_CONTROLLED" }))).toEqual({ failureClass: "UNCLASSIFIED" });
  });

  it("stops against an older control plane before acquisition or provider effects", async () => {
    const { deps } = dependencies({ protocolVersion: undefined });
    await expect(runManagedAzureReleaseTransaction({ ...input, execute: true }, deps))
      .rejects.toMatchObject({ code: "RECOVERY_INTENT_PROTOCOL_UNAVAILABLE" });
    expect(deps.lease.mock.calls.map(([operation]) => operation)).toEqual(["preflight"]);
    expect(deps.resolveRelease).not.toHaveBeenCalled();
    expect(deps.readApp).not.toHaveBeenCalled();
    expect(deps.patchTemplate).not.toHaveBeenCalled();
  });

  it("verifies an accepted pending forward write through its known app without replay", async () => {
    const { deps } = dependencies({ patchResults: [{ state: "FORWARD", materializes: true,
      result: { terminal: false, succeeded: false, code: "AZURE_OPERATION_LOCATION_INVALID", providerStatus: 202 } }] });
    const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
    expect(result.status).toBe("SUCCEEDED");
    expect(deps.patchTemplate.mock.calls.map(([request]) => request.role)).toEqual(["web", "worker"]);
    expect(deps.waitForState).toHaveBeenCalledWith(expect.objectContaining({ role: "web", release: transportNextRelease }));
  });

  it("does not issue a recovery PATCH when recording its intent has an uncertain acknowledgement", async () => {
    const { deps, events } = dependencies({ lostIntentReceipt: true,
      patchResults: [null, { state: "BASELINE", result: { terminal: true, succeeded: false, code: "AZURE_PATCH_REJECTED" } }] });
    const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
    expect(result).toMatchObject({ status: "RECOVERY_REQUIRED", code: "RECOVERY_INTENT_RECORDING_UNCERTAIN" });
    expect(events.filter((event) => event.startsWith("patch:"))).toEqual(["patch:web:forward", "patch:worker:forward"]);
    expect(deps.lease).toHaveBeenCalledWith("record_recovery_intent", expect.objectContaining({ intent: expect.objectContaining({ role: "web" }) }));
    expect(deps.lease).not.toHaveBeenCalledWith("finalize_compatible_recovery", expect.anything());
  });

  it("rejects a seeding web startup mode before EXCLUSIVE drain or any app PATCH", async () => {
    const { deps } = dependencies({ activationPolicy: "EXCLUSIVE" });
    const read = deps.readApp.getMockImplementation();
    deps.readApp.mockImplementation(async (input) => {
      const value = structuredClone(await read(input));
      if (input.role === "web") value.template.containers[0].env.find((entry) => entry.name === "CORGTEX_STARTUP_MODE").value = "migrate-and-seed";
      value.templateDigest = managedAzureTemplateDigest(value.template);
      return value;
    });
    await expect(runManagedAzureReleaseTransaction({ ...input, execute: true }, deps)).rejects.toMatchObject({ code: "AZURE_STARTUP_MODE_INVALID" });
    expect(deps.lease).toHaveBeenCalledWith("abort", expect.anything());
    expect(deps.drainBaseline).not.toHaveBeenCalled();
    expect(deps.patchTemplate).not.toHaveBeenCalled();
    expect(deps.lease).not.toHaveBeenCalledWith("begin", expect.anything());
  });
  it("keeps dry-run read-only while proving inventory, target, images, and both baselines", async () => {
    const { deps, events } = dependencies({ hosted: false, webDestination: "ABSENT" });
    const result = await runManagedAzureReleaseTransaction(input, deps);
    expect(result).toMatchObject({ status: "DRY_RUN_READY", deploymentId, workloadClass: "ACTIVE_CLIENT_PRIMARY", executionAllowed: true, effects: 0, importsRequired: ["web"] });
    expect(result).not.toHaveProperty("schemaApprovalDigest"); expect(result).not.toHaveProperty("recoveryImportsRequired");
    expect(events.filter((event) => event.startsWith("lease:"))).toEqual(["lease:preflight"]);
    expect(deps.importRole).not.toHaveBeenCalled(); expect(deps.patchTemplate).not.toHaveBeenCalled();
    expect(deps.healthProbe).toHaveBeenCalledTimes(1);
    expect(deps.targetConfig).not.toHaveBeenCalled(); expect(deps.authPreflight).not.toHaveBeenCalled();
    expect(deps.resolveRelease).toHaveBeenCalledWith({ deploymentId, target: { ...target, acrResourceGroup: input.acrResourceGroup }, gitSha: input.releaseSha, workloadClass: "ACTIVE_CLIENT_PRIMARY", deployment: expect.objectContaining({ deploymentKind: "REMOTE_MANAGED" }) });
    expect(deps.readApp).toHaveBeenCalledWith(expect.objectContaining({ target }));
    expect(JSON.stringify(result)).not.toContain("private-capability"); expect(JSON.stringify(result)).not.toContain(target.resourceGroup);
  });
  it("rejects canary execution before lease acquisition, imports, or Azure reads", async () => {
    const { deps } = dependencies({ webDestination: "ABSENT", workerDestination: "ABSENT" });
    await expect(runManagedAzureReleaseTransaction({ ...input, workloadClass: "ACTIVE_CLIENT_CANARY", execute: true }, deps))
      .rejects.toMatchObject({ code: "MANAGED_RELEASE_EXECUTION_NOT_ALLOWED" });
    expect(deps.loadInventory).not.toHaveBeenCalled();
    expect(deps.lease).not.toHaveBeenCalled();
    expect(deps.resolveRelease).not.toHaveBeenCalled();
    expect(deps.readApp).not.toHaveBeenCalled();
    expect(deps.importRole).not.toHaveBeenCalled();
    expect(deps.patchTemplate).not.toHaveBeenCalled();
  });

  it("keeps canary dry-run read-only and reports execution disabled", async () => {
    const { deps, events } = dependencies({ webDestination: "ABSENT" });
    const result = await runManagedAzureReleaseTransaction({ ...input, workloadClass: "ACTIVE_CLIENT_CANARY" }, deps);
    expect(result).toMatchObject({ status: "DRY_RUN_READY", deploymentId, workloadClass: "ACTIVE_CLIENT_CANARY", executionAllowed: false, effects: 0 });
    expect(events.filter((event) => event.startsWith("lease:"))).toEqual(["lease:preflight"]);
    expect(deps.importRole).not.toHaveBeenCalled();
    expect(deps.patchTemplate).not.toHaveBeenCalled();
    expect(deps.targetConfig).not.toHaveBeenCalled();
    expect(deps.authPreflight).not.toHaveBeenCalled();
  });

  it("keeps remote-managed execution on the historical V1 health-gated path", async () => {
    const { deps } = dependencies({ hosted: false });
    const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
    expect(result).toMatchObject({ status: "SUCCEEDED", phase: "COMPLETE" });
    expect(result).not.toHaveProperty("schemaApprovalDigest");
    const rollback = deps.lease.mock.calls.find(([operation]) => operation === "record_rollback")[1].rollback;
    expect(rollback).toMatchObject({ schemaVersion: 1, incoming: { webDigest: digests.nextWeb, workerDigest: digests.nextWorker } });
    expect(rollback).not.toHaveProperty("compatibleRecovery");
    expect(deps.targetConfig).not.toHaveBeenCalled(); expect(deps.authPreflight).not.toHaveBeenCalled();
    expect(deps.acceptanceProbe).not.toHaveBeenCalled(); expect(deps.observeNewRelease).not.toHaveBeenCalled();
  });

  it("rejects inventories frozen against a different preflight projection", async () => {
    const { deps } = dependencies({ inventoryPreflightDigest: `sha256:${"9".repeat(64)}` });
    await expect(runManagedAzureReleaseTransaction(input, deps)).rejects.toMatchObject({ code: "MANAGED_RELEASE_TARGET_INVALID" });
    expect(deps.lease).toHaveBeenCalledWith("preflight", expect.objectContaining({ deploymentId, acrName: input.acrName, acrServer: target.acrServer }));
    expect(deps.resolveRelease).not.toHaveBeenCalled();
    expect(deps.readApp).not.toHaveBeenCalled();
  });

  it("requires the protected target to approve the exact candidate and schema matrix", async () => {
    for (const releaseApproval of [
      { gitSha: baseSha, schemaApprovalDigest: "8".repeat(64) },
      { gitSha: nextSha, schemaApprovalDigest: "invalid" },
    ]) {
      const { deps } = dependencies({ releaseApproval });
      await expect(runManagedAzureReleaseTransaction(input, deps)).rejects.toMatchObject({ code: "MANAGED_RELEASE_SCHEMA_APPROVAL_REQUIRED" });
      expect(deps.readApp).not.toHaveBeenCalled();
      expect(deps.importRole).not.toHaveBeenCalled();
    }
  });

  it("imports before mutation, updates web then worker, proves readback, and finalizes success", async () => {
    const { deps, events } = dependencies({ webDestination: "ABSENT", workerDestination: "ABSENT" });
    const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
    expect(result).toMatchObject({ status: "SUCCEEDED", phase: "COMPLETE" });
    expect(events.indexOf("lease:acquire")).toBeLessThan(events.indexOf("import:web"));
    expect(events.indexOf("import:worker")).toBeLessThan(events.indexOf("lease:begin"));
    expect(events.indexOf("patch:web:forward")).toBeLessThan(events.indexOf("patch:worker:forward"));
    expect(events.filter((event) => event === "lease:heartbeat")).toHaveLength(18);
    expect(events.at(-1)).toBe("lease:finalize_success");
    const recorded = deps.lease.mock.calls.find(([operation]) => operation === "record_rollback")[1].rollback;
    expect(recorded.previous.web).toMatchObject({ image: `${target.acrServer}/corgtex/web@${digests.web}`, templateDigest: expect.stringMatching(/^sha256:/) });
    expect(JSON.stringify(recorded)).not.toContain("private-capability");
  });

  it("records ownership and enters Multiple before draining or starting migrations", async () => {
    const { deps, events } = dependencies({ activationPolicy: "EXCLUSIVE" });
    const deactivate = deps.setRevisionActive.getMockImplementation();
    deps.setRevisionActive.mockImplementation(async (request) => { events.push(`active:${request.role}:${request.active}`); return deactivate(request); });
    const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
    expect(result.status).toBe("SUCCEEDED");
    expect(events.indexOf("lease:record_rollback")).toBeLessThan(events.indexOf("mode:web:Multiple"));
    expect(events.indexOf("mode:worker:Multiple")).toBeLessThan(events.indexOf("active:worker:false"));
    expect(events.indexOf("active:web:false")).toBeLessThan(events.indexOf("patch:web:forward"));
    expect(events.indexOf("patch:worker:forward")).toBeLessThan(events.indexOf("mode:web:Single"));
    expect(deps.lease.mock.calls.find(([op]) => op === "record_rollback")[1].rollback).toMatchObject({ schemaVersion: 3,
      exclusiveActivation: { originalMode: "Single", temporaryMode: "Multiple" } });
  });

  it("contains a partial mode change and completes compatible recovery without a forward patch", async () => {
    const { deps } = dependencies({ activationPolicy: "EXCLUSIVE" });
    deps.setRevisionMode.mockRejectedValueOnce(new Error("lost mode reply"));
    const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
    expect(result).toMatchObject({ status: "RECOVERED_COMPATIBLE", containment: "BASELINE_REACTIVATED" });
    expect(deps.setRevisionActive.mock.calls.filter(([r]) => r.active).map(([r]) => r.role)).toEqual(["worker", "web"]);
    expect(deps.patchTemplate.mock.calls.every(([r]) => r.template.containers[0].env.find(e => e.name === "CORGTEX_RELEASE_GIT_SHA").value === recoverySha)).toBe(true);
  });

  it("recovers after one ambiguous drain while retaining the original failure", async () => {
    const { deps } = dependencies({ activationPolicy: "EXCLUSIVE" });
    deps.setRevisionActive.mockResolvedValueOnce({ terminal: false, succeeded: false });
    const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
    expect(result).toMatchObject({ status: "RECOVERED_COMPATIBLE", phase: "FENCING", containment: "BASELINE_REACTIVATED" });
    expect(deps.lease).not.toHaveBeenCalledWith("finalize_success", expect.anything());
  });

  it("stops after an uncertain baseline activation", async () => {
    const { deps } = dependencies({ activationPolicy: "EXCLUSIVE" });
    deps.setRevisionMode.mockRejectedValueOnce(new Error("partial mode change"));
    deps.setRevisionActive.mockRejectedValueOnce(new Error("lost activation reply"));
    const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
    expect(result).toMatchObject({ status: "RECOVERY_REQUIRED", code: "BASELINE_REACTIVATION_AMBIGUOUS" });
    expect(deps.setRevisionActive.mock.calls.map(([r]) => [r.role, r.active])).toEqual([["worker", true]]);
    expect(deps.patchTemplate).not.toHaveBeenCalled();
  });

  it.each(["after-drain", "after-worker-reactivation"])("stops reactivation on a foreign replica %s", async (when) => {
    const { deps } = dependencies({ selfserve: true, activationPolicy: "EXCLUSIVE" });
    let foreign = false;
    const set = deps.setRevisionActive.getMockImplementation();
    deps.setRevisionActive.mockImplementation(async request => {
      const result = await set(request);
      if (request.role === "worker" && request.active === (when === "after-worker-reactivation")) foreign = true;
      if (when === "after-worker-reactivation" && !request.active) throw new Error("drain reply lost");
      return result;
    });
    const read = deps.readExclusiveState.getMockImplementation();
    deps.readExclusiveState.mockImplementation(async request => {
      const snapshot = await read(request);
      if (foreign && request.role === "worker") snapshot.revisions.push({ revisionName: "unexpected", active: false, replicaCount: 1 });
      return snapshot;
    });
    const result = await runManagedAzureReleaseTransaction({ ...input, deploymentId: SELFSERVE_RELEASE_HOST_ID, execute: true }, deps);
    expect(result).toMatchObject({ status: "RECOVERY_REQUIRED", code: "BASELINE_REACTIVATION_DRIFT" });
    expect(deps.setRevisionActive.mock.calls.filter(([r]) => r.active).map(([r]) => r.role))
      .toEqual(when === "after-drain" ? [] : ["worker"]);
    expect(deps.patchTemplate).not.toHaveBeenCalled();
  });

  it("retains recovery when the exact baseline is missing or drifted after partial mode entry", async () => {
    for (const scenario of ["missing", "drifted"]) {
      const { deps } = dependencies({ activationPolicy: "EXCLUSIVE" });
      let entered = false;
      deps.setRevisionMode.mockImplementationOnce(async () => { entered = true; throw new Error("lost mode reply"); });
      const read = deps.readApp.getMockImplementation();
      deps.readApp.mockImplementation(async (request) => {
        if (!entered) return read(request);
        if (scenario === "missing") throw new Error("read unavailable");
        return { ...state(request.role, "BASELINE"), templateDigest: `sha256:${"0".repeat(64)}` };
      });
      const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
      expect(result).toMatchObject({ status: "RECOVERY_REQUIRED", code: scenario === "missing" ? "BASELINE_REACTIVATION_AMBIGUOUS" : "BASELINE_REACTIVATION_DRIFT" });
      expect(deps.patchTemplate).not.toHaveBeenCalled();
    }
  });

  it("reports a failed recovery recording without clearing the fenced transaction", async () => {
    const { deps } = dependencies({ activationPolicy: "EXCLUSIVE" });
    deps.setRevisionMode.mockRejectedValueOnce(new Error("mode reply lost"));
    deps.setRevisionActive.mockRejectedValueOnce(new Error("activation reply lost"));
    const lease = deps.lease.getMockImplementation();
    deps.lease.mockImplementation(async (op, args) => { if (op === "mark_recovery") throw new Error("unavailable"); return lease(op, args); });
    const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
    expect(result).toMatchObject({ status: "RECOVERY_REQUIRED", code: "RECOVERY_RECORDING_FAILED", originatingCode: "BASELINE_REACTIVATION_AMBIGUOUS" });
    expect(deps.lease.mock.calls.some(([op]) => ["abort", "finalize_success", "finalize_compatible_recovery"].includes(op))).toBe(false);
  });

  it("reconciles one lost compatible-finalization response through the exact terminal receipt", async () => {
    const { deps } = dependencies();
    deps.patchTemplate.mockResolvedValueOnce({ terminal: true, succeeded: false, code: "AZURE_PATCH_REJECTED" });
    const baseLease = deps.lease.getMockImplementation();
    let evidence;
    deps.lease.mockImplementation(async (operation, args) => {
      if (operation === "finalize_compatible_recovery") {
        evidence = args.evidence;
        throw new Error("committed response lost");
      }
      if (operation === "get_recovery") return {
        status: "RECOVERED_COMPATIBLE",
        terminal: true,
        deploymentId,
        leaseId,
        fence: 7,
        originatingLeaseId: leaseId,
        originatingFence: 7,
        releaseImageTag: evidence.imageTag,
        releaseVersion: evidence.releaseVersion,
        webDigest: evidence.webDigest,
        workerDigest: evidence.workerDigest,
        approvalDigest: `sha256:${"9".repeat(64)}`,
        acceptanceEvidenceDigest: evidence.acceptanceEvidenceDigest,
      };
      return baseLease(operation, args);
    });
    const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
    expect(result).toMatchObject({ status: "RECOVERED_COMPATIBLE", reconciled: true,
      recoveryReleaseImageTag: `sha-${recoverySha}` });
    expect(result).not.toHaveProperty("effects");
    expect(deps.lease.mock.calls.filter(([operation]) => operation === "finalize_compatible_recovery")).toHaveLength(1);
    expect(deps.lease.mock.calls.filter(([operation]) => operation === "get_recovery")).toHaveLength(1);
    expect(deps.lease).not.toHaveBeenCalledWith("mark_recovery", expect.anything());
  });

  it("retains the fence when compatible-finalization readback is absent or not exact", async () => {
    const otherLeaseId = "123e4567-e89b-42d3-a456-426614174099";
    const scenarios = [
      ["deployment", (receipt) => ({ ...receipt, deploymentId: otherLeaseId })],
      ["lease", (receipt) => ({ ...receipt, leaseId: otherLeaseId })],
      ["fence", (receipt) => ({ ...receipt, fence: 8 })],
      ["originating lease", (receipt) => ({ ...receipt, originatingLeaseId: otherLeaseId })],
      ["originating fence", (receipt) => ({ ...receipt, originatingFence: 6 })],
      ["tag", (receipt) => ({ ...receipt, releaseImageTag: `sha-${baseSha}` })],
      ["version", (receipt) => ({ ...receipt, releaseVersion: "other-recovery" })],
      ["web digest", (receipt) => ({ ...receipt, webDigest: digests.nextWeb })],
      ["worker digest", (receipt) => ({ ...receipt, workerDigest: digests.nextWorker })],
      ["approval", (receipt) => ({ ...receipt, approvalDigest: `sha256:${"8".repeat(64)}` })],
      ["acceptance", (receipt) => ({ ...receipt, acceptanceEvidenceDigest: `sha256:${"6".repeat(64)}` })],
      ["nonterminal", (receipt) => ({ ...receipt, terminal: false })],
      ["absent", () => null],
    ];
    for (const [scenario, mutate] of scenarios) {
      const { deps } = dependencies();
      deps.patchTemplate.mockResolvedValueOnce({ terminal: true, succeeded: false, code: "AZURE_PATCH_REJECTED" });
      const baseLease = deps.lease.getMockImplementation();
      let evidence;
      deps.lease.mockImplementation(async (operation, args) => {
        if (operation === "finalize_compatible_recovery") {
          evidence = args.evidence;
          throw new Error("finalization response unavailable");
        }
        if (operation === "get_recovery") {
          const receipt = {
            status: "RECOVERED_COMPATIBLE",
            terminal: true,
            deploymentId,
            leaseId,
            fence: 7,
            originatingLeaseId: leaseId,
            originatingFence: 7,
            releaseImageTag: evidence.imageTag,
            releaseVersion: evidence.releaseVersion,
            webDigest: evidence.webDigest,
            workerDigest: evidence.workerDigest,
            approvalDigest: `sha256:${"9".repeat(64)}`,
            acceptanceEvidenceDigest: evidence.acceptanceEvidenceDigest,
          };
          return mutate(receipt);
        }
        return baseLease(operation, args);
      });
      const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
      expect(result, scenario).toMatchObject({ status: "RECOVERY_REQUIRED", phase: "FENCING",
        code: "COMPATIBLE_RECOVERY_FINALIZE_AMBIGUOUS" });
      expect(deps.lease.mock.calls.filter(([operation]) => operation === "finalize_compatible_recovery"), scenario).toHaveLength(1);
      expect(deps.lease.mock.calls.filter(([operation]) => operation === "get_recovery"), scenario).toHaveLength(1);
      expect(deps.lease, scenario).not.toHaveBeenCalledWith("mark_recovery", expect.anything());
    }
  });

  it("retains the fence when compatible-finalization readback is unavailable", async () => {
    const { deps } = dependencies();
    deps.patchTemplate.mockResolvedValueOnce({ terminal: true, succeeded: false, code: "AZURE_PATCH_REJECTED" });
    const baseLease = deps.lease.getMockImplementation();
    deps.lease.mockImplementation(async (operation, args) => {
      if (operation === "finalize_compatible_recovery") return { status: "RECOVERY_REQUIRED" };
      if (operation === "get_recovery") throw new Error("receipt readback unavailable");
      return baseLease(operation, args);
    });
    const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
    expect(result).toMatchObject({ status: "RECOVERY_REQUIRED", phase: "FENCING",
      code: "COMPATIBLE_RECOVERY_FINALIZE_AMBIGUOUS" });
    expect(deps.lease.mock.calls.filter(([operation]) => operation === "finalize_compatible_recovery")).toHaveLength(1);
    expect(deps.lease.mock.calls.filter(([operation]) => operation === "get_recovery")).toHaveLength(1);
    expect(deps.lease).not.toHaveBeenCalledWith("mark_recovery", expect.anything());
  });

  it("retains the fence when compatible recovery acceptance cannot be proven", async () => {
    for (const scenario of ["auth", "diagnostic", "observation"]) {
      const options = scenario === "diagnostic" ? { acceptance: { accepted: false } }
        : scenario === "observation" ? { observation: { verified: false } } : {};
      const { deps } = dependencies({ activationPolicy: "EXCLUSIVE", ...options });
      deps.setRevisionMode.mockRejectedValueOnce(new Error("mode reply lost"));
      if (scenario === "auth") deps.authPreflight.mockResolvedValueOnce({ ok: true }).mockRejectedValueOnce(new Error("revoked"));
      const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
      expect(result).toMatchObject({ status: "RECOVERY_REQUIRED",
        phase: scenario === "auth" ? "AUTH" : scenario === "diagnostic" ? "DIAGNOSTIC" : "OBSERVATION",
        code: `COMPATIBLE_RECOVERY_${scenario === "auth" ? "AUTH" : scenario === "diagnostic" ? "DIAGNOSTIC" : "OBSERVATION"}_FAILED` });
      expect(deps.lease).not.toHaveBeenCalledWith("finalize_rollback", expect.anything());
    }
  });

  it("retains both forward revisions under the fence when the diagnostic cannot be proven", async () => {
    const { deps } = dependencies({ selfserve: true, activationPolicy: "EXCLUSIVE" });
    deps.authPreflight.mockResolvedValue({ ok: true, workspaceId: inventoryRef });
    deps.acceptanceProbe.mockRejectedValueOnce(new Error("private connector detail"));
    const result = await runManagedAzureReleaseTransaction({ ...input, deploymentId: SELFSERVE_RELEASE_HOST_ID, execute: true }, deps);
    expect(result).toMatchObject({ status: "RECOVERY_REQUIRED", phase: "DIAGNOSTIC", code: "MANAGED_RELEASE_DIAGNOSTIC_UNPROVEN" });
    expect(JSON.stringify(result)).not.toContain("private connector detail");
    expect(deps.acceptanceProbe).toHaveBeenCalledWith(expect.objectContaining({ operationId: leaseId, workspaceId: inventoryRef }));
    expect(deps.patchTemplate).toHaveBeenCalledTimes(2);
    expect(deps.lease).toHaveBeenLastCalledWith("mark_recovery", expect.objectContaining({ stage: "DIAGNOSTIC" }));
    expect(deps.lease.mock.calls.some(([op]) => op.startsWith("finalize"))).toBe(false);
  });

  it("requires authenticated app/worker acceptance and observation before success recording", async () => {
    for (const options of [{ acceptance: { accepted: false } }, { observation: { verified: false, code: "OBSERVATION_REGRESSION" } }]) {
      const { deps } = dependencies(options);
      const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
      expect(result.status).not.toBe("SUCCEEDED");
      expect(deps.lease).not.toHaveBeenCalledWith("finalize_success", expect.anything());
      if (result.status === "RECOVERED_COMPATIBLE") {
        expect(deps.lease).toHaveBeenCalledWith("finalize_compatible_recovery", expect.objectContaining({ evidence: expect.objectContaining({ acceptanceEvidenceDigest: expect.stringMatching(/^sha256:/) }) }));
      } else {
        expect(result).toMatchObject({ status: "RECOVERY_REQUIRED", phase: options.acceptance ? "DIAGNOSTIC" : "OBSERVATION" });
      }
    }
  });

  it("requires a distinct authenticated worker receipt before compatible recovery is finalized", async () => {
    const { deps } = dependencies({ acceptance: { accepted: false } });
    deps.patchTemplate.mockResolvedValueOnce({ terminal: true, succeeded: false, code: "AZURE_PATCH_REJECTED" });
    const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
    expect(result).toMatchObject({ status: "RECOVERY_REQUIRED", phase: "DIAGNOSTIC", code: "COMPATIBLE_RECOVERY_DIAGNOSTIC_FAILED" });
    const probes = deps.acceptanceProbe.mock.calls.map(([request]) => request);
    expect(probes).toHaveLength(1);
    expect(probes[0]).toMatchObject({ release: { gitSha: recoverySha } });
    expect(probes[0].operationId).not.toBe(leaseId);
    expect(deps.lease).not.toHaveBeenCalledWith("finalize_compatible_recovery", expect.anything());
  });

  it("keeps a same-release dry run zero-effect after provider, health and auth verification", async () => {
    const { deps } = dependencies({ releaseApproval: { gitSha: baseSha, schemaApprovalDigest: "8".repeat(64) } });
    const result = await runManagedAzureReleaseTransaction({ ...input, releaseSha: baseSha, releaseVersion: "release-1" }, deps);
    expect(result).toMatchObject({ status: "ALREADY_CURRENT", effects: 0 });
    expect(deps.resolveRelease).toHaveBeenCalled(); expect(deps.readApp).toHaveBeenCalledTimes(2);
    expect(deps.healthProbe).toHaveBeenCalled(); expect(deps.authPreflight).toHaveBeenCalled();
    expect(deps.lease).toHaveBeenCalledTimes(1); expect(deps.importRole).not.toHaveBeenCalled();
    expect(deps.acceptanceProbe).not.toHaveBeenCalled(); expect(deps.observeNewRelease).not.toHaveBeenCalled();
  });

  it("runs authenticated web and worker diagnostics plus observation for an already-current hosted release", async () => {
    const { deps } = dependencies({ releaseApproval: { gitSha: baseSha, schemaApprovalDigest: "8".repeat(64) } });
    const result = await runManagedAzureReleaseTransaction({ ...input, releaseSha: baseSha, releaseVersion: "release-1", execute: true }, deps);
    expect(result).toMatchObject({ status: "ALREADY_CURRENT", effects: 1, providerEffects: 0,
      verificationEffect: "AUTHENTICATED_DIAGNOSTIC_AND_OBSERVATION", acceptanceEvidenceDigest: expect.stringMatching(/^sha256:/) });
    expect(deps.acceptanceProbe).toHaveBeenCalledWith(expect.objectContaining({
      release: expect.objectContaining({ gitSha: baseSha }), operationId: expect.any(String),
    }));
    expect(deps.observeNewRelease).toHaveBeenCalledWith(expect.objectContaining({
      release: expect.objectContaining({ gitSha: baseSha }), durationMs: 15 * 60_000,
    }));
    expect(deps.lease).toHaveBeenCalledTimes(1);
    expect(deps.importRole).not.toHaveBeenCalled(); expect(deps.patchTemplate).not.toHaveBeenCalled();
  });

  it.each([
    ["diagnostic rejection", { acceptance: { accepted: false } }, "MANAGED_RELEASE_ALREADY_CURRENT_DIAGNOSTIC_FAILED"],
    ["wrong worker SHA", { acceptance: { accepted: true, webGitSha: baseSha, receipt: { workerGitSha: nextSha } } }, "MANAGED_RELEASE_ALREADY_CURRENT_DIAGNOSTIC_FAILED"],
    ["observation failure", { observation: { verified: false } }, "MANAGED_RELEASE_ALREADY_CURRENT_OBSERVATION_FAILED"],
  ])("rejects an already-current hosted release after %s", async (_scenario, options, expectedCode) => {
    const { deps } = dependencies({ releaseApproval: { gitSha: baseSha, schemaApprovalDigest: "8".repeat(64) }, ...options });
    await expect(runManagedAzureReleaseTransaction({ ...input, releaseSha: baseSha, releaseVersion: "release-1", execute: true }, deps))
      .rejects.toMatchObject({ code: expectedCode });
    expect(deps.lease).toHaveBeenCalledTimes(1);
    expect(deps.importRole).not.toHaveBeenCalled(); expect(deps.patchTemplate).not.toHaveBeenCalled();
  });

  it("rejects a same-SHA no-op when the requested release version differs", async () => {
    const { deps } = dependencies({ releaseApproval: { gitSha: baseSha, schemaApprovalDigest: "8".repeat(64) } });
    await expect(runManagedAzureReleaseTransaction({ ...input, releaseSha: baseSha, releaseVersion: "release-renamed" }, deps))
      .rejects.toThrow("MANAGED_RELEASE_ALREADY_CURRENT_DRIFT");
    expect(deps.lease).toHaveBeenCalledTimes(1);
    expect(deps.importRole).not.toHaveBeenCalled();
    expect(deps.patchTemplate).not.toHaveBeenCalled();
  });

  it("continues when an ambiguous import is proven by exact destination digest readback", async () => {
    const { deps, events } = dependencies({ webDestination: "ABSENT",
      importResult: { terminal: false, succeeded: false, ambiguous: true, code: "POLL_EXHAUSTION" } });
    const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
    expect(result).toMatchObject({ status: "SUCCEEDED", phase: "COMPLETE" });
    expect(events).toContain("import:web");
    expect(events).toContain("verifyImport:web");
    expect(events.indexOf("lease:heartbeat")).toBeLessThan(events.indexOf("import:web"));
    expect(events.indexOf("verifyImport:web")).toBeLessThan(events.indexOf("lease:begin"));
    expect(events.indexOf("patch:web:forward")).toBeGreaterThan(events.indexOf("verifyImport:web"));
    expect(deps.lease).toHaveBeenCalledWith("finalize_success", expect.anything());
  });

  it("keeps ambiguous import readback failures before app mutation in recovery", async () => {
    const { deps } = dependencies({ webDestination: "ABSENT",
      importResult: { terminal: false, succeeded: false, ambiguous: true, code: "POLL_EXHAUSTION" },
      verifyImportResult: { terminal: false, succeeded: false, ambiguous: true, code: "IMPORT_READBACK_ABSENT" } });
    const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
    expect(result).toMatchObject({ status: "RECOVERY_REQUIRED", phase: "IMPORT", role: "web", code: "IMPORT_READBACK_ABSENT" });
    expect(deps.lease).toHaveBeenCalledWith("mark_recovery", expect.objectContaining({ stage: "IMPORT", code: "IMPORT_READBACK_ABSENT" }));
    expect(deps.lease).not.toHaveBeenCalledWith("begin", expect.anything());
    expect(deps.patchTemplate).not.toHaveBeenCalled();
  });

  it("preserves confirmed provider import success when a retry proves digest mismatch", async () => {
    const { deps } = dependencies({ webDestination: "ABSENT",
      importResult: { terminal: false, succeeded: false, ambiguous: true, code: "IMPORT_READBACK_AMBIGUOUS", confirmedProviderSuccess: true },
      verifyImportResult: { terminal: false, succeeded: false, ambiguous: true, code: "IMPORT_READBACK_ABSENT" } });
    const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
    expect(result).toMatchObject({ status: "REJECTED", phase: "IMPORT", role: "web", code: "IMPORT_DIGEST_MISMATCH" });
    expect(deps.lease).toHaveBeenCalledWith("abort", expect.anything());
    expect(deps.lease).not.toHaveBeenCalledWith("begin", expect.anything());
    expect(deps.patchTemplate).not.toHaveBeenCalled();
  });

  it("rejects a definitive destination digest conflict before app mutation", async () => {
    const { deps } = dependencies({ webDestination: "ABSENT",
      importResult: { terminal: false, succeeded: false, ambiguous: true, code: "POLL_EXHAUSTION" },
      verifyImportResult: { terminal: true, succeeded: false, ambiguous: false, code: "IMPORT_DESTINATION_CONFLICT" } });
    const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
    expect(result).toMatchObject({ status: "REJECTED", phase: "IMPORT", role: "web", code: "IMPORT_DESTINATION_CONFLICT" });
    expect(deps.lease).toHaveBeenCalledWith("abort", expect.anything());
    expect(deps.lease).not.toHaveBeenCalledWith("begin", expect.anything());
    expect(deps.patchTemplate).not.toHaveBeenCalled();
  });

  it("uses a fresh compensating revision after a classified worker failure", async () => {
    const { deps, events } = dependencies({
      patchResults: [
        null,
        { state: "BASELINE", result: { terminal: true, succeeded: false, code: "AZURE_PATCH_REJECTED", providerCode: "InvalidParameterValueInContainerTemplate" } },
      ],
    });
    const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
    expect(result).toMatchObject({ status: "RECOVERED_COMPATIBLE", phase: "WORKER", code: "AZURE_PATCH_REJECTED", providerCode: "InvalidParameterValueInContainerTemplate" });
    expect(events.filter((event) => event.startsWith("patch:"))).toEqual(["patch:web:forward", "patch:worker:forward", "patch:web:rollback", "patch:worker:rollback"]);
    expect(events.at(-1)).toBe("lease:finalize_compatible_recovery");
  });

  it("retains recovery instead of compensating unknown provider state", async () => {
    const { deps } = dependencies({
      patchResults: [{ state: "UNKNOWN", result: { terminal: false, succeeded: false, code: "AZURE_OPERATION_TIMEOUT", providerCode: "OperationTimedOut" } }],
    });
    const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
    expect(result).toMatchObject({ status: "RECOVERY_REQUIRED", phase: "WEB", code: "WEB_READBACK_AMBIGUOUS", providerCode: "OperationTimedOut" });
    expect(deps.lease).toHaveBeenCalledWith("mark_recovery", expect.objectContaining({ stage: "WEB", code: "WEB_READBACK_AMBIGUOUS" }));
    expect(deps.lease).not.toHaveBeenCalledWith("finalize_rollback", expect.anything());
  });

  it("retains recovery for a non-terminal patch even when the last read still shows baseline", async () => {
    const { deps } = dependencies({
      patchResults: [{ state: "BASELINE", result: { terminal: false, succeeded: false, code: "AZURE_OPERATION_TIMEOUT", providerCode: "OperationTimedOut" } }],
    });
    const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
    expect(result).toMatchObject({ status: "RECOVERY_REQUIRED", phase: "WEB", code: "WEB_READBACK_AMBIGUOUS", providerCode: "OperationTimedOut" });
    expect(deps.lease).not.toHaveBeenCalledWith("finalize_rollback", expect.anything());
  });

  it("reports the actual recovery read failure without masking it with prior PATCH metadata", async () => {
    const { deps } = dependencies({
      rollbackReadbackFails: true,
      patchResults: [null, { state: "BASELINE", result: { terminal: true, succeeded: false, code: "AZURE_PATCH_REJECTED", providerCode: "InvalidParameterValueInContainerTemplate" } }],
    });
    const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
    expect(result).toMatchObject({ status: "RECOVERY_REQUIRED", phase: "READBACK", code: "RECOVERY_INTENT_REVISION_READ_FAILED", dependencyCode: "AZURE_READ_FAILED" });
  });

  it("aborts a pre-mutation reservation when the leased target differs from preflight", async () => {
    const { deps } = dependencies({ leasedTarget: { ...target, workerAppName: "other-worker" } });
    await expect(runManagedAzureReleaseTransaction({ ...input, execute: true }, deps)).rejects.toThrow("MANAGED_RELEASE_LEASE_TARGET_DRIFT");
    expect(deps.lease).toHaveBeenCalledWith("abort", expect.anything());
    expect(deps.lease).not.toHaveBeenCalledWith("record_rollback", expect.anything());
  });

  it("aborts an unmutated lease on confirmed import rejection", async () => {
    const { deps } = dependencies({ webDestination: "ABSENT",
      importResult: { terminal: true, succeeded: false, ambiguous: false, code: "POST_REJECTED", providerStatus: 400, providerCode: "InvalidSourceRegistryCredentials" } });
    const result = await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps);
    expect(result).toMatchObject({ status: "REJECTED", phase: "IMPORT", role: "web", code: "POST_REJECTED", providerStatus: 400, providerCode: "InvalidSourceRegistryCredentials" });
    expect(deps.lease).toHaveBeenCalledWith("abort", expect.anything());
    expect(deps.lease).not.toHaveBeenCalledWith("begin", expect.anything());
    expect(deps.patchTemplate).not.toHaveBeenCalled();
  });

  it("blocks malformed admission before dependency effects", async () => {
    const { deps } = dependencies();
    await expect(runManagedAzureReleaseTransaction({ ...input, inventorySha256: "latest" }, deps)).rejects.toThrow("MANAGED_RELEASE_INPUT_INVALID");
    expect(deps.loadInventory).not.toHaveBeenCalled(); expect(deps.lease).not.toHaveBeenCalled();
  });

  it("hashes the returned inventory bytes before any target read", async () => {
    const { deps } = dependencies();
    deps.loadInventory.mockResolvedValueOnce({ inventoryRef, sha256: input.inventorySha256, bytesBase64: "W10=", evaluation: { canonicalDigest: `sha256:${"d".repeat(64)}`, preflightDigest: preflightDigest({ deploymentId, origin: "https://customer.example", release: { baselineImageTag: `sha-${baseSha}`, baselineVersion: "release-1" }, target }) } });
    await expect(runManagedAzureReleaseTransaction(input, deps)).rejects.toThrow("MANAGED_RELEASE_INVENTORY_INVALID");
    expect(deps.lease).not.toHaveBeenCalled();
  });

  it("requires a healthy baseline before dry-run readiness or lease acquisition", async () => {
    const { deps } = dependencies({ health: { ok: false, code: "HEALTH_SCHEMA_STALE" } });
    await expect(runManagedAzureReleaseTransaction(input, deps)).rejects.toThrow("MANAGED_RELEASE_BASELINE_HEALTH_FAILED");
    expect(deps.lease).toHaveBeenCalledTimes(1); expect(deps.lease).toHaveBeenCalledWith("preflight", expect.anything());
  });

  it("surfaces safe release-resolution stage failures before baseline reads", async () => {
    for (const [error, code] of [
      ["MANAGED_AZURE_SOURCE_MANIFEST_RESOLUTION_FAILED", "MANAGED_RELEASE_SOURCE_MANIFEST_FAILED"],
      ["MANAGED_AZURE_PROVIDER_OBSERVATION_FAILED", "MANAGED_RELEASE_PROVIDER_OBSERVATION_FAILED"],
      ["private dependency failure", "MANAGED_RELEASE_IMAGE_PREFLIGHT_FAILED"],
    ]) {
      const { deps } = dependencies();
      deps.resolveRelease.mockRejectedValueOnce(new Error(error));
      await expect(runManagedAzureReleaseTransaction(input, deps)).rejects.toThrow(code);
      expect(deps.readApp).not.toHaveBeenCalled();
      expect(deps.importRole).not.toHaveBeenCalled();
      expect(deps.patchTemplate).not.toHaveBeenCalled();
    }
  });

  it("surfaces safe baseline app read failures before dry-run readiness", async () => {
    const { deps } = dependencies();
    deps.readApp.mockRejectedValueOnce(new ManagedAzureContainerAppError("AZURE_READ_FAILED"));
    await expect(runManagedAzureReleaseTransaction(input, deps)).rejects.toThrow("MANAGED_RELEASE_BASELINE_WEB_AZURE_READ_FAILED");
    expect(deps.importRole).not.toHaveBeenCalled();
    expect(deps.patchTemplate).not.toHaveBeenCalled();
  });

  it("accepts health only with exact release, database, and schema proof", () => {
    const release = { gitSha: nextSha, imageTag: `sha-${nextSha}`, version: "release-2" };
    const healthy = { status: "ok", service: "web", database: "up", schema: "ready", app: "corgtex", release };
    expect(managedAzureHealthReady(healthy, release)).toBe(true);
    for (const changed of [{ database: "down" }, { schema: "stale" }, { release: { ...release, gitSha: baseSha } }]) {
      expect(managedAzureHealthReady({ ...healthy, ...changed }, release)).toBe(false);
    }
  });

  it("accepts only the expected terminal result for each CLI mode", () => {
    expect(managedAzureCliResultAccepted({ status: "DRY_RUN_READY" }, false)).toBe(true);
    expect(managedAzureCliResultAccepted({ status: "SUCCEEDED" }, true)).toBe(true);
    for (const result of [{ status: "ROLLED_BACK" }, { status: "RECOVERY_REQUIRED" }, { status: "DRY_RUN_READY" }]) {
      expect(managedAzureCliResultAccepted(result, true)).toBe(false);
    }
    expect(managedAzureCliResultAccepted({ status: "SUCCEEDED" }, false)).toBe(false);
  });

  it("writes the result and returns a failing exit code for rejected execute outcomes", () => {
    const output = { stdout: "", stderr: "", writers: { stdout: { write: (value) => { output.stdout += value; } }, stderr: { write: (value) => { output.stderr += value; } } } };
    expect(writeManagedAzureCliResult({ status: "ROLLED_BACK", code: "AZURE_PATCH_REJECTED" }, true, output.writers)).toBe(1);
    expect(output.stdout).toContain('"status":"ROLLED_BACK"'); expect(output.stderr).toBe("ROLLED_BACK:AZURE_PATCH_REJECTED\n");
    output.stdout = ""; output.stderr = "";
    expect(writeManagedAzureCliResult({ status: "REJECTED", code: "POST_REJECTED", providerCode: "InvalidSourceRegistryCredentials" }, true, output.writers)).toBe(1);
    expect(output.stdout).toContain('"providerCode":"InvalidSourceRegistryCredentials"'); expect(output.stderr).toBe("REJECTED:POST_REJECTED\n");
    expect(writeManagedAzureCliResult({ status: "DRY_RUN_READY" }, false, output.writers)).toBe(0);
  });

  it("keeps the workflow manual, exact-targeted, and false by default", () => {
    const workflow = readFileSync(new URL("../../.github/workflows/managed-azure-release.yml", import.meta.url), "utf8");
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).toContain("default: false");
    expect(workflow).toContain("--inventory-ref");
    expect(workflow).toContain("--deployment-id");
    expect(workflow).not.toContain("repository_dispatch:");
    expect(workflow).not.toMatch(/schedule:|targets:|matrix:/);
    expect(workflow.split("\n  dry-run:\n")[1].split("\n  execute:\n")[0]).toContain("timeout-minutes: 30");
    expect(workflow.split("\n  execute:\n")[1]).toContain("timeout-minutes: 240");
    // Dry run snapshots both baseline roles before execute:false returns. The
    // unchanged 256-revision limit needs room for paced complete inventories.
    const perCensusReads = 1 + 256 + 32; // app + full history + bounded pages
    expect(2 * perCensusReads * 1_250).toBeLessThan(30 * 60_000);
    expect(34 * perCensusReads * 1_250 + 900_000).toBeLessThan(240 * 60_000);
  });

  it("passes immutable SHA build arguments to both self-serve staging images", () => {
    const workflow = readFileSync(new URL("../../.github/workflows/azure-selfserve-staging.yml", import.meta.url), "utf8");
    for (const role of ["web", "worker"]) {
      const block = workflow.split(`- name: Build and push ${role} image`)[1]?.split("      - name:")[0] ?? "";
      expect(block).toContain("build-args: |");
      expect(block).toContain("CORGTEX_RELEASE_GIT_SHA=${{ github.sha }}");
      expect(block).toContain("GITHUB_SHA=${{ github.sha }}");
    }
  });

  it("uses the staging ACR for both image push and Container Apps pull", () => {
    const workflow = readFileSync(new URL("../../.github/workflows/azure-selfserve-staging.yml", import.meta.url), "utf8");
    expect(workflow).toContain("- name: Resolve staging registry");
    expect(workflow).toContain("az acr credential show --resource-group \"$RESOURCE_GROUP\"");
    expect(workflow).toContain("repo=\"${registry_server}/corgtex\"");
    expect(workflow.match(/\"registryServer=\$registry_server\"/g)).toHaveLength(2);
    expect(workflow.match(/\"registryUsername=\$registry_username\"/g)).toHaveLength(2);
    expect(workflow).not.toContain("registry: ghcr.io");
  });

  it("passes managed CRM inquiry settings to both staging deployment operations", () => {
    const workflow = readFileSync(new URL("../../.github/workflows/azure-selfserve-staging.yml", import.meta.url), "utf8");
    expect(workflow).toContain("CRM_INQUIRY_WORKSPACE_SLUG: ${{ vars.CRM_INQUIRY_WORKSPACE_SLUG || '' }}");
    expect(workflow).toContain("CRM_INQUIRY_ACKNOWLEDGEMENT_CC_EMAIL: ${{ vars.CRM_INQUIRY_ACKNOWLEDGEMENT_CC_EMAIL || '' }}");
    expect(workflow.match(/crmInquiryWorkspaceSlug=\$CRM_INQUIRY_WORKSPACE_SLUG/g)).toHaveLength(2);
    expect(workflow.match(/crmInquiryAcknowledgementCcEmail=\$CRM_INQUIRY_ACKNOWLEDGEMENT_CC_EMAIL/g)).toHaveLength(2);
  });
});

describe("managed Azure Container Apps transport", () => {
  it("captures a complete Single-mode baseline and rejects stale or non-ready state", () => {
    const raw = rawApp();
    const baseline = canonicalizeManagedAzureContainerAppState(raw, { target, role: "web", imageDigest: digests.web, release: transportBaseRelease });
    expect(baseline).toMatchObject({ appName: "web-app", revisionName: "web-app--base", containerName: "web", image: `${target.acrServer}/corgtex/web@${digests.web}` });
    expect(baseline.templateDigest).toBe(managedAzureTemplateDigest(raw.properties.template));
    const workerRaw = rawApp("worker", transportBaseRelease, digests.worker, "base");
    expect(canonicalizeManagedAzureContainerAppState(workerRaw, { target, role: "worker", imageDigest: digests.worker, release: transportBaseRelease })).toMatchObject({ appName: target.workerAppName });
    for (const role of ["webAppName", "workerAppName"]) {
      const invalidTarget = { ...target, [role]: `${role === "webAppName" ? "w" : "x"}${"a".repeat(32)}` };
      expect(() => canonicalizeManagedAzureContainerAppState(raw, { target: invalidTarget, role: "web", imageDigest: digests.web, release: transportBaseRelease })).toThrow("AZURE_TARGET_INVALID");
    }

    const multiple = rawApp(); multiple.properties.configuration.activeRevisionsMode = "Multiple";
    expect(() => canonicalizeManagedAzureContainerAppState(multiple, { target, role: "web", imageDigest: digests.web, release: transportBaseRelease })).toThrow("AZURE_BASELINE_NOT_READY");
    const pending = rawApp(); pending.properties.latestReadyRevisionName = "web-app--older";
    expect(() => canonicalizeManagedAzureContainerAppState(pending, { target, role: "web", imageDigest: digests.web, release: transportBaseRelease })).toThrow("AZURE_BASELINE_NOT_READY");
    expect(() => canonicalizeManagedAzureContainerAppState(raw, { target, role: "web", imageDigest: digests.worker, release: transportBaseRelease })).toThrow("AZURE_IMAGE_MISMATCH");
    expect(() => canonicalizeManagedAzureContainerAppState(raw, { target, role: "web", imageDigest: digests.web, release: transportNextRelease })).toThrow("AZURE_RELEASE_IDENTITY_MISMATCH");
  });

  it("accepts Azure-generated ready revision names when the template has no explicit suffix", () => {
    const raw = rawApp("web", transportBaseRelease, digests.web, "");
    raw.properties.latestRevisionName = "web-app--b8bc6lz";
    raw.properties.latestReadyRevisionName = "web-app--b8bc6lz";
    const baseline = canonicalizeManagedAzureContainerAppState(raw, { target, role: "web", imageDigest: digests.web, release: transportBaseRelease });
    expect(baseline).toMatchObject({ revisionName: "web-app--b8bc6lz", revisionSuffix: "" });

    raw.properties.latestRevisionName = "other-app--b8bc6lz";
    raw.properties.latestReadyRevisionName = "other-app--b8bc6lz";
    expect(() => canonicalizeManagedAzureContainerAppState(raw, { target, role: "web", imageDigest: digests.web, release: transportBaseRelease })).toThrow("AZURE_BASELINE_NOT_READY");
  });

  it("changes only the revision suffix, target image, and release identity", () => {
    const baseline = canonicalizeManagedAzureContainerAppState(rawApp(), { target, role: "web", imageDigest: digests.web, release: transportBaseRelease });
    const revisionSuffix = managedAzureRevisionSuffix({ leaseId, fence: 7, role: "web", phase: "forward" });
    const image = `${target.acrServer}/corgtex/web@${digests.nextWeb}`;
    const candidate = buildManagedAzureReleaseTemplate({ baseline, role: "web", image, release: transportNextRelease, revisionSuffix });
    expect(candidate).not.toBe(baseline.template);
    expect(candidate.containers[0]).toMatchObject({ image, command: ["node"], args: ["server.js"], resources: { cpu: 1, memory: "2Gi" } });
    expect(candidate.scale).toEqual(baseline.template.scale); expect(candidate.volumes).toEqual(baseline.template.volumes);
    expect(assertManagedAzureTemplateDelta(baseline, candidate, { role: "web", image, release: transportNextRelease, revisionSuffix })).toBe(true);
    const drifted = structuredClone(candidate); drifted.scale.maxReplicas = 4;
    expect(() => assertManagedAzureTemplateDelta(baseline, drifted, { role: "web", image, release: transportNextRelease, revisionSuffix })).toThrow("AZURE_TEMPLATE_DRIFT");
    expect(baseline.template.revisionSuffix).toBe("base"); expect(baseline.template.containers[0].image).toContain(digests.web);
  });

  it("derives distinct deterministic forward and compensation revisions", () => {
    const suffixInput = { leaseId, fence: 9, role: "worker" };
    const forward = managedAzureRevisionSuffix({ ...suffixInput, phase: "forward" });
    const rollback = managedAzureRevisionSuffix({ ...suffixInput, phase: "rollback" });
    expect(forward).not.toBe(rollback); expect(forward).toMatch(/^[a-z0-9-]+$/); expect(rollback).toHaveLength(forward.length);
  });

  it("sends one exact JSON PATCH and waits for an asynchronous terminal Location operation", async () => {
    let now = 1_000;
    const baseline = canonicalizeManagedAzureContainerAppState(rawApp(), { target, role: "web", imageDigest: digests.web, release: transportBaseRelease });
    const revisionSuffix = managedAzureRevisionSuffix({ leaseId, fence: 1, role: "web", phase: "forward" });
    const image = `${target.acrServer}/corgtex/web@${digests.nextWeb}`;
    const candidate = buildManagedAzureReleaseTemplate({ baseline, role: "web", image, release: transportNextRelease, revisionSuffix });
    const location = `https://management.azure.com/subscriptions/${target.subscriptionId}/providers/Microsoft.App/locations/westus/operationStatuses/op-1?monitor=true&api-version=2025-01-01`;
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(transportResponse(202, null, { location, "retry-after": "0" }))
      .mockResolvedValueOnce(transportResponse(202, { status: "InProgress" }, { "retry-after": "2" }))
      .mockResolvedValueOnce(transportResponse(200, { status: "Succeeded" }));
    const sleep = vi.fn(async () => { now += 1_000; });
    const onProgress = vi.fn(async () => undefined);
    const transport = createManagedAzureContainerAppTransport({ fetchImpl, getAccessToken: vi.fn().mockResolvedValue("token-value-with-enough-length"), sleep, clock: () => now });
    await expect(transport.patchTemplate({ target, role: "web", location: "West US", template: candidate, onProgress })).resolves.toEqual({ terminal: true, succeeded: true, code: "AZURE_PATCH_SUCCEEDED" });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(`https://management.azure.com/subscriptions/${target.subscriptionId}/resourceGroups/rg.Safe_1/providers/Microsoft.App/containerApps/web-app?api-version=2025-01-01`);
    expect(init).toMatchObject({ method: "PATCH", redirect: "error", headers: expect.objectContaining({ authorization: "Bearer token-value-with-enough-length", "content-type": "application/json" }) });
    expect(JSON.parse(init.body)).toEqual({ location: "West US", properties: { template: candidate } });
    expect(fetchImpl.mock.calls.slice(1).every(([pollUrl, pollInit]) => pollUrl === location && pollInit.method === "GET")).toBe(true);
    expect(sleep).toHaveBeenNthCalledWith(1, 0); expect(sleep).toHaveBeenNthCalledWith(2, 2_000); expect(onProgress).toHaveBeenCalledTimes(2);
  });

  it("accepts documented Container Apps Azure-AsyncOperation result locations", async () => {
    const candidate = rawApp().properties.template;
    const operation = `https://management.azure.com/subscriptions/${target.subscriptionId}/providers/Microsoft.App/locations/westus3/containerappOperationResults/op-1?api-version=2026-01-01`;
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(transportResponse(202, null, { "azure-asyncoperation": operation, "retry-after": "0" }))
      .mockResolvedValueOnce(transportResponse(200, { status: "Succeeded" }));
    const transport = createManagedAzureContainerAppTransport({
      fetchImpl,
      getAccessToken: vi.fn().mockResolvedValue("token-value-with-enough-length"),
      sleep: vi.fn(async () => undefined),
    });
    await expect(transport.patchTemplate({ target, role: "worker", location: "West US 3", template: candidate })).resolves.toEqual({ terminal: true, succeeded: true, code: "AZURE_PATCH_SUCCEEDED" });
    expect(fetchImpl.mock.calls[1]).toMatchObject([operation, expect.objectContaining({ method: "GET" })]);
  });

  it("accepts Container Apps Azure-AsyncOperation status locations", async () => {
    const candidate = rawApp().properties.template;
    const operation = `https://management.azure.com/subscriptions/${target.subscriptionId}/providers/Microsoft.App/locations/westus3/containerappOperationStatuses/op-1?api-version=2026-01-01`;
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(transportResponse(202, null, { "azure-asyncoperation": operation, "retry-after": "0" }))
      .mockResolvedValueOnce(transportResponse(200, { status: "Succeeded" }));
    const transport = createManagedAzureContainerAppTransport({
      fetchImpl,
      getAccessToken: vi.fn().mockResolvedValue("token-value-with-enough-length"),
      sleep: vi.fn(async () => undefined),
    });
    await expect(transport.patchTemplate({ target, role: "web", location: "West US 3", template: candidate })).resolves.toEqual({ terminal: true, succeeded: true, code: "AZURE_PATCH_SUCCEEDED" });
    expect(fetchImpl.mock.calls[1]).toMatchObject([operation, expect.objectContaining({ method: "GET" })]);
  });

  it("rejects unsafe asynchronous operation locations before polling", async () => {
    const candidate = rawApp().properties.template;
    const operationPath = `/subscriptions/${target.subscriptionId}/providers/Microsoft.App/locations/westus/operationStatuses/op-1`;
    const unsafeLocations = [
      `https://example.com${operationPath}?api-version=2025-01-01`,
      `https://user@management.azure.com${operationPath}?api-version=2025-01-01`,
      `https://management.azure.com${operationPath}?api-version=2025-01-01#fragment`,
      `https://management.azure.com/subscriptions/00000000-0000-0000-0000-000000000000/providers/Microsoft.App/locations/westus/operationStatuses/op-1?api-version=2025-01-01`,
      `https://management.azure.com/subscriptions/${target.subscriptionId}/providers/Microsoft.App/locations/westus/private/op-1?api-version=2025-01-01`,
      `https://management.azure.com/subscriptions/${target.subscriptionId}/providers/Microsoft.Web/locations/westus3/containerappOperationStatuses/op-1?api-version=2026-01-01`,
      `https://management.azure.com${operationPath}?api-version=2025-01-01&monitor=false`,
      `https://management.azure.com${operationPath}?api-version=2025-01-01&api-version=2025-01-01`,
      `https://management.azure.com/subscriptions/${target.subscriptionId}/resourceGroups/other-rg/providers/Microsoft.App/locations/westus/operationStatuses/op-1?api-version=2025-01-01`,
      `https://management.azure.com/subscriptions/${target.subscriptionId}/resourceGroups/other-rg/providers/Microsoft.App/locations/westus3/containerappOperationStatuses/op-1?api-version=2026-01-01`,
    ];
    for (const location of unsafeLocations) {
      const fetchImpl = vi.fn().mockResolvedValueOnce(transportResponse(202, null, { location, "retry-after": "0" }));
      const transport = createManagedAzureContainerAppTransport({ fetchImpl, getAccessToken: vi.fn().mockResolvedValue("token-value-with-enough-length") });
      await expect(transport.patchTemplate({ target, role: "web", location: "West US", template: candidate })).resolves.toEqual({ terminal: false, succeeded: false, code: "AZURE_OPERATION_LOCATION_INVALID", stage: "OPERATION_LOCATION", providerStatus: 202 });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    }
  });

  it("classifies confirmed rejection separately from operation ambiguity", async () => {
    const candidate = rawApp().properties.template;
    const rejected = createManagedAzureContainerAppTransport({ fetchImpl: vi.fn().mockResolvedValue(transportResponse(412, { error: { code: "BadRequest", details: [{ code: "InvalidParameterValueInContainerTemplate", message: "private-provider-message" }] } })), getAccessToken: async () => "token-value-with-enough-length" });
    await expect(rejected.patchTemplate({ target, role: "web", location: "West US", template: candidate })).resolves.toEqual({ terminal: true, succeeded: false, code: "AZURE_PATCH_REJECTED", providerCode: "InvalidParameterValueInContainerTemplate", stage: "PATCH_RESPONSE", providerStatus: 412 });
    const rejectedResult = await rejected.patchTemplate({ target, role: "web", location: "West US", template: candidate });
    expect(JSON.stringify(rejectedResult)).not.toContain("private-provider-message");
    const ambiguous = createManagedAzureContainerAppTransport({ fetchImpl: vi.fn().mockRejectedValue(new Error("private-provider-error")), getAccessToken: async () => "token-value-with-enough-length" });
    await expect(ambiguous.patchTemplate({ target, role: "web", location: "West US", template: candidate })).resolves.toEqual({ terminal: false, succeeded: false, code: "AZURE_PATCH_AMBIGUOUS", stage: "PATCH_REQUEST" });
  });

  it("reads back only the expected ready revision and complete template", async () => {
    let now = 1_000;
    const raw = rawApp("web", transportNextRelease, digests.nextWeb, "next");
    const fetchImpl = vi.fn().mockResolvedValue(transportResponse(200, raw));
    const transport = createManagedAzureContainerAppTransport({ fetchImpl, getAccessToken: async () => "token-value-with-enough-length", sleep: async () => { now += 1_000; }, clock: () => now });
    const readback = await transport.waitForState({ target, role: "web", imageDigest: digests.nextWeb, release: transportNextRelease, expectedTemplate: raw.properties.template });
    expect(readback.revisionName).toBe("web-app--next"); expect(readback.templateDigest).toBe(managedAzureTemplateDigest(raw.properties.template));
  });

  it.each([true, false])("skips a revision action when active=%s is already satisfied", async (active) => {
    const fetchImpl = vi.fn(async (url) => String(url).includes("/replicas?")
      ? Response.json({ value: active ? [{ name: "replica" }] : [] })
      : Response.json({ properties: { active } }));
    const transport = createManagedAzureContainerAppTransport({ fetchImpl, getAccessToken: async () => "synthetic-access-token-long-enough" });
    await expect(transport.setRevisionActive({ target, role: "web", revisionName: "web-app--baseline", active })).resolves.toMatchObject({ terminal: true, succeeded: true, replicaCount: active ? 1 : 0 });
    expect(fetchImpl.mock.calls).toHaveLength(2);
    expect(fetchImpl.mock.calls.every(([, init]) => init.method === "GET")).toBe(true);
  });

  it.each(["lost", "rejected"])("reconciles a %s action response only after the exact desired state is observed", async (kind) => {
    let changed = false;
    const fetchImpl = vi.fn(async (url, init) => {
      if (init.method === "POST") {
        changed = true;
        if (kind === "lost") throw new Error("private response lost");
        return Response.json({ error: { code: "Conflict", message: "private provider detail" } }, { status: 409 });
      }
      if (String(url).includes("/replicas?")) return Response.json({ value: [] });
      return Response.json({ properties: { active: changed } });
    });
    const transport = createManagedAzureContainerAppTransport({ fetchImpl, getAccessToken: async () => "synthetic-access-token-long-enough" });
    await expect(transport.setRevisionActive({ target, role: "web", revisionName: "web-app--baseline", active: true })).resolves.toEqual({ terminal: true, succeeded: true, code: "AZURE_REVISION_ACTIVE", replicaCount: 0 });
    expect(fetchImpl.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(1);
    expect(fetchImpl.mock.calls.at(-1)[0]).toContain("/web-app--baseline/replicas?");
  });

  it("retains sanitized rejection evidence when readback confirms the action did not take effect", async () => {
    const fetchImpl = vi.fn(async (url, init) => {
      if (init.method === "POST") return Response.json({ error: { code: "AuthorizationFailed", message: "private provider detail" } }, { status: 403 });
      if (String(url).includes("/replicas?")) return Response.json({ value: [{ name: "old-worker" }] });
      return Response.json({ properties: { active: true } });
    });
    const transport = createManagedAzureContainerAppTransport({ fetchImpl, getAccessToken: async () => "synthetic-access-token-long-enough" });
    const result = await transport.setRevisionActive({ target, role: "worker", revisionName: `${target.workerAppName}--baseline`, active: false });
    expect(result).toEqual({ terminal: true, succeeded: false, code: "AZURE_REVISION_ACTION_REJECTED", providerStatus: 403, providerCode: "AuthorizationFailed" });
    expect(JSON.stringify(result)).not.toMatch(/private|old-worker/);
    expect(fetchImpl.mock.calls.filter(([, init]) => init.method === "GET")).toHaveLength(4);
  });

  it.each(["replicas remain", "readback unavailable"])("retains ambiguity when %s after an accepted action", async (scenario) => {
    let now = 0;
    const fetchImpl = vi.fn(async (url, init) => {
      if (init.method === "POST") return new Response(null, { status: 204 });
      if (scenario === "readback unavailable") return Response.json({}, { status: 503 });
      if (String(url).includes("/replicas?")) return Response.json({ value: [{ name: "still-running" }] });
      return Response.json({ properties: { active: false } });
    });
    const transport = createManagedAzureContainerAppTransport({ fetchImpl, getAccessToken: async () => "synthetic-access-token-long-enough", clock: () => now, sleep: async () => { now += 60_000; } });
    await expect(transport.setRevisionActive({ target, role: "worker", revisionName: `${target.workerAppName}--baseline`, active: false })).resolves.toEqual({ terminal: false, succeeded: false, code: "AZURE_REVISION_READBACK_AMBIGUOUS" });
    expect(now).toBe(180_000);
    expect(fetchImpl.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(1);
  });

  it("deactivates each exact baseline revision and proves zero replicas, reconciling a lost action reply", async () => {
    const calls = [];
    const deactivated = new Set();
    const fetchImpl = vi.fn(async (url, init) => {
      calls.push({ url, method: init.method });
      const revision = String(url).split("/revisions/")[1].split(/[/?]/)[0];
      if (init.method === "POST") {
        deactivated.add(revision);
        if (deactivated.size === 1) throw new Error("lost reply");
        return new Response(null, { status: 204 });
      }
      if (String(url).includes("/replicas?")) return Response.json({ value: deactivated.has(revision) ? [] : [{ name: "old" }] });
      return Response.json({ properties: { active: !deactivated.has(revision) } });
    });
    const transport = createManagedAzureContainerAppTransport({ fetchImpl, getAccessToken: async () => "synthetic-access-token-long-enough" });
    const baselines = { worker: { revisionName: `${target.workerAppName}--worker-old` }, web: { revisionName: `${target.webAppName}--web-old` } };
    await expect(transport.drainBaseline({ target, baselines, onProgress: vi.fn() })).resolves.toEqual({ terminal: true, succeeded: true, code: "AZURE_BASELINE_PAIR_DRAINED" });
    expect(calls.filter((call) => call.method === "POST").map((call) => call.url)).toEqual([
      expect.stringContaining(`/containerApps/${target.workerAppName}/revisions/${target.workerAppName}--worker-old/deactivate?`),
      expect.stringContaining(`/containerApps/${target.webAppName}/revisions/${target.webAppName}--web-old/deactivate?`),
    ]);
    expect(calls.filter((call) => String(call.url).includes("/replicas?")).length).toBe(4);
  });

  it("uses bounded non-disclosing errors", () => {
    const polluted = rawApp(); polluted.properties.template.constructor = { secret: "private-value" };
    let error;
    try { canonicalizeManagedAzureContainerAppState(polluted, { target, role: "web", imageDigest: digests.web, release: transportBaseRelease }); } catch (caught) { error = caught; }
    expect(error).toBeInstanceOf(ManagedAzureContainerAppError); expect(JSON.stringify(error)).not.toContain("private-value");
  });
});

describe("authoritative hosted primary release", () => {
  it("passes actual hosted classification through resolution and completes the existing path", async () => {
    const { deps } = dependencies({ hosted: true });
    expect(await runManagedAzureReleaseTransaction({ ...input, execute: true }, deps)).toMatchObject({ status: "SUCCEEDED" });
    expect(deps.resolveRelease).toHaveBeenCalledWith(expect.objectContaining({ deployment: expect.objectContaining({ deploymentKind: "HOSTED_DEDICATED", group: "hosted-dedicated" }) }));
    expect(deps.lease).toHaveBeenCalledWith("acquire", expect.objectContaining({ expectedTargetDigest: "7".repeat(64) }));
  });
  it.each([{ leasedAuthorityDigest: "f".repeat(64) }, { leasedDeployment: { deploymentKind: "REMOTE_MANAGED" } },
    { leasedTargetDigest: "6".repeat(64) }])("rejects leased authority/classification/config drift before import: %j", async (options) => {
    const { deps } = dependencies({ hosted: true, webDestination: "ABSENT", ...options });
    await expect(runManagedAzureReleaseTransaction({ ...input, execute: true }, deps)).rejects.toThrow("MANAGED_RELEASE_LEASE_TARGET_DRIFT");
    expect(deps.importRole).not.toHaveBeenCalled();
    expect(deps.patchTemplate).not.toHaveBeenCalled();
  });
  it("rechecks admission before imports and stops when selection is removed", async () => {
    const { deps } = dependencies({ hosted: true, webDestination: "ABSENT" });
    const lease = deps.lease.getMockImplementation();
    deps.lease.mockImplementation(async (operation, args) => {
      if (operation === "heartbeat") throw Object.assign(new Error("selection removed"), { code: "MANAGED_RELEASE_FORWARD_NOT_ALLOWED" });
      return lease(operation, args);
    });
    await expect(runManagedAzureReleaseTransaction({ ...input, execute: true }, deps)).rejects.toThrow("selection removed");
    expect(deps.importRole).not.toHaveBeenCalled();
    expect(deps.patchTemplate).not.toHaveBeenCalled();
    expect(deps.lease).toHaveBeenCalledWith("abort", expect.anything());
  });
  it("keeps dispatch inputs out of shell source", () => {
    const workflow = readFileSync(new URL("../../.github/workflows/managed-azure-release.yml", import.meta.url), "utf8");
    for (const block of workflow.split("run: >-").slice(1)) expect(block.split(/\n\n/)[0]).not.toContain("${{ inputs.");
    expect(workflow).toContain('"$RELEASE_INPUT_REASON"');
    expect(workflow).toContain("environment: managed-azure-release-production");
  });
});


describe("bounded Ops diagnostics", () => {
  it.each([
    ["heartbeat", 409, "MANAGED_RELEASE_LEASE_EXPIRED", { operation: "heartbeat", httpStatus: 409, code: "MANAGED_RELEASE_LEASE_EXPIRED" }],
    ["finalize_success", 200, "MANAGED_RELEASE_TARGET_CONFIG_CONFLICT", { operation: "finalize_success", httpStatus: 200, code: "MANAGED_RELEASE_TARGET_CONFIG_CONFLICT" }],
    ["private-operation", 900, "MANAGED_RELEASE_PRIVATE_VALUE", { operation: "unknown", code: "UNKNOWN" }],
    ["__proto__", 403, ["MANAGED_RELEASE_LEASE_EXPIRED"], { operation: "unknown", httpStatus: 403, code: "UNKNOWN" }],
  ])("keeps the original rejection and only safe identifiers for %s", async (operation, status, code, ops) => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: status === 200, status, text: async () => JSON.stringify({ error: { code, message: "private-response" } }),
    });
    try {
      const runtime = runtimeDependencies({ CONTROL_PLANE_URL: "https://ops.example", CONTROL_PLANE_AGENT_API_KEY: "private-token" });
      const error = await runtime.lease(operation, { capability: "private-capability" }).catch(error => error);
      expect(error.message).toBe("MANAGED_RELEASE_CONTROL_PLANE_REJECTED");
      expect(managedAzureFailureDetail(error)).toEqual({
        failureClass: "RELEASE_CONTRACT", failureCode: "MANAGED_RELEASE_CONTROL_PLANE_REJECTED", ops,
      });
      expect(JSON.stringify(error)).not.toMatch(/private/i);
      expect(fetchSpy).toHaveBeenCalledOnce();
    } finally { fetchSpy.mockRestore(); }
  });
});

describe("forward CLI ARM pacing lease ownership", () => {
  it.each(["forward", "recovery", "rejected-recovery", "mismatched-recovery"])("renews the actual acquired owner and support reason in %s phase before ARM", async phase => {
    const handle = { deploymentId, leaseId: "123e4567-e89b-42d3-a456-426614174003", capability: "fixture-capability", fence: 9 };
    const reason = "Deploy the approved managed release with complete ownership checks.";
    const requests = []; let checkingPacer = false;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      expect(url).toBe("https://ops.example/api/control-plane/mcp");
      const args = JSON.parse(init.body).params.arguments; requests.push(args);
      if (args.operation === "acquire") return Response.json({ result: { content: [{ type: "text", text: JSON.stringify(handle) }] } });
      expect(args).toEqual({ operation: checkingPacer && phase !== "recovery" ? "heartbeat" : "heartbeat_recovery", ...handle,
        ...(!checkingPacer && phase === "mismatched-recovery" ? { capability: "different-fixture-capability" } : {}), reason });
      if (!checkingPacer && ["recovery", "mismatched-recovery"].includes(phase)) return Response.json({ result: { content: [{ type: "text", text: "{}" }] } });
      return Response.json({ error: { code: "LEASE_LOST" } }, { status: 409 });
    });
    try {
      const deps = runtimeDependencies({ CONTROL_PLANE_URL: "https://ops.example", CONTROL_PLANE_AGENT_API_KEY: "fixture" });
      await deps.lease("acquire", { deploymentId, reason, owner: "fixture-owner" });
      if (phase === "recovery") await deps.lease("heartbeat_recovery", { ...handle, reason });
      if (phase === "mismatched-recovery") await deps.lease("heartbeat_recovery", { ...handle, capability: "different-fixture-capability", reason });
      if (phase === "rejected-recovery") await expect(deps.lease("heartbeat_recovery", { ...handle, reason })).rejects.toThrow("MANAGED_RELEASE_CONTROL_PLANE_REJECTED");
      checkingPacer = true;
      await expect(deps.readExclusiveState({ target, role: "web" })).rejects.toThrow("MANAGED_RELEASE_CONTROL_PLANE_REJECTED");
      expect(requests.at(-1).operation).toBe(phase === "recovery" ? "heartbeat_recovery" : "heartbeat");
      expect(requests.filter(value => value.operation === "acquire")).toHaveLength(1);
    } finally { fetchSpy.mockRestore(); }
  });
  it("does not invent a lease before acquire or heartbeat an already aborted call", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => { throw Error("UNEXPECTED_NETWORK"); });
    try {
      const deps = runtimeDependencies({ CONTROL_PLANE_URL: "https://ops.example", CONTROL_PLANE_AGENT_API_KEY: "fixture" });
      await expect(deps.readExclusiveState({ target: {}, role: "web" })).rejects.toThrow("AZURE_TARGET_INVALID");
      const controller = new AbortController(); controller.abort();
      await expect(deps.readExclusiveState({ target, role: "web", signal: controller.signal })).rejects.toThrow("AZURE_ARM_PACING_ABORTED");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally { fetchSpy.mockRestore(); }
  });
});

describe("guided Selfserve promotion from a frozen plan", () => {
  const images = {
    web_digest: digests.nextWeb, worker_digest: digests.nextWorker, baseline_web_digest: digests.web,
    recovery_web_digest: digests.web, recovery_worker_digest: digests.worker,
  };
  const env = {
    GITHUB_SHA: nextSha, GITHUB_RUN_ID: "123",
    READINESS: JSON.stringify({ baseline_sha: baseSha, baseline_version: "release-1", recovery_sha: recoverySha }),
    PROVEN_IMAGES: JSON.stringify(images), RELEASE_INPUT_REASON: input.reason,
    INVENTORY_REF: inventoryRef, INVENTORY_HASH: inventorySha256, INVENTORY_EXPIRY: "2030-01-01T00:00:00Z",
    MANAGED_AZURE_ACR_NAME: input.acrName, MANAGED_AZURE_ACR_RESOURCE_GROUP: input.acrResourceGroup,
  };
  const clock = () => Date.parse("2026-01-01");
  const fixture = () => dependencies({ selfserve: true, activationPolicy: "EXCLUSIVE" }).deps;

  it("identifies a rejected diagnostic read without leaking its response, redispatching or finalizing", async () => {
    const { plan } = await guidedTransaction(env, false, fixture(), clock);
    const live = fixture();
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ result: { content: [{ type: "text", text: JSON.stringify({ status: "COMPLETED", workspaceId: deploymentId }) }] } }))
      .mockResolvedValueOnce(Response.json({ error: { code: "REMOTE_SUPPORT_TIMEOUT", message: "private response" } }, { status: 504 }));
    try {
      live.authPreflight.mockResolvedValue({ ok: true, workspaceId: deploymentId });
      live.acceptanceProbe = runtimeDependencies({ CONTROL_PLANE_URL: "https://ops.example", CONTROL_PLANE_AGENT_API_KEY: "private-token" }).acceptanceProbe;
      await expect(guidedTransaction({ ...env, APPROVED_PLAN: plan }, true, live, clock)).rejects.toThrow(
        /^RECOVERY_REQUIRED\. Stop all writers and inspect the retained V3 recovery record\. Ops rejected auth_status \(HTTP 504, REMOTE_SUPPORT_TIMEOUT\)\.$/);
      expect(fetchSpy.mock.calls.map(([, init]) => JSON.parse(init.body).params.name))
        .toEqual(["dispatch_managed_release_diagnostic", "read_managed_release_auth"]);
      expect(live.lease).toHaveBeenCalledWith("mark_recovery", expect.objectContaining({ stage: "FENCING", code: "MANAGED_RELEASE_CONTROL_PLANE_REJECTED" }));
      expect(live.lease).not.toHaveBeenCalledWith("finalize_success", expect.anything());
    } finally { fetchSpy.mockRestore(); }
  });

  it("previews with no writes and executes exactly the approved release once", async () => {
    const dry = fixture();
    const { plan, result } = await guidedTransaction(env, false, dry, clock);
    expect(result.status).toBe("DRY_RUN_READY");
    expect(dry.lease.mock.calls.map(([op]) => op)).toEqual(["preflight"]);
    expect(dry.importRole).not.toHaveBeenCalled();
    const live = fixture();
    const out = await guidedTransaction({ ...env, APPROVED_PLAN: plan }, true, live, clock);
    expect(out.result.status).toBe("SUCCEEDED");
    expect(live.lease.mock.calls.filter(([op]) => op === "acquire")).toHaveLength(1);
    expect(live.acceptanceProbe).toHaveBeenCalledOnce();
    expect(live.observeNewRelease).toHaveBeenCalledOnce();
  });

  it.each(["web_digest", "worker_digest", "recovery_web_digest", "recovery_worker_digest", "baseline_web_digest"])(
    "refuses drift of %s before a lease or provider write", async (key) => {
      const deps = fixture();
      const next = { ...images, [key]: "sha256:" + "f".repeat(64) };
      await expect(guidedTransaction({ ...env, PROVEN_IMAGES: JSON.stringify(next) }, false, deps, clock)).rejects.toThrow(/changed/);
      expect(deps.lease.mock.calls.map(([op]) => op)).toEqual(["preflight"]);
      expect(deps.importRole).not.toHaveBeenCalled();
    });

  it("rejects missing or expired inventory evidence, missing worker and a changed run", async () => {
    const { plan } = await guidedTransaction(env, false, fixture(), clock);
    for (const change of [
      { INVENTORY_EXPIRY: "invalid" }, { INVENTORY_EXPIRY: "2024-01-01" }, { INVENTORY_HASH: "" },
      { GITHUB_RUN_ID: "124" }, { APPROVED_PLAN: "" }, { RELEASE_INPUT_REASON: "Changed purpose" },
      { PROVEN_IMAGES: JSON.stringify({ ...images, worker_digest: "" }) },
    ]) {
      const deps = fixture();
      await expect(guidedTransaction({ ...env, APPROVED_PLAN: plan, ...change }, true, deps, clock)).rejects.toThrow();
      expect(deps.lease.mock.calls.some(([op]) => op === "acquire")).toBe(false);
      expect(deps.patchTemplate).not.toHaveBeenCalled();
    }
  });
});
