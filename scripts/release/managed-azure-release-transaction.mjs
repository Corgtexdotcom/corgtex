import { isSelfserveReleaseHost, SELFSERVE_RELEASE_HOST_ID, SELFSERVE_RELEASE_ORIGIN, SELFSERVE_RELEASE_PROFILE } from "./managed-azure-selfserve-profile.mjs";
import { createManagedAzureExclusiveActivation, snapshotManagedAzureExclusiveActivation } from "./managed-azure-exclusive-activation.mjs";
import { selfserveBaselineBinding } from "./managed-azure-selfserve-baseline.mjs";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { assertHotfixResolvedImages } from "./selfserve-hotfix-gate.mjs";
import { spawn as nodeSpawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  canonicalizeManagedAzureImportRequestV1,
  canonicalizeManagedAzureReleaseIntentV1,
  compareManagedAzureDestinationDigestV1,
} from "./azure-release-managed-target.mjs";
import { createManagedAzurePacedContainerAppTransport } from "./managed-azure-arm-pacing.mjs";
import { createManagedAzureArmImportTransport } from "./managed-azure-arm-import-transport.mjs";
import {
  ManagedAzureContainerAppError,
  assertManagedAzureTemplateDelta,
  buildManagedAzureReleaseTemplate,
  managedAzureRevisionSuffix,
  managedAzureTemplateDigest,
} from "./managed-azure-container-app-transport.mjs";
import { ManagedAzureRecoveryIntentError, buildManagedAzureRecoveryIntent, runManagedAzureRecoveryIntent, assertRecoveryIntentName } from "./managed-azure-recovery-intent.mjs";
import { createManagedAzureProviderObservation } from "./managed-azure-provider-runtime.mjs";
import { createManagedAzureSourceManifestResolver } from "./managed-azure-source-manifest-resolver.mjs";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const ROLES = Object.freeze(["web", "worker"]);
const WORKLOAD_CLASSES = Object.freeze(["ACTIVE_CLIENT_PRIMARY", "ACTIVE_CLIENT_CANARY"]);

class ManagedAzureReleaseError extends Error {
  constructor(code) {
    super(code);
    this.name = "ManagedAzureReleaseError";
    this.code = code;
  }
}

// FENCING covers several different requests. Keep only public identifiers.
// Never copy the request, response or server's message into release evidence.
const opsOperations = new Set([
  "get_managed_release_inventory", "reconcile_managed_azure_target", "dispatch_managed_release_diagnostic",
  "auth_preflight", "auth_status", "preflight", "acquire", "get_target", "record_rollback", "begin",
  "abort", "heartbeat", "heartbeat_recovery", "mark_recovery", "get_recovery", "record_recovery_intent",
  "finalize_success", "finalize_rollback", "finalize_compatible_recovery",
]);
const opsCodes = new Set([
  "CONTROL_PLANE_SCOPE_REQUIRED", "CONTROL_PLANE_WRITE_ACCESS_REQUIRED", "MANAGED_RELEASE_INVALID_INPUT",
  "MANAGED_RELEASE_INVENTORY_REJECTED", "MANAGED_RELEASE_ACCOUNT_AUTHORITY_REQUIRED", "MANAGED_RELEASE_TARGET_CONFIG_CONFLICT",
  "MANAGED_RELEASE_TARGET_INELIGIBLE", "MANAGED_RELEASE_TARGET_OVERLAP", "MANAGED_RELEASE_BASELINE_CONFLICT",
  "MANAGED_RELEASE_LEASE_EXPIRED", "MANAGED_RELEASE_LEASE_CONFLICT", "MANAGED_RELEASE_LEASE_STATE_CONFLICT",
  "MANAGED_RELEASE_FORWARD_NOT_ALLOWED", "MANAGED_RELEASE_PROVENANCE_CONFLICT", "MANAGED_RELEASE_RECOVERY_REQUIRED",
  "MANAGED_RELEASE_AUTH_SCOPE_REQUIRED", "MANAGED_RELEASE_DIAGNOSTIC_CONFLICT", "REMOTE_SUPPORT_OPERATION_FAILED",
  "REMOTE_SUPPORT_ERROR", "REMOTE_SUPPORT_TIMEOUT", "SERVICE_UNAVAILABLE", "INTERNAL_ERROR",
]);

function opsRejection(name, args, status, code) {
  const operation = name === "managed_release_lease" ? args.operation
    : name === "read_managed_release_auth" ? `auth_${args.mode}` : name;
  const error = new ManagedAzureReleaseError("MANAGED_RELEASE_CONTROL_PLANE_REJECTED");
  error.ops = Object.freeze({
    operation: opsOperations.has(operation) ? operation : "unknown",
    ...(Number.isInteger(status) && status >= 100 && status <= 599 ? { httpStatus: status } : {}),
    code: opsCodes.has(code) ? code : "UNKNOWN",
  });
  return error;
}

export function managedAzureFailureDetail(error) {
  const result = { failureClass: "UNCLASSIFIED" };
  if (error instanceof ManagedAzureContainerAppError) result.failureClass = "AZURE_TRANSPORT";
  else if (error instanceof ManagedAzureReleaseError) result.failureClass = "RELEASE_CONTRACT";
  else if (error?.name === "TimeoutError") result.failureClass = "TIMEOUT";
  else if (error?.name === "AbortError") result.failureClass = "ABORTED";
  else if (error instanceof TypeError) result.failureClass = "TYPE_ERROR";
  if ((error instanceof ManagedAzureContainerAppError || error instanceof ManagedAzureReleaseError)
    && /^[A-Z][A-Z0-9_]{1,127}$/.test(error.code)) result.failureCode = error.code;
  if (error instanceof ManagedAzureReleaseError && error.ops) result.ops = error.ops;
  if (error instanceof ManagedAzureContainerAppError && ["ACCESS_TOKEN", "FETCH"].includes(error.requestStage)
    && Number.isInteger(error.requestAttempts) && error.requestAttempts >= 0 && error.requestAttempts <= 3
    && typeof error.requestDeadlineExceeded === "boolean") {
    result.requestStage = error.requestStage;
    result.requestAttempts = error.requestAttempts;
    result.requestDeadlineExceeded = error.requestDeadlineExceeded;
  }
  return result;
}

