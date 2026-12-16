// Verify Ops authority before publishing images. This is not an inventory freeze,
// an Azure preflight or authorization to write. Never print raw MCP responses.
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isSelfserveReleaseHost, SELFSERVE_RELEASE_HOST_ID, SELFSERVE_RELEASE_ORIGIN, SELFSERVE_RELEASE_PROFILE } from "./managed-azure-selfserve-profile.mjs";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const sha = (s) => typeof s === "string" && /^[0-9a-f]{40}$/.test(s);
const digest = (s) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
const version = (s) => typeof s === "string" && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(s);

// Only these error codes and actions may be surfaced from Ops.
const actions = {
  INPUT_INVALID: "Check the protected registry, primary deployment ID, release SHA and reason (8 to 256 characters).",
  CONTROL_PLANE_UNAVAILABLE: "Check the protected Ops endpoint and release credential.",
  CONTROL_PLANE_PERMISSION_DENIED: "Check release and deployment access for this Ops credential.",
  CONTROL_PLANE_RESPONSE_INVALID: "Check the Ops release protocol and response format.",
  MANAGED_RELEASE_INVALID_INPUT: "Check the deployment ID, workload class and registry name and server.",
  MANAGED_RELEASE_DEPLOYMENT_NOT_FOUND: "Check the deployment ID against the active Ops inventory.",
  MANAGED_RELEASE_LEASE_CONFLICT: "Inspect the current release owner before trying again.",
  MANAGED_RELEASE_LEASE_STATE_CONFLICT: "Reconcile the recorded baseline and lease state with Ops.",
  MANAGED_RELEASE_RECOVERY_REQUIRED: "Keep other writers stopped. Inspect the retained lease and recovery evidence before proceeding.",
  MANAGED_RELEASE_TARGET_INELIGIBLE: "Verify this is the active managed primary host.",
  MANAGED_RELEASE_ACCOUNT_AUTHORITY_REQUIRED: "Check the primary deployment binding and account authority.",
  MANAGED_RELEASE_TARGET_CONFIG_REQUIRED: "Check that Ops has the protected target configured.",
  MANAGED_RELEASE_TARGET_CONFIG_INVALID: "Review the protected Ops target configuration.",
  MANAGED_RELEASE_TARGET_CONFIG_CONFLICT: "Compare the protected target, registry and release profile with current inventory.",
  MANAGED_RELEASE_TARGET_OVERLAP: "Resolve the conflicting deployment mapping in Ops.",
  MANAGED_RELEASE_SCHEMA_APPROVAL_REQUIRED: "Obtain the protected schema approval for this exact release SHA.",
  MANAGED_RELEASE_RECOVERY_PREFLIGHT_FAILED: "Verify the distinct recovery SHA and its incoming-schema approval in Ops.",
  UNKNOWN: "Check private Ops diagnostics for this run. Do not assume a stale lease or retry blindly.",
};
class Blocker extends Error {}
function knownCode(code) {
  return typeof code === "string" && Object.hasOwn(actions, code) ? code : "UNKNOWN";
}
function block(code) {
  throw new Blocker(knownCode(code));
}

// Only an explicit Selfserve recovery block warrants a second, read-only lookup.
// Even a valid expired lease cannot authorize a retry or clear the original failure.
export async function bootstrapFailure(status, errorCode, input, env, fetchImpl = fetch) {
  const code = [401, 403].includes(status) ? "CONTROL_PLANE_PERMISSION_DENIED" : knownCode(errorCode);
  const failure = `Managed release target lookup failed. ${code} ${actions[code]}`;
  if (code !== "MANAGED_RELEASE_RECOVERY_REQUIRED" || input?.deploymentId !== SELFSERVE_RELEASE_HOST_ID
    || input.workloadClass !== "ACTIVE_CLIENT_PRIMARY" || typeof input.acrName !== "string"
    || input.acrServer !== `${input.acrName}.azurecr.io`) return failure;
  const detail = await recoveryDetail({
    CONTROL_PLANE_URL: env.CONTROL_PLANE_URL, CONTROL_PLANE_AGENT_API_KEY: env.CONTROL_PLANE_AGENT_API_KEY,
    RELEASE_INPUT_DEPLOYMENT_ID: input.deploymentId, MANAGED_AZURE_ACR_NAME: input.acrName,
  }, fetchImpl);
  return `${failure} ${detail || "Recovery status unverified."}`;
}