function fail(code) { throw new ManagedAzureReleaseError(code); }
function same(left, right) { return JSON.stringify(left) === JSON.stringify(right); }
function releaseTargetWithAcrGroup(target, acrResourceGroup) { return Object.freeze({ ...target, acrResourceGroup }); }
function failureMessage(error) { return typeof error?.message === "string" ? error.message : ""; }
function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}
function diagnosticOperationId(leaseId, gitSha, purpose) {
  const value = createHash("sha256").update(`${purpose}:${leaseId}:${gitSha}`).digest("hex").slice(0, 32).split("");
  value[12] = "5";
  value[16] = (8 + (Number.parseInt(value[16], 16) % 4)).toString(16);
  const hex = value.join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
function preflightProjection(preflight) {
  return Object.freeze({
    deploymentId: preflight.deploymentId,
    ...(preflight.writeIntentProtocolVersion === undefined ? {} : { writeIntentProtocolVersion: preflight.writeIntentProtocolVersion }),
    ...(preflight.protectedReleaseProfile === undefined ? {} : { protectedReleaseProfile: preflight.protectedReleaseProfile, targetDigest: preflight.targetDigest }),
    ...(preflight.deployment ? { deployment: preflight.deployment } : {}),
    authorityDigest: preflight.authorityDigest,
    origin: preflight.origin,
    release: {
      baselineImageTag: preflight.release?.baselineImageTag,
      baselineVersion: preflight.release?.baselineVersion ?? null,
    },
    target: {
      subscriptionId: preflight.target?.subscriptionId,
      resourceGroup: preflight.target?.resourceGroup,
      acrName: preflight.target?.acrName,
      acrServer: preflight.target?.acrServer,
      webAppName: preflight.target?.webAppName,
      workerAppName: preflight.target?.workerAppName,
    },
  });
}
function preflightDigest(preflight) {
  return `sha256:${createHash("sha256").update(canonicalJson(preflightProjection(preflight))).digest("hex")}`;
}

function failReleaseResolution(error) {
  if (error instanceof ManagedAzureReleaseError) throw error;
  const message = failureMessage(error);
  if (message === "MANAGED_AZURE_SOURCE_MANIFEST_RESOLUTION_FAILED") fail("MANAGED_RELEASE_SOURCE_MANIFEST_FAILED");
  if (message === "MANAGED_AZURE_PROVIDER_OBSERVATION_FAILED") fail("MANAGED_RELEASE_PROVIDER_OBSERVATION_FAILED");
  fail("MANAGED_RELEASE_IMAGE_PREFLIGHT_FAILED");
}

async function readBaselineApp(deps, target, role, release, originalBaseline) {
  try {
    return await deps.readApp({ target, role, release, originalBaseline });
  } catch (error) {
    if (error instanceof ManagedAzureContainerAppError) fail(`MANAGED_RELEASE_BASELINE_${role.toUpperCase()}_${error.code}`);
    fail(`MANAGED_RELEASE_BASELINE_${role.toUpperCase()}_READ_FAILED`);
  }
}

function canonicalInput(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("MANAGED_RELEASE_INPUT_INVALID");
  const keys = ["inventoryRef", "inventorySha256", "deploymentId", "workloadClass", "releaseSha", "releaseVersion", "reason", "execute", "acrName", "acrResourceGroup"];
  if (Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))) fail("MANAGED_RELEASE_INPUT_INVALID");
  if (!UUID.test(value.inventoryRef) || !SHA256.test(value.inventorySha256) || !UUID.test(value.deploymentId)
    || !WORKLOAD_CLASSES.includes(value.workloadClass)
    || !SHA.test(value.releaseSha) || typeof value.releaseVersion !== "string"
    || !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(value.releaseVersion)
    || typeof value.reason !== "string" || value.reason.trim().length < 8 || value.reason.length > 256
    || typeof value.execute !== "boolean" || !/^[a-z0-9]{5,50}$/.test(value.acrName)
    || !/^[A-Za-z0-9][A-Za-z0-9_.()-]{0,89}$/.test(value.acrResourceGroup) || value.acrResourceGroup.endsWith(".")) fail("MANAGED_RELEASE_INPUT_INVALID");
  return Object.freeze({ ...value, reason: value.reason.trim(), acrServer: `${value.acrName}.azurecr.io` });
}

function releaseIdentity(imageTag, version) {
  if (!/^sha-[0-9a-f]{40}$/.test(imageTag) || typeof version !== "string") fail("MANAGED_RELEASE_BASELINE_INVALID");
  return Object.freeze({ gitSha: imageTag.slice(4), imageTag, version });
}

async function verifyImportedRole(deps, rolePlan) {
  try {
    return await deps.verifyImport(rolePlan);
  } catch {
    return { terminal: false, succeeded: false, ambiguous: true, code: "IMPORT_READBACK_AMBIGUOUS" };
  }
}

function confirmedImportReadbackResult(verified) {
  if (verified.succeeded) return verified;
  if (verified.code === "IMPORT_READBACK_ABSENT") return { terminal: true, succeeded: false, ambiguous: false, code: "IMPORT_DIGEST_MISMATCH" };
  return verified;
}

function leaseArgs(handle, extra = {}) {
  return { deploymentId: handle.deploymentId, leaseId: handle.leaseId, capability: handle.capability, fence: handle.fence, ...extra };
}

function compatibleRecoveryTerminal(status, input, handle, evidence, approvalDigest) {
  return status?.status === "RECOVERED_COMPATIBLE"
    && status.terminal === true
    && status.deploymentId === input.deploymentId
    && status.leaseId === handle.leaseId
    && status.fence === handle.fence
    && status.originatingLeaseId === handle.leaseId
    && status.originatingFence === handle.fence
    && status.releaseImageTag === evidence.imageTag
    && status.releaseVersion === evidence.releaseVersion
    && status.webDigest === evidence.webDigest
    && status.workerDigest === evidence.workerDigest
    && status.approvalDigest === approvalDigest
    && status.acceptanceEvidenceDigest === evidence.acceptanceEvidenceDigest;
}

function safeResult(input, inventory, status, detail = {}) {
  return Object.freeze({
    status,
    deploymentId: input.deploymentId,
    workloadClass: input.workloadClass,
    inventoryRef: input.inventoryRef,
    inventorySha256: input.inventorySha256,
    inventoryCanonicalDigest: inventory.evaluation.canonicalDigest,
    releaseSha: input.releaseSha,
    releaseImageTag: `sha-${input.releaseSha}`,
    executionAllowed: input.workloadClass === "ACTIVE_CLIENT_PRIMARY",
    ...detail,
  });
}

export function managedAzureCliResultAccepted(result, execute) {
  return result?.status === "ALREADY_CURRENT" || (execute ? result?.status === "SUCCEEDED" : result?.status === "DRY_RUN_READY");
}

export function writeManagedAzureCliResult(result, execute, writers = { stdout: process.stdout, stderr: process.stderr }) {
  writers.stdout.write(`${JSON.stringify(result)}\n`);
  if (managedAzureCliResultAccepted(result, execute)) return 0;
  writers.stderr.write(`${result.status}${result.code ? `:${result.code}` : ""}\n`);
  return 1;
}

function verifyInventoryResponse(inventory, input) {
  if (inventory?.inventoryRef !== input.inventoryRef || inventory.sha256 !== input.inventorySha256
    || typeof inventory.bytesBase64 !== "string"
    || inventory.evaluation?.workloadClass !== input.workloadClass
    || !/^sha256:[0-9a-f]{64}$/.test(inventory.evaluation?.canonicalDigest)
    || !/^sha256:[0-9a-f]{64}$/.test(inventory.evaluation?.preflightDigest)) fail("MANAGED_RELEASE_INVENTORY_INVALID");
  let bytes;
  try { bytes = Buffer.from(inventory.bytesBase64, "base64"); } catch { fail("MANAGED_RELEASE_INVENTORY_INVALID"); }
  if (bytes.length === 0 || bytes.length > 96_000 || bytes.toString("base64") !== inventory.bytesBase64
    || createHash("sha256").update(bytes).digest("hex") !== input.inventorySha256) fail("MANAGED_RELEASE_INVENTORY_INVALID");
  return inventory;
}

export function managedAzureHealthReady(body, release) {
  return body?.status === "ok"
    && body.service === "web"
    && body.database === "up"
    && body.schema === "ready"
    && body.app === "corgtex"
    && body.release?.gitSha === release.gitSha
    && body.release?.imageTag === release.imageTag
    && body.release?.version === release.version;
}

export async function runManagedAzureReleaseTransaction(rawInput, dependencies) {
  const input = canonicalInput(rawInput);
  let deps = dependencies;
  const originalDeps = dependencies;
  let exclusive = null;
  if (input.execute && input.workloadClass === "ACTIVE_CLIENT_CANARY") fail("MANAGED_RELEASE_EXECUTION_NOT_ALLOWED");
  const inventory = verifyInventoryResponse(await deps.loadInventory(input), input);
  const preflight = await deps.lease("preflight", { deploymentId: input.deploymentId, workloadClass: input.workloadClass, acrName: input.acrName, acrServer: input.acrServer });
  if (preflight.deploymentId !== input.deploymentId || preflight.target?.acrName !== input.acrName || preflight.target?.acrServer !== input.acrServer) fail("MANAGED_RELEASE_TARGET_INVALID");
  if (inventory.evaluation.preflightDigest !== preflightDigest(preflight)) fail("MANAGED_RELEASE_TARGET_INVALID");
  if (!SHA256.test(preflight.authorityDigest) || preflight.deployment?.deploymentId !== input.deploymentId
    || preflight.deployment?.workloadClass !== input.workloadClass
    || !["HOSTED_DEDICATED", "REMOTE_MANAGED"].includes(preflight.deployment?.deploymentKind)) fail("MANAGED_RELEASE_TARGET_INVALID");
  const selfserve = isSelfserveReleaseHost(input.deploymentId, preflight.origin);
  if (selfserve && (input.deploymentId !== SELFSERVE_RELEASE_HOST_ID || preflight.origin !== SELFSERVE_RELEASE_ORIGIN
    || preflight.deployment.deploymentKind !== "REMOTE_MANAGED" || input.workloadClass !== "ACTIVE_CLIENT_PRIMARY"
    || preflight.protectedReleaseProfile !== SELFSERVE_RELEASE_PROFILE || !SHA256.test(preflight.targetDigest))) {
    fail("SELFSERVE_PROTECTED_RELEASE_PROTOCOL_REQUIRED");
  }
  const protectedRelease = input.workloadClass === "ACTIVE_CLIENT_PRIMARY"
    && (preflight.deployment.deploymentKind === "HOSTED_DEDICATED" || selfserve);
  if (protectedRelease && ![1, 2, 3].includes(preflight.writeIntentProtocolVersion)) fail("RECOVERY_INTENT_PROTOCOL_UNAVAILABLE");
  // Legacy servers can retain only fixed 35-character v1 suffixes. Prove both
  // prospective names before readiness, reservation, or any writer drain.
  if (protectedRelease && preflight.writeIntentProtocolVersion !== 3
    && [preflight.target.webAppName, preflight.target.workerAppName].some(name => name.length + 37 > 54)) {
    fail("RECOVERY_INTENT_PROTOCOL_UNAVAILABLE");
  }
  const configured = protectedRelease
    ? await deps.targetConfig({ deploymentId: input.deploymentId, execute: false, reason: input.reason })
    : { status: "RECONCILIATION_READY", effects: 0, target: { acrName: input.acrName, acrResourceGroup: input.acrResourceGroup, activationPolicy: "STANDARD" } };
  if (configured?.status !== "RECONCILIATION_READY" || configured.effects !== 0 || configured.target?.acrName !== input.acrName
    || configured.target?.acrResourceGroup !== input.acrResourceGroup || !["STANDARD", "EXCLUSIVE"].includes(configured.target?.activationPolicy)
    || (protectedRelease && !SHA256.test(configured.targetDigest))) fail("MANAGED_RELEASE_TARGET_INVALID");
  if (selfserve && (configured.target.activationPolicy !== "EXCLUSIVE" || configured.targetDigest !== preflight.targetDigest)) {
    fail("SELFSERVE_PROTECTED_RELEASE_PROTOCOL_REQUIRED");
  }
  const baselineRelease = releaseIdentity(preflight.release?.baselineImageTag, preflight.release?.baselineVersion);
  const nextRelease = Object.freeze({ gitSha: input.releaseSha, imageTag: `sha-${input.releaseSha}`, version: input.releaseVersion });
  let releasePlan;
  try {
    releasePlan = await deps.resolveRelease({ deploymentId: input.deploymentId,
      target: releaseTargetWithAcrGroup(preflight.target, input.acrResourceGroup), gitSha: input.releaseSha, workloadClass: input.workloadClass, deployment: preflight.deployment });
  } catch (error) {
    failReleaseResolution(error);
  }
  if (!releasePlan || ROLES.some((role) => !/^sha256:[0-9a-f]{64}$/.test(releasePlan.roles?.[role]?.digest)
    || !["MATCH", "ABSENT"].includes(releasePlan.roles?.[role]?.destinationState))) fail("MANAGED_RELEASE_IMAGE_PREFLIGHT_FAILED");
  const recoveryConfig = configured.target.recovery;
  const releaseApproval = configured.target.releaseApproval;
  if (protectedRelease && (!releaseApproval || releaseApproval.gitSha !== input.releaseSha
    || !SHA256.test(releaseApproval.schemaApprovalDigest))) fail("MANAGED_RELEASE_SCHEMA_APPROVAL_REQUIRED");
  if (protectedRelease && (!recoveryConfig || !SHA.test(recoveryConfig.gitSha) || typeof recoveryConfig.releaseVersion !== "string"
    || !SHA256.test(recoveryConfig.schemaCompatibilityApprovalDigest) || recoveryConfig.gitSha === input.releaseSha)) fail("MANAGED_RELEASE_RECOVERY_PREFLIGHT_FAILED");
  const recoveryRelease = protectedRelease
    ? Object.freeze({ gitSha: recoveryConfig.gitSha, imageTag: `sha-${recoveryConfig.gitSha}`, version: recoveryConfig.releaseVersion }) : nextRelease;
  let recoveryPlan = releasePlan;
  try {
    if (protectedRelease) recoveryPlan = await deps.resolveRelease({ deploymentId: input.deploymentId,
      target: releaseTargetWithAcrGroup(preflight.target, input.acrResourceGroup), gitSha: recoveryRelease.gitSha,
      workloadClass: input.workloadClass, deployment: preflight.deployment });
  } catch { fail("MANAGED_RELEASE_RECOVERY_PREFLIGHT_FAILED"); }
  if (protectedRelease && (!recoveryPlan || ROLES.some((role) => !/^sha256:[0-9a-f]{64}$/.test(recoveryPlan.roles?.[role]?.digest)
    || !["MATCH", "ABSENT"].includes(recoveryPlan.roles?.[role]?.destinationState)))) fail("MANAGED_RELEASE_RECOVERY_PREFLIGHT_FAILED");

  const originalBaseline = (role) => selfserveBaselineBinding(preflight, baselineRelease, configured.target.activationPolicy, role);
  const baselines = {};
  for (const role of ROLES) baselines[role] = await readBaselineApp(deps, preflight.target, role, baselineRelease, originalBaseline(role));
  const previous = {
    releaseVersion: baselineRelease.version,
    web: { containerName: baselines.web.containerName, image: baselines.web.image, readyRevision: baselines.web.revisionName, templateDigest: baselines.web.templateDigest },
    worker: { containerName: baselines.worker.containerName, image: baselines.worker.image, readyRevision: baselines.worker.revisionName, templateDigest: baselines.worker.templateDigest },
  };
  if (ROLES.some(role => baselines[role].template.containers[0].image !== baselines[role].image)
    && ROLES.some(role => !selfserveBaselineBinding(preflight, baselineRelease, configured.target.activationPolicy, role, previous[role]))) {
    fail("MANAGED_RELEASE_LEGACY_BASELINE_PAIR_DRIFT");
  }
  const exclusiveActivation = protectedRelease && configured.target.activationPolicy === "EXCLUSIVE"
    ? await snapshotManagedAzureExclusiveActivation(deps, preflight.target, baselines) : null;
  if (exclusiveActivation && ![2, 3].includes(preflight.writeIntentProtocolVersion)) fail("EXCLUSIVE_ACTIVATION_PROTOCOL_UNAVAILABLE");
  const rollback = protectedRelease ? {
    schemaVersion: exclusiveActivation ? 3 : 2,
    ...(exclusiveActivation ? { exclusiveActivation } : {}),
    target: preflight.target,
    previous,
    incoming: { webDigest: releasePlan.roles.web.digest, workerDigest: releasePlan.roles.worker.digest,
      schemaApprovalDigest: `sha256:${releaseApproval.schemaApprovalDigest}` },
    compatibleRecovery: { gitSha: recoveryRelease.gitSha, imageTag: recoveryRelease.imageTag, releaseVersion: recoveryRelease.version,
      web: { image: recoveryPlan.roles.web.image, digest: recoveryPlan.roles.web.digest },
      worker: { image: recoveryPlan.roles.worker.image, digest: recoveryPlan.roles.worker.digest },
      schemaCompatibilityApprovalDigest: `sha256:${recoveryConfig.schemaCompatibilityApprovalDigest}`,
      acceptancePolicy: "AUTHENTICATED_WEB_AND_WORKER_IDENTITY_SCHEMA_V1", activationPolicy: configured.target.activationPolicy },
  } : { schemaVersion: 1, target: preflight.target, previous,
    incoming: { webDigest: releasePlan.roles.web.digest, workerDigest: releasePlan.roles.worker.digest } };
  // The guided path binds the exact previewed snapshot before any effect,
  // including the authenticated diagnostic for an already-serving release.
  await deps.verifyPlan?.({ rollback, baselineRelease, targetDigest: configured.targetDigest });
  const baselineHealth = await deps.healthProbe({ origin: preflight.origin, release: baselineRelease });
  if (!baselineHealth.ok) fail("MANAGED_RELEASE_BASELINE_HEALTH_FAILED");
  if (protectedRelease) await deps.authPreflight({ deploymentId: input.deploymentId, reason: input.reason, release: baselineRelease });
  if (baselineRelease.imageTag === nextRelease.imageTag) {
    if (baselineRelease.version !== nextRelease.version
      || ROLES.some((role) => baselines[role].imageDigest !== releasePlan.roles[role].digest)) fail("MANAGED_RELEASE_ALREADY_CURRENT_DRIFT");
    if (!protectedRelease || !input.execute) return safeResult(input, inventory, "ALREADY_CURRENT", { effects: 0 });
    const operationId = diagnosticOperationId(input.inventoryRef, nextRelease.gitSha, "already-current");
    const noProgress = async () => {};
    const acceptance = await deps.acceptanceProbe({ deploymentId: input.deploymentId, origin: preflight.origin,
      operationId, release: nextRelease, reason: input.reason, onProgress: noProgress });
    if (!acceptance?.accepted || acceptance.webGitSha !== input.releaseSha || acceptance.receipt?.workerGitSha !== input.releaseSha
      || acceptance.receipt?.operationId !== operationId) fail("MANAGED_RELEASE_ALREADY_CURRENT_DIAGNOSTIC_FAILED");
    const observed = await deps.observeNewRelease({ deploymentId: input.deploymentId, target: preflight.target, origin: preflight.origin,
      release: nextRelease, imageDigests: { web: releasePlan.roles.web.digest, worker: releasePlan.roles.worker.digest },
      durationMs: 15 * 60_000, onProgress: noProgress });
    if (!observed?.verified) fail("MANAGED_RELEASE_ALREADY_CURRENT_OBSERVATION_FAILED");
    const acceptanceEvidenceDigest = `sha256:${createHash("sha256").update(canonicalJson({ baselineHealth, acceptance, observed,
      webDigest: releasePlan.roles.web.digest, workerDigest: releasePlan.roles.worker.digest })).digest("hex")}`;
    return safeResult(input, inventory, "ALREADY_CURRENT", { effects: 1, providerEffects: 0,
      verificationEffect: "AUTHENTICATED_DIAGNOSTIC_AND_OBSERVATION", acceptanceEvidenceDigest });
  }
  if (!input.execute) {
    return safeResult(input, inventory, "DRY_RUN_READY", {
      effects: 0,
      ...(protectedRelease ? { schemaApprovalDigest: `sha256:${releaseApproval.schemaApprovalDigest}` } : {}),
      importsRequired: ROLES.filter((role) => releasePlan.roles[role].destinationState === "ABSENT"),
      ...(protectedRelease ? { recoveryImportsRequired: ROLES.filter((role) => recoveryPlan.roles[role].destinationState === "ABSENT") } : {}),
    });
  }

  let handle;
  let mutationBegun = false;
  let exclusiveDrainStarted = false;
  let firstForwardPatchAttempted = false;
  const forwardTemplates = {};
  const heartbeat = () => deps.lease("heartbeat", leaseArgs(handle, { reason: input.reason }));
  const recoveryHeartbeat = () => deps.lease("heartbeat_recovery", leaseArgs(handle, { reason: input.reason }));
  const markRecovery = async (stage, code, detail = {}) => {
    if (handle) {
      try {
        await deps.lease("mark_recovery", leaseArgs(handle, { stage, code, reason: input.reason }));
      } catch {
        return safeResult(input, inventory, "RECOVERY_REQUIRED", {
          phase: "FENCING",
          code: "RECOVERY_RECORDING_FAILED",
          originatingPhase: stage,
          originatingCode: code,
          ...detail,
        });
      }
    }
    return safeResult(input, inventory, "RECOVERY_REQUIRED", { phase: stage, code, ...detail });
  };

  const classifyRole = async (role, forwardTemplate) => {
    try {
      const state = await deps.readApp({ target: preflight.target, role, release: baselineRelease, originalBaseline: originalBaseline(role), imageDigest: baselines[role].imageDigest, ambiguous: true });
      if (state.templateDigest === baselines[role].templateDigest) return { kind: "BASELINE", state };
    } catch { /* Try the transaction-owned revision next. */ }
    try {
      const state = await deps.readApp({ target: preflight.target, role, release: nextRelease, imageDigest: releasePlan.roles[role].digest, ambiguous: true });
      if (state.templateDigest === deps.templateDigest(forwardTemplate)) return { kind: "FORWARD", state };
    } catch { /* Unknown state is retained for recovery. */ }
    return { kind: "UNKNOWN", state: null };
  };

  let originatingFailure = null;
  const compensate = async (stage, code, forwardTemplates, detail = {}) => {
    originatingFailure = { originatingPhase: stage, originatingCode: code };
    const classified = {};
    for (const role of ROLES) classified[role] = await classifyRole(role, forwardTemplates[role]);
    if (ROLES.some((role) => classified[role].kind === "UNKNOWN")) return markRecovery(stage, code, detail);
    await recoveryHeartbeat();
    if (!protectedRelease) {
      for (const role of ["worker", "web"]) {
        if (classified[role].kind !== "FORWARD") continue;
        const suffix = managedAzureRevisionSuffix({ leaseId: handle.leaseId, fence: handle.fence, role, phase: "rollback" });
        const template = buildManagedAzureReleaseTemplate({ baseline: classified[role].state, role, image: baselines[role].image,
          release: baselineRelease, revisionSuffix: suffix });
        assertManagedAzureTemplateDelta(classified[role].state, template,
          { role, image: baselines[role].image, release: baselineRelease, revisionSuffix: suffix });
        const patched = await deps.patchTemplate({ target: preflight.target, role, location: classified[role].state.location,
          template, onProgress: recoveryHeartbeat });
        const rollbackDetail = patched.providerCode ? { providerCode: patched.providerCode } : detail;
        if (!patched.terminal || !patched.succeeded) return markRecovery("ROLLBACK", patched.code ?? code, rollbackDetail);
        await recoveryHeartbeat();
        try {
          await deps.waitForState({ target: preflight.target, role, release: baselineRelease,
            imageDigest: baselines[role].imageDigest, expectedTemplate: template, onProgress: recoveryHeartbeat });
        } catch { return markRecovery("ROLLBACK", "ROLLBACK_READBACK_AMBIGUOUS", rollbackDetail); }
        await recoveryHeartbeat();
      }
      await deps.lease("finalize_rollback", leaseArgs(handle, { reason: input.reason }));
      return safeResult(input, inventory, "ROLLED_BACK", { phase: stage, code, ...detail });
    }
    if (exclusiveActivation) {
      exclusive = createManagedAzureExclusiveActivation(originalDeps, { target: preflight.target, ownership: exclusiveActivation,
        knownRevisions: Object.fromEntries(ROLES.map((role) => [role, [baselines[role].revisionName, classified[role].state.revisionName]])),
        onProgress: recoveryHeartbeat });
      deps = exclusive.deps;
      await exclusive.enter();
    }
    const recoveryTemplates = {};
    for (const role of ["web", "worker"]) {
      const current = classified[role].state;
      if (!current) return markRecovery("ROLLBACK", "COMPATIBLE_RECOVERY_STATE_AMBIGUOUS", detail);
      try {
        const plan = buildManagedAzureRecoveryIntent({ originatingLease: handle, target: preflight.target, role,
          predecessor: current, release: recoveryRelease, image: recoveryPlan.roles[role].image,
          imageDigest: recoveryPlan.roles[role].digest, protocolVersion: preflight.writeIntentProtocolVersion === 3 ? 2 : 1 });
        recoveryTemplates[role] = plan.template;
        await runManagedAzureRecoveryIntent(deps, { handle, reason: input.reason, target: preflight.target,
          release: recoveryRelease, ...plan, location: current.location });
        if (role === "web") {
          const health = await deps.healthProbe({ origin: preflight.origin, release: recoveryRelease });
          if (!health.ok) return markRecovery("OBSERVATION", "COMPATIBLE_RECOVERY_HEALTH_FAILED", detail);
        }
      } catch (error) {
        if (error instanceof ManagedAzureRecoveryIntentError) return markRecovery("READBACK", error.code, error.detail);
        return markRecovery("ROLLBACK", "COMPATIBLE_RECOVERY_STATE_AMBIGUOUS", detail);
      }
    }
    for (const role of ROLES) {
      const current = await deps.readApp({ target: preflight.target, role, release: recoveryRelease,
        imageDigest: recoveryPlan.roles[role].digest, protocolVersion: preflight.writeIntentProtocolVersion === 3 ? 2 : 1 });
      if (current.templateDigest !== managedAzureTemplateDigest(recoveryTemplates[role])) {
        return markRecovery("READBACK", "RECOVERY_INTENT_FINAL_READBACK_DRIFT", detail);
      }
    }
    if (exclusive) await exclusive.finish(Object.fromEntries(ROLES.map((role) => [role,
      `${role === "web" ? preflight.target.webAppName : preflight.target.workerAppName}--${recoveryTemplates[role].revisionSuffix}`])));
    const health = await deps.healthProbe({ origin: preflight.origin, release: recoveryRelease });
    if (!health.ok) return markRecovery("OBSERVATION", "COMPATIBLE_RECOVERY_HEALTH_FAILED", detail);
    try { await deps.authPreflight({ deploymentId: input.deploymentId, reason: input.reason, release: recoveryRelease }); }
    catch { return markRecovery("AUTH", "COMPATIBLE_RECOVERY_AUTH_FAILED", detail); }
    const operationId = diagnosticOperationId(handle.leaseId, recoveryRelease.gitSha, "compatible-recovery");
    const acceptance = await deps.acceptanceProbe({ deploymentId: input.deploymentId, origin: preflight.origin,
      operationId, release: recoveryRelease, reason: input.reason, onProgress: recoveryHeartbeat });
    if (!acceptance?.accepted || acceptance.webGitSha !== recoveryRelease.gitSha
      || acceptance.receipt?.workerGitSha !== recoveryRelease.gitSha || acceptance.receipt?.operationId !== operationId) {
      return markRecovery("DIAGNOSTIC", "COMPATIBLE_RECOVERY_DIAGNOSTIC_FAILED", detail);
    }
    const observed = await deps.observeNewRelease({ deploymentId: input.deploymentId, target: preflight.target, origin: preflight.origin,
      release: recoveryRelease, imageDigests: { web: recoveryPlan.roles.web.digest, worker: recoveryPlan.roles.worker.digest },
      durationMs: 15 * 60_000, onProgress: recoveryHeartbeat });
    if (!observed?.verified) return markRecovery("OBSERVATION", "COMPATIBLE_RECOVERY_OBSERVATION_FAILED", detail);
    if (exclusive) await exclusive.guard("Single");
    const acceptanceEvidenceDigest = `sha256:${createHash("sha256").update(canonicalJson({ health, acceptance, observed,
      webDigest: recoveryPlan.roles.web.digest, workerDigest: recoveryPlan.roles.worker.digest })).digest("hex")}`;
    const evidence = {
      gitSha: recoveryRelease.gitSha, imageTag: recoveryRelease.imageTag, releaseVersion: recoveryRelease.version,
      webDigest: recoveryPlan.roles.web.digest, workerDigest: recoveryPlan.roles.worker.digest, acceptanceEvidenceDigest,
    };
    let finalized = null;
    try {
      finalized = await deps.lease("finalize_compatible_recovery", leaseArgs(handle, { reason: input.reason, evidence }));
    } catch { /* Reconcile exactly once by readback; never replay an uncertain finalization. */ }
    if (finalized?.status !== "RECOVERED_COMPATIBLE") {
      let readback = null;
      try {
        readback = await deps.lease("get_recovery", {
          deploymentId: input.deploymentId,
          acrName: input.acrName,
          acrServer: input.acrServer,
        });
      } catch { /* Missing or uncertain terminal proof retains the fence. */ }
      const approvalDigest = `sha256:${recoveryConfig.schemaCompatibilityApprovalDigest}`;
      if (!compatibleRecoveryTerminal(readback, input, handle, evidence, approvalDigest)) {
        return safeResult(input, inventory, "RECOVERY_REQUIRED", {
          phase: "FENCING",
          code: "COMPATIBLE_RECOVERY_FINALIZE_AMBIGUOUS",
          ...detail,
        });
      }
      return safeResult(input, inventory, "RECOVERED_COMPATIBLE", {
        phase: stage,
        code,
        recoveryReleaseImageTag: recoveryRelease.imageTag,
        reconciled: true,
        ...detail,
      });
    }
    return safeResult(input, inventory, "RECOVERED_COMPATIBLE", { phase: stage, code, recoveryReleaseImageTag: recoveryRelease.imageTag, ...detail });
  };

  const restoreDrainedBaseline = async (stage, code, detail = {}) => {
    async function guardOriginals() {
      await recoveryHeartbeat();
      for (const role of ROLES) {
        const baseline = baselines[role];
        if (exclusiveActivation) {
          const state = await deps.readExclusiveState({ target: preflight.target, role, exclusiveActivation, onProgress: recoveryHeartbeat });
          if (![exclusiveActivation.originalMode, exclusiveActivation.temporaryMode].includes(state.mode)
            || state.provisioningState !== "Succeeded" || state.configurationDigest !== exclusiveActivation.configurationDigests[role]
            || state.latestRevisionName !== baseline.revisionName || state.latestReadyRevisionName !== baseline.revisionName
            || !state.revisions.some(revision => revision.revisionName === baseline.revisionName)
            || state.revisions.some(revision => revision.revisionName !== baseline.revisionName && (revision.active || revision.replicaCount !== 0))) {
            return false;
          }
        }
        if (baseline.template.containers[0].image !== baseline.image) {
          // A new activation can pull the original tag again.
          const { state } = await deps.readAppTemplate({ target: preflight.target, role, release: baselineRelease,
            originalBaseline: originalBaseline(role), imageDigest: baseline.imageDigest });
          if (state.revisionName !== baseline.revisionName || state.templateDigest !== baseline.templateDigest) return false;
        }
      }
      return true;
    }
    try {
      for (const role of ["worker", "web"]) {
        if (!await guardOriginals()) return markRecovery("FENCING", "BASELINE_REACTIVATION_DRIFT", detail);
        const result = await deps.setRevisionActive({ target: preflight.target, role, revisionName: baselines[role].revisionName,
          active: true, onProgress: recoveryHeartbeat });
        if (!result?.terminal || !result.succeeded) return markRecovery("FENCING", "BASELINE_REACTIVATION_AMBIGUOUS", detail);
      }
      if (!await guardOriginals()) return markRecovery("FENCING", "BASELINE_REACTIVATION_DRIFT", detail);
    } catch { return markRecovery("FENCING", "BASELINE_REACTIVATION_AMBIGUOUS", detail); }
    for (const role of ROLES) {
      try {
        const restored = await deps.readApp({ target: preflight.target, role, release: baselineRelease, originalBaseline: originalBaseline(role), imageDigest: baselines[role].imageDigest });
        if (restored.templateDigest !== baselines[role].templateDigest) return markRecovery("FENCING", "BASELINE_REACTIVATION_DRIFT", detail);
      } catch {
        return markRecovery("FENCING", "BASELINE_REACTIVATION_AMBIGUOUS", detail);
      }
    }
    try {
      const health = await deps.healthProbe({ origin: preflight.origin, release: baselineRelease });
      if (!health.ok) return markRecovery("FENCING", health.code ?? "BASELINE_REACTIVATION_HEALTH_FAILED", detail);
      return await compensate(stage, code, forwardTemplates, { ...detail, containment: "BASELINE_REACTIVATED" });
    } catch {
      return markRecovery("FENCING", "BASELINE_REACTIVATION_AMBIGUOUS", detail);
    }
  };

  try {
    handle = await deps.lease("acquire", {
      deploymentId: input.deploymentId,
      expectedImageTag: baselineRelease.imageTag,
      incomingImageTag: nextRelease.imageTag,
      incomingVersion: nextRelease.version,
      owner: deps.owner,
      reason: input.reason,
      ...(protectedRelease ? { expectedTargetDigest: configured.targetDigest } : {}),
    });
    const leasedTarget = await deps.lease("get_target", leaseArgs(handle, { acrName: input.acrName, acrServer: input.acrServer }));
    if (!same(leasedTarget.target, preflight.target) || !same(leasedTarget.deployment, preflight.deployment)
      || leasedTarget.authorityDigest !== preflight.authorityDigest || leasedTarget.release?.baselineImageTag !== baselineRelease.imageTag
      || (protectedRelease && leasedTarget.targetDigest !== configured.targetDigest)) {
      await deps.lease("abort", leaseArgs(handle, { reason: input.reason }));
      fail("MANAGED_RELEASE_LEASE_TARGET_DRIFT");
    }
    for (const role of ROLES) {
      const current = await deps.readApp({ target: preflight.target, role, release: baselineRelease, originalBaseline: originalBaseline(role), imageDigest: baselines[role].imageDigest });
      if (current.templateDigest !== baselines[role].templateDigest) {
        await deps.lease("abort", leaseArgs(handle, { reason: input.reason }));
        fail("MANAGED_RELEASE_BASELINE_DRIFT");
      }
    }
    if (protectedRelease) for (const role of ROLES) {
      const plan = buildManagedAzureRecoveryIntent({ originatingLease: handle,
        target: preflight.target, role, predecessor: baselines[role], release: recoveryRelease,
        image: recoveryPlan.roles[role].image, imageDigest: recoveryPlan.roles[role].digest,
        protocolVersion: preflight.writeIntentProtocolVersion === 3 ? 2 : 1 });
      assertRecoveryIntentName(plan.intent);
    }
    await deps.lease("record_rollback", leaseArgs(handle, { rollback, reason: input.reason }));
    for (const plan of protectedRelease ? [releasePlan, recoveryPlan] : [releasePlan]) for (const role of ROLES) {
      if (plan.roles[role].destinationState !== "ABSENT") continue;
      await heartbeat();
      let imported = await deps.importRole(plan.roles[role]);
      if ((!imported.terminal || !imported.succeeded) && imported.ambiguous) {
        const verified = await verifyImportedRole(deps, plan.roles[role]);
        imported = imported.confirmedProviderSuccess ? confirmedImportReadbackResult(verified) : verified;
      }
      if (!imported.terminal || !imported.succeeded) {
        const importDetail = {
          role,
          ...(Number.isInteger(imported.providerStatus) ? { providerStatus: imported.providerStatus } : {}),
          ...(imported.providerCode ? { providerCode: imported.providerCode } : {}),
        };
        if (imported.ambiguous) return markRecovery("IMPORT", imported.code ?? "IMPORT_AMBIGUOUS", importDetail);
        await deps.lease("abort", leaseArgs(handle, { reason: input.reason }));
        return safeResult(input, inventory, "REJECTED", { phase: "IMPORT", code: imported.code ?? "IMPORT_REJECTED", ...importDetail });
      }
      await heartbeat();
    }
    for (const role of ROLES) {
      const suffix = managedAzureRevisionSuffix({ leaseId: handle.leaseId, fence: handle.fence, role, phase: "forward" });
      forwardTemplates[role] = buildManagedAzureReleaseTemplate({
        baseline: baselines[role],
        role,
        image: releasePlan.roles[role].image,
        release: nextRelease,
        revisionSuffix: suffix,
        migrateWeb: protectedRelease,
      });
      assertManagedAzureTemplateDelta(baselines[role], forwardTemplates[role], { role, image: releasePlan.roles[role].image, release: nextRelease, revisionSuffix: suffix, migrateWeb: protectedRelease });
    }
    mutationBegun = true;
    await deps.lease("begin", leaseArgs(handle, { reason: input.reason }));
    if (configured.target.activationPolicy === "EXCLUSIVE") {
      await recoveryHeartbeat();
      exclusiveDrainStarted = true;
      let drained;
      if (exclusiveActivation) {
        exclusive = createManagedAzureExclusiveActivation(originalDeps, { target: preflight.target, ownership: exclusiveActivation,
          knownRevisions: Object.fromEntries(ROLES.map((role) => [role, [baselines[role].revisionName,
            `${role === "web" ? preflight.target.webAppName : preflight.target.workerAppName}--${forwardTemplates[role].revisionSuffix}`]])),
          onProgress: recoveryHeartbeat });
        deps = exclusive.deps;
        await exclusive.enter();
        drained = { terminal: true, succeeded: true };
      } else {
        drained = await deps.drainBaseline({ target: preflight.target, baselines, handle, onProgress: recoveryHeartbeat });
      }
      if (!drained?.terminal || !drained?.succeeded) return await restoreDrainedBaseline("FENCING", "BASELINE_DRAIN_AMBIGUOUS",
        { ...(drained?.code ? { providerCode: drained.providerCode ?? drained.code } : {}),
          ...(Number.isInteger(drained?.providerStatus) ? { providerStatus: drained.providerStatus } : {}) });
      await recoveryHeartbeat();
    }


    await heartbeat();
    firstForwardPatchAttempted = true;
    const webPatch = await deps.patchTemplate({ target: preflight.target, role: "web", location: baselines.web.location, template: forwardTemplates.web, onProgress: heartbeat });
    // The rollback record and mutation fence already bind this exact forward
    // write. An accepted/pending response proceeds to known-resource readback.
    if (webPatch.terminal && !webPatch.succeeded) return await compensate("WEB", webPatch.code ?? "WEB_PATCH_FAILED", forwardTemplates,
      webPatch.providerCode ? { providerCode: webPatch.providerCode } : {});
    await heartbeat();
    try { await deps.waitForState({ target: preflight.target, role: "web", release: nextRelease, imageDigest: releasePlan.roles.web.digest, expectedTemplate: forwardTemplates.web, onProgress: heartbeat }); }
    catch {
      const detail = webPatch.providerCode ? { providerCode: webPatch.providerCode } : {};
      if (!webPatch.terminal) return markRecovery("WEB", "WEB_READBACK_AMBIGUOUS", detail);
      return await compensate("WEB", "WEB_READBACK_AMBIGUOUS", forwardTemplates, detail);
    }
    await heartbeat();
    const workerBefore = await classifyRole("worker", forwardTemplates.worker);
    const webBefore = await classifyRole("web", forwardTemplates.web);
    if (workerBefore.kind !== "BASELINE" || webBefore.kind !== "FORWARD") return await compensate("WORKER", "PRE_WORKER_DRIFT", forwardTemplates);
    await heartbeat();

    const workerPatch = await deps.patchTemplate({ target: preflight.target, role: "worker", location: baselines.worker.location, template: forwardTemplates.worker, onProgress: heartbeat });
    if (workerPatch.terminal && !workerPatch.succeeded) return await compensate("WORKER", workerPatch.code ?? "WORKER_PATCH_FAILED", forwardTemplates,
      workerPatch.providerCode ? { providerCode: workerPatch.providerCode } : {});
    await heartbeat();
    try {
      await deps.waitForState({ target: preflight.target, role: "worker", release: nextRelease, imageDigest: releasePlan.roles.worker.digest, expectedTemplate: forwardTemplates.worker, onProgress: heartbeat });
      await heartbeat();
      await deps.waitForState({ target: preflight.target, role: "web", release: nextRelease, imageDigest: releasePlan.roles.web.digest, expectedTemplate: forwardTemplates.web, onProgress: heartbeat });
    } catch {
      const detail = workerPatch.providerCode ? { providerCode: workerPatch.providerCode } : {};
      if (!workerPatch.terminal) return markRecovery("READBACK", "FINAL_READBACK_AMBIGUOUS", detail);
      return await compensate("READBACK", "FINAL_READBACK_AMBIGUOUS", forwardTemplates, detail);
    }
    await heartbeat();
    if (exclusive) await exclusive.finish(Object.fromEntries(ROLES.map((role) => [role,
      `${role === "web" ? preflight.target.webAppName : preflight.target.workerAppName}--${forwardTemplates[role].revisionSuffix}`])));
    const health = await deps.healthProbe({ origin: preflight.origin, release: nextRelease });
    if (!health.ok) return await compensate("OBSERVATION", health.code ?? "HEALTH_PROBE_FAILED", forwardTemplates);
    await heartbeat();
    if (protectedRelease) {
      const operationId = handle.leaseId;
      const acceptance = await deps.acceptanceProbe({ deploymentId: input.deploymentId, origin: preflight.origin,
        operationId, release: nextRelease, reason: input.reason, onProgress: heartbeat });
      if (!acceptance?.accepted || acceptance.webGitSha !== input.releaseSha || acceptance.receipt?.workerGitSha !== input.releaseSha
        || acceptance.receipt?.operationId !== operationId) return await compensate("DIAGNOSTIC", "AUTHENTICATED_RELEASE_DIAGNOSTIC_FAILED", forwardTemplates);
      await heartbeat();
      const observed = await deps.observeNewRelease({ deploymentId: input.deploymentId, target: preflight.target, origin: preflight.origin,
        release: nextRelease, imageDigests: { web: releasePlan.roles.web.digest, worker: releasePlan.roles.worker.digest },
        durationMs: 15 * 60_000, onProgress: heartbeat });
      if (!observed?.verified) return await compensate("OBSERVATION", observed?.code ?? "INITIAL_OBSERVATION_FAILED", forwardTemplates);
      await heartbeat();
    }
    if (exclusive) await exclusive.guard("Single");
    await deps.lease("finalize_success", leaseArgs(handle, { reason: input.reason }));
    return safeResult(input, inventory, "SUCCEEDED", { phase: "COMPLETE",
      ...(protectedRelease ? { schemaApprovalDigest: `sha256:${releaseApproval.schemaApprovalDigest}` } : {}) });
  } catch (error) {
    if (!handle) throw error;
    if (!mutationBegun) {
      await deps.lease("abort", leaseArgs(handle, { reason: input.reason })).catch(() => undefined);
      throw error;
    }
    if (exclusiveDrainStarted && !firstForwardPatchAttempted) {
      return await restoreDrainedBaseline("FENCING", error instanceof ManagedAzureReleaseError ? error.code : "TRANSACTION_AMBIGUOUS");
    }
    return markRecovery("FENCING", error instanceof ManagedAzureReleaseError || error instanceof ManagedAzureContainerAppError ? error.code : "TRANSACTION_AMBIGUOUS",
      { ...(originatingFailure ?? {}), ...managedAzureFailureDetail(error) });
  }
}