async function call(env, fetchImpl, name, args) {
  const base = env.CONTROL_PLANE_URL?.trim().replace(/\/$/, "");
  const token = env.CONTROL_PLANE_AGENT_API_KEY?.trim();
  if (!token || !base?.startsWith("https://") || !URL.canParse(base) || new URL(base).origin !== base) {
    block("CONTROL_PLANE_UNAVAILABLE");
  }
  const id = "managed-readiness";
  let response, raw;
  try {
    response = await fetchImpl(`${base}/api/control-plane/mcp`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(20_000),
      headers: { authorization: `Bearer cp-${token}`, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }),
    });
    raw = await response.text();
  } catch { block("CONTROL_PLANE_UNAVAILABLE"); }
  if ([401, 403].includes(response.status)) block("CONTROL_PLANE_PERMISSION_DENIED");
  if (Buffer.byteLength(raw) > 192_000) block("CONTROL_PLANE_RESPONSE_INVALID");
  let body;
  try { body = JSON.parse(raw); } catch { block("CONTROL_PLANE_RESPONSE_INVALID"); }
  if (!response.ok || body?.error) block(body?.error?.code);
  const content = body?.result?.content;
  if (body?.jsonrpc !== "2.0" || body.id !== id || body.result?.isError
    || !Array.isArray(content) || content.length !== 1 || content[0]?.type !== "text"
    || typeof content[0].text !== "string") block("CONTROL_PLANE_RESPONSE_INVALID");
  try { return JSON.parse(content[0].text); } catch { block("CONTROL_PLANE_RESPONSE_INVALID"); }
}

// Read only the retained attempt and an already recorded diagnostic. The
// inspection client has no method to acquire a lease or schedule a job.
export function recoveryReader(env, fetchImpl = fetch) {
  const deploymentId = SELFSERVE_RELEASE_HOST_ID;
  return {
    status: () => call(env, fetchImpl, "managed_release_lease", {
      ...targetInput({ ...env, RELEASE_INPUT_DEPLOYMENT_ID: deploymentId }), operation: "get_recovery",
    }),
    receipt: (operationId, expectedGitSha) => call(env, fetchImpl, "read_managed_release_auth", {
      deploymentId, mode: "status", operationId, expectedGitSha,
    }),
  };
}

function targetInput(env) {
  const deploymentId = env.RELEASE_INPUT_DEPLOYMENT_ID;
  const acrName = env.MANAGED_AZURE_ACR_NAME;
  if (!uuid.test(deploymentId) || !/^[a-z0-9]{5,50}$/.test(acrName ?? "")) block("INPUT_INVALID");
  return { deploymentId, acrName, acrServer: `${acrName}.azurecr.io` };
}