function createSpawn() {
  return (command, args, options) => {
    const child = nodeSpawn(command, args, { stdio: ["ignore", "pipe", "pipe"], shell: false, detached: false });
    let stdout = ""; let stderr = ""; let stdoutOverflow = false; let stderrOverflow = false; let timedOut = false; let terminal = false;
    const collect = (kind, chunk, maximum) => {
      const value = chunk.toString("utf8");
      if (Buffer.byteLength(kind === "stdout" ? stdout + value : stderr + value, "utf8") > maximum) {
        if (kind === "stdout") stdoutOverflow = true; else stderrOverflow = true;
        child.kill("SIGTERM");
        return;
      }
      if (kind === "stdout") stdout += value; else stderr += value;
    };
    child.stdout.on("data", (chunk) => collect("stdout", chunk, options.maxStdoutBytes));
    child.stderr.on("data", (chunk) => collect("stderr", chunk, options.maxStderrBytes));
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGTERM"); }, options.timeoutMs);
    const completion = new Promise((resolve) => {
      child.on("close", (code, signal) => {
        terminal = true; clearTimeout(timer);
        resolve(Object.freeze({ code, signal, timedOut, stdout, stderr, stdoutOverflow, stderrOverflow }));
      });
      child.on("error", () => {
        if (!terminal) { terminal = true; clearTimeout(timer); resolve(Object.freeze({ code: null, signal: null, timedOut, stdout, stderr, stdoutOverflow, stderrOverflow })); }
      });
    });
    return Object.freeze({ completion, abort: async () => { if (!terminal) child.kill("SIGTERM"); return completion; } });
  };
}