function verifyTarget(input, preflight, config, mode) {
  const { deploymentId, acrName, acrServer, workloadClass, acrResourceGroup, releaseSha } = input;
  const deployment = preflight?.deployment;
  const target = config?.target;
  const selfserve = isSelfserveReleaseHost(deploymentId, preflight?.origin, preflight?.target);
  if (preflight?.deploymentId !== deploymentId || deployment?.deploymentId !== deploymentId
    || deployment.releaseEligible !== true || deployment.workloadClass !== workloadClass
    || deployment.deploymentKind !== (selfserve ? "REMOTE_MANAGED" : "HOSTED_DEDICATED")
    || !digest(preflight.authorityDigest) || ![1, 2, 3].includes(preflight.writeIntentProtocolVersion)
    || config?.deploymentId !== deploymentId || config.status !== "RECONCILIATION_READY" || config.effects !== 0
    || !digest(config.targetDigest) || target?.deploymentId !== deploymentId || target.deploymentKind !== deployment.deploymentKind
    || target.acrName !== acrName || target.acrServer !== acrServer || target.acrResourceGroup !== acrResourceGroup
    || !["STANDARD", "EXCLUSIVE"].includes(target.activationPolicy)
    || (target.activationPolicy === "EXCLUSIVE" && preflight.writeIntentProtocolVersion < 2)
    || !target.origin?.startsWith("https://") || !URL.canParse(target.origin)
    || new URL(target.origin).origin !== target.origin || target.origin !== preflight.origin
    || target.webAppName === target.workerAppName
    || ["acrName", "acrServer", "subscriptionId", "resourceGroup", "webAppName", "workerAppName"]
      .some(key => !target[key] || target[key] !== preflight.target?.[key])
    || (selfserve && (deploymentId !== SELFSERVE_RELEASE_HOST_ID || target.origin !== SELFSERVE_RELEASE_ORIGIN
      || target.activationPolicy !== "EXCLUSIVE" || preflight.protectedReleaseProfile !== SELFSERVE_RELEASE_PROFILE
      || preflight.targetDigest !== config.targetDigest))) block("MANAGED_RELEASE_TARGET_CONFIG_CONFLICT");

  const { releaseApproval, recovery } = target;
  const tag = preflight.release?.baselineImageTag;
  if (typeof tag !== "string" || !/^sha-[0-9a-f]{40}$/.test(tag)
    || !version(preflight.release.baselineVersion)) block("MANAGED_RELEASE_LEASE_STATE_CONFLICT");
  // Proof preparation may precede schema registration. A missing or stale
  // approval must be reported as absent and must block the later freeze.
  const approved = releaseApproval?.gitSha === releaseSha && digest(releaseApproval.schemaApprovalDigest);
  if (!approved && mode !== "prepare") block("MANAGED_RELEASE_SCHEMA_APPROVAL_REQUIRED");
  if (!sha(recovery?.gitSha) || recovery.gitSha === releaseSha || !version(recovery.releaseVersion)
    || !digest(recovery.schemaCompatibilityApprovalDigest)) block("MANAGED_RELEASE_RECOVERY_PREFLIGHT_FAILED");

  return {
    baseline_sha: tag.slice(4), baseline_version: preflight.release.baselineVersion, already_current: tag.slice(4) === releaseSha,
    recovery_sha: recovery.gitSha, target_digest: config.targetDigest,
    schema_approval_digest: approved ? releaseApproval.schemaApprovalDigest : "",
    recovery_approval_digest: recovery.schemaCompatibilityApprovalDigest,
  };
}

async function recoveryDetail(env, fetchImpl) {
  try {
    const input = targetInput(env);
    const status = await call(env, fetchImpl, "managed_release_lease", { ...input, operation: "get_recovery" });
    if (status?.deploymentId === input.deploymentId && status.rollbackRecorded === true
      && status.target?.acrName === input.acrName && status.target.acrServer === input.acrServer
      && ["MUTATING", "RECOVERY_REQUIRED"].includes(status.phase)
      && Number.isSafeInteger(status.fence) && status.fence > 0
      && typeof status.expiresAt === "string" && Number.isFinite(Date.parse(status.expiresAt))) {
      return `Phase ${status.phase}, fence ${status.fence}, lease expiry ${new Date(status.expiresAt).toISOString()}. Rollback record present.`;
    }
  } catch {
    // A rejected get_recovery is not evidence of a lease (or of its absence).
  }
  return "";
}

// This separate read can explain a rejection, never overturn it. The deployment
// row contains private data, so emit only fixed messages for the exact host.
async function selfserveIneligibleDetail(env, fetchImpl) {
  const unverified = "Selfserve status unverified. Check the deployment record and read access in Ops.";
  let row;
  try {
    row = await call(env, fetchImpl, "get_customer_deployment_status", { deploymentId: SELFSERVE_RELEASE_HOST_ID });
  } catch { return unverified; }
  if (row?.id !== SELFSERVE_RELEASE_HOST_ID || ![SELFSERVE_RELEASE_ORIGIN, `${SELFSERVE_RELEASE_ORIGIN}/`].includes(row.url)) {
    return unverified;
  }
  if (row.cloudProvider !== "AZURE" || row.environment !== "production" || row.deploymentKind !== "REMOTE_MANAGED") {
    return "Check the Selfserve provider, environment and deployment kind in Ops.";
  }
  if (!row.customerAccountId) return "Verify the Selfserve customer account binding in Ops.";
  if (row.deploymentStatus === "DEGRADED") return "Ops reports degraded Selfserve health. Review the last health check and the serving web and worker versions.";
  if (["SUSPENDED", "RETIRED"].includes(row.deploymentStatus)) return "Ops reports Selfserve suspended or retired. Confirm the intended lifecycle with the owner.";
  if (["DRAFT", "PROVISIONING", "BOOTSTRAPPING"].includes(row.deploymentStatus)) return "Review the incomplete Selfserve setup in Ops.";
  if (row.deploymentStatus !== "ACTIVE" || typeof row.provisioningStatus !== "string") return unverified;
  if (row.provisioningStatus !== "active") return "Selfserve provisioning is not active. Review the provisioning history in Ops.";
  return "Selfserve now reports active. Reconcile the rejected preflight with the current Ops record before retrying.";
}

export async function readiness(mode, env, fetchImpl = fetch) {
  try {
    const target = targetInput(env);
    if (mode === "diagnose") block("UNKNOWN");
    const workloadClass = env.RELEASE_INPUT_WORKLOAD_CLASS;
    const releaseSha = env.RELEASE_INPUT_RELEASE_SHA;
    const reason = env.RELEASE_INPUT_REASON;
    const acrResourceGroup = env.MANAGED_AZURE_ACR_RESOURCE_GROUP;
    if (!["prepare", "check"].includes(mode) || workloadClass !== "ACTIVE_CLIENT_PRIMARY" || !sha(releaseSha)
      || !reason || reason.trim().length < 8 || reason.length > 256
      || !/^[A-Za-z0-9][A-Za-z0-9_.()-]{0,89}$/.test(acrResourceGroup ?? "") || acrResourceGroup.endsWith(".")) block("INPUT_INVALID");

    const preflight = await call(env, fetchImpl, "managed_release_lease", { ...target, workloadClass, operation: "preflight" });
    const config = await call(env, fetchImpl, "reconcile_managed_azure_target", { deploymentId: target.deploymentId, execute: false, reason });
    return { outputs: verifyTarget({ ...target, workloadClass, releaseSha, acrResourceGroup }, preflight, config, mode) };
  } catch (error) {
    let code = error instanceof Blocker ? error.message : "UNKNOWN";
    if (code === "MANAGED_RELEASE_TARGET_INELIGIBLE" && env.RELEASE_INPUT_DEPLOYMENT_ID === SELFSERVE_RELEASE_HOST_ID) {
      return { error: `${code} ${actions[code]} ${await selfserveIneligibleDetail(env, fetchImpl)}` };
    }
    const detail = code === "UNKNOWN" || code.startsWith("MANAGED_RELEASE_LEASE_") || code === "MANAGED_RELEASE_RECOVERY_REQUIRED"
      ? await recoveryDetail(env, fetchImpl) : "";
    if (detail) code = "MANAGED_RELEASE_RECOVERY_REQUIRED";
    return { error: [code, detail, actions[code]].filter(Boolean).join(" ") };
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { outputs, error } = await readiness(process.argv[2], process.env);
  if (error) {
    const stage = process.argv[2] === "diagnose" ? "Inventory freeze" : "Managed release readiness";
    console.error(`::error::${stage} failed. ${error}`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${stage} failed\n\n${error}\n`);
    process.exitCode = 1;
  } else {
    if (!outputs.schema_approval_digest) {
      console.log("::notice::Proof preparation only. The exact candidate schema must be approved in Ops before inventory freeze.");
    }
    appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([k, v]) => `${k}=${v}\n`).join(""));
  }
}