async function commandText(spawn, command, args, maximum = 16_384) {
  const handle = spawn(command, args, { timeoutMs: 20_000, maxStdoutBytes: maximum, maxStderrBytes: 4_096 });
  const result = await handle.completion;
  if (result.code !== 0 || result.signal !== null || result.timedOut || result.stdoutOverflow || result.stderrOverflow || result.stderr !== "") fail("MANAGED_RELEASE_COMMAND_FAILED");
  return result.stdout.trim();
}

async function callControlPlane(name, args, env, fetchImpl = fetch) {
  const token = env.CONTROL_PLANE_AGENT_API_KEY?.trim();
  const base = env.CONTROL_PLANE_URL?.trim().replace(/\/$/, "");
  if (!token || !base) fail("MANAGED_RELEASE_CONTROL_PLANE_UNAVAILABLE");
  const response = await fetchImpl(`${base}/api/control-plane/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer cp-${token}`, "content-type": "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({ jsonrpc: "2.0", id: `managed-release-${Date.now()}`, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > 192_000) fail("MANAGED_RELEASE_CONTROL_PLANE_INVALID");
  let body; try { body = JSON.parse(text); } catch { fail("MANAGED_RELEASE_CONTROL_PLANE_INVALID"); }
  if (!response.ok || body?.error) throw opsRejection(name, args, response.status, body?.error?.code);
  const payload = body?.result?.content?.find((item) => item?.type === "text")?.text;
  if (typeof payload !== "string") fail("MANAGED_RELEASE_CONTROL_PLANE_INVALID");
  try { return JSON.parse(payload); } catch { fail("MANAGED_RELEASE_CONTROL_PLANE_INVALID"); }
}

export function runtimeDependencies(env = process.env) {
  const hotfixProof = env.MANAGED_HOTFIX_PROOF_FILE
    ? JSON.parse(readFileSync(env.MANAGED_HOTFIX_PROOF_FILE, "utf8")) : null;
  const spawn = createSpawn();
  const sourceResolver = createManagedAzureSourceManifestResolver({ spawn });
  const provider = createManagedAzureProviderObservation({ spawn, clock: Date.now });
  const getAzureAccessToken = async () => commandText(spawn, "az", ["account", "get-access-token", "--resource", "https://management.azure.com", "--query", "accessToken", "--output", "tsv"], 8_192);
  const importer = createManagedAzureArmImportTransport({
    fetchImpl: fetch,
    getAzureAccessToken,
    getSourceCredentials: async () => {
      const password = (env.GHCR_IMPORT_TOKEN || env.GITHUB_TOKEN)?.trim();
      const username = (env.GHCR_IMPORT_USERNAME || env.GITHUB_ACTOR)?.trim();
      if (!password || !username) fail("MANAGED_RELEASE_SOURCE_CREDENTIALS_MISSING");
      return { username, password };
    },
    clock: Date.now,
    sleep: (ms, signal) => new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("aborted")); }, { once: true });
    }),
  });
  let pacingHandle, pacingReason, pacingHeartbeat = "heartbeat";
  const lease = async (operation, args) => {
    const result = await callControlPlane("managed_release_lease", { operation, ...args }, env);
    if (operation === "acquire") {
      pacingHandle = { deploymentId: args.deploymentId, leaseId: result.leaseId, capability: result.capability, fence: result.fence };
      pacingReason = args.reason;
      pacingHeartbeat = "heartbeat";
    } else if (["heartbeat", "heartbeat_recovery"].includes(operation) && pacingHandle
      && ["deploymentId", "leaseId", "capability", "fence"].every(key => args[key] === pacingHandle[key])) {
      // Follow only a successfully admitted native phase transition. A failed
      // heartbeat never grants the pacer a different lease or recovery policy.
      pacingHeartbeat = operation;
    }
    return result;
  };
  const apps = createManagedAzurePacedContainerAppTransport({ onProgress: async () => {
    if (pacingHandle) await lease(pacingHeartbeat, leaseArgs(pacingHandle, { reason: pacingReason }));
  } });
  const runtime = {
    owner: `github:${env.GITHUB_RUN_ID || "manual"}:${env.GITHUB_RUN_ATTEMPT || "1"}`,
    templateDigest: managedAzureTemplateDigest,
    readExclusiveState: apps.readExclusiveState,
    setRevisionMode: apps.setRevisionMode,
    loadInventory: (input) => callControlPlane("get_managed_release_inventory", {
      inventoryRef: input.inventoryRef,
      expectedSha256: input.inventorySha256,
      deploymentId: input.deploymentId,
      workloadClass: input.workloadClass,
      acrName: input.acrName,
      acrServer: input.acrServer,
    }, env),
    targetConfig: ({ deploymentId, reason }) => callControlPlane("reconcile_managed_azure_target", { deploymentId, execute: false, reason }, env),
    lease,
    readApp: apps.readApp,
    readRevisionState: apps.readRevisionState,
    readAppTemplate: apps.readAppTemplate,
    patchTemplate: apps.patchTemplate,
    waitForState: apps.waitForState,
    drainBaseline: apps.drainBaseline,
    setRevisionActive: apps.setRevisionActive,
    healthProbe: async ({ origin, release }) => {
      try {
        const response = await fetch(`${origin}/api/health`, { method: "GET", redirect: "error", signal: AbortSignal.timeout(20_000) });
        const text = await response.text();
        if (!response.ok || Buffer.byteLength(text, "utf8") > 32_768) return { ok: false, code: "HEALTH_PROBE_FAILED" };
        const body = JSON.parse(text);
        return { ok: managedAzureHealthReady(body, release), code: "HEALTH_RELEASE_MISMATCH" };
      } catch { return { ok: false, code: "HEALTH_PROBE_AMBIGUOUS" }; }
    },
    authPreflight: async ({ deploymentId, reason }) => {
      const result = await callControlPlane("read_managed_release_auth", { deploymentId, mode: "preflight" }, env);
      if (result?.status !== "READY" || result.effects !== 0) fail("MANAGED_RELEASE_AUTH_PREFLIGHT_FAILED");
      return { ok: true };
    },
    acceptanceProbe: async ({ deploymentId, operationId, release, reason, onProgress }) => {
      const start = await callControlPlane("dispatch_managed_release_diagnostic", {
        deploymentId, operationId, expectedGitSha: release.gitSha, reason,
      }, env);
      if (start?.status !== "COMPLETED" || !UUID.test(start.workspaceId)) return { accepted: false };
      let retryRequested = false;
      for (let attempt = 0; attempt < 30; attempt += 1) {
        await onProgress();
        const value = await callControlPlane("read_managed_release_auth", { deploymentId, mode: "status",
          operationId, expectedGitSha: release.gitSha }, env);
        if (value?.accepted === true && value.workspaceId === start.workspaceId) return value;
        if (value?.status === "FAILED") {
          if (value.attempts !== 1 || retryRequested) return { accepted: false };
          retryRequested = true;
          try {
            const retry = await callControlPlane("dispatch_managed_release_diagnostic", {
              deploymentId, operationId, expectedGitSha: release.gitSha, reason, retryAttempt: 1,
            }, env);
            if (retry?.status !== "COMPLETED" || retry.workspaceId !== start.workspaceId) return { accepted: false };
          } catch { /* Reconcile an uncertain retry response by status; never issue it twice in this run. */ }
          continue;
        }
        await new Promise((resolve) => setTimeout(resolve, 10_000));
      }
      return { accepted: false };
    },
    observeNewRelease: async ({ target, origin, release, imageDigests, durationMs, onProgress }) => {
      const started = Date.now();
      while (Date.now() - started < durationMs) {
        await onProgress();
        for (const role of ROLES) await apps.readApp({ target, role, release, imageDigest: imageDigests[role] });
        const health = await runtime.healthProbe({ origin, release });
        if (!health.ok) return { verified: false, code: health.code };
        await new Promise((resolve) => setTimeout(resolve, Math.min(60_000, durationMs - (Date.now() - started))));
      }
      return { verified: true, durationMs };
    },
    resolveRelease: async ({ deploymentId, target, gitSha, deployment }) => {
      const manifests = await sourceResolver.resolveManagedAzureSourceManifests({ gitSha });
      const intent = canonicalizeManagedAzureReleaseIntentV1({ deploymentId, deployments: [{ ...deployment, azure: target }], gitSha, manifests: manifests.manifests });
      const requests = { web: canonicalizeManagedAzureImportRequestV1({ intent, role: "web" }), worker: canonicalizeManagedAzureImportRequestV1({ intent, role: "worker" }) };
      await provider.observeRegistryPreflight({ webRequest: requests.web, workerRequest: requests.worker });
      const roles = {};
      for (const role of ROLES) {
        const observed = await provider.observeDestination(requests[role]);
        const compared = compareManagedAzureDestinationDigestV1({ expectedRequest: requests[role], observedRequest: observed.request, destinationDigest: observed.digest });
        if (compared.state === "CONFLICT") fail("MANAGED_RELEASE_DESTINATION_CONFLICT");
        roles[role] = { role, request: requests[role], digest: requests[role].binding.sourceDigest,
          image: `${target.acrServer}/${requests[role].binding.destinationRepository}@${requests[role].binding.sourceDigest}`,
          destinationState: compared.state === "MATCH" ? "MATCH" : "ABSENT" };
      }
      if (hotfixProof) assertHotfixResolvedImages(hotfixProof, { gitSha, deploymentId, roles });
      return { intent, roles };
    },
    verifyImport: async (rolePlan) => {
      const observed = await provider.observeDestination(rolePlan.request);
      const compared = compareManagedAzureDestinationDigestV1({ expectedRequest: rolePlan.request, observedRequest: observed.request, destinationDigest: observed.digest });
      if (compared.state === "MATCH") return { terminal: true, succeeded: true, ambiguous: false, code: "IMPORT_VERIFIED" };
      if (compared.state === "CONFLICT") return { terminal: true, succeeded: false, ambiguous: false, code: "IMPORT_DESTINATION_CONFLICT" };
      return { terminal: false, succeeded: false, ambiguous: true, code: "IMPORT_READBACK_ABSENT" };
    },
    importRole: async (rolePlan) => {
      const result = await importer.startManagedAzureImport(rolePlan.request).completion;
      const detail = {
        ...(Number.isInteger(result.providerStatus) ? { providerStatus: result.providerStatus } : {}),
        ...(result.providerCode ? { providerCode: result.providerCode } : {}),
      };
      if (result.outcome === "CONFIRMED_SUCCESS") {
        const verified = await verifyImportedRole(runtime, rolePlan);
        return { ...confirmedImportReadbackResult(verified), ...(verified.ambiguous ? { confirmedProviderSuccess: true } : {}), ...detail };
      }
      return { terminal: result.outcome !== "UNVERIFIED", succeeded: false, ambiguous: result.outcome === "UNVERIFIED", code: result.reason, ...detail };
    },
  };
  return runtime;
}

function cliInput(argv, env) {
  const values = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index]; const value = argv[index + 1];
    if (!flag?.startsWith("--") || value === undefined) fail("MANAGED_RELEASE_INPUT_INVALID");
    values[flag.slice(2)] = value;
  }
  return {
    inventoryRef: values["inventory-ref"],
    inventorySha256: values["inventory-sha256"],
    deploymentId: values["deployment-id"],
    workloadClass: values["workload-class"],
    releaseSha: values["release-sha"],
    releaseVersion: values["release-version"],
    reason: values.reason,
    execute: values.execute === "true" ? true : values.execute === "false" ? false : fail("MANAGED_RELEASE_INPUT_INVALID"),
    acrName: env.MANAGED_AZURE_ACR_NAME,
    acrResourceGroup: env.MANAGED_AZURE_ACR_RESOURCE_GROUP,
  };
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const input = cliInput(process.argv.slice(2), process.env);
  runManagedAzureReleaseTransaction(input, runtimeDependencies())
    .then((result) => {
      process.exitCode = writeManagedAzureCliResult(result, input.execute);
    })
    .catch((error) => {
      process.stderr.write(`${JSON.stringify({ status: "MANAGED_RELEASE_FAILED", ...managedAzureFailureDetail(error) })}\n`);
      process.exitCode = 1;
    });
}
