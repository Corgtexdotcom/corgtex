// Fixed-host evidence only. A successful inspection is never release acceptance.
import { execFile } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, promisify } from "node:util";
import { healthReleaseValidationMismatch } from "../lib/release-health-validation.mjs";
import { recoveryReader } from "./managed-azure-readiness.mjs";
import { createManagedAzurePacedContainerAppTransport } from "./managed-azure-arm-pacing.mjs";
import { managedAzureRevisionSuffix } from "./managed-azure-container-app-transport.mjs";
import { managedAzureHealthReady } from "./managed-azure-release-transaction.mjs";
import { SELFSERVE_ARM_TARGET as target } from "./managed-azure-selfserve-baseline.mjs";
import { SELFSERVE_RELEASE_HOST_ID, SELFSERVE_RELEASE_ORIGIN, SELFSERVE_RELEASE_PROFILE } from "./managed-azure-selfserve-profile.mjs";

const uuid = value => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const tag = value => typeof value === "string" && /^sha-[a-f0-9]{40}$/.test(value);
const validLease = lease => uuid(lease?.leaseId) && Number.isSafeInteger(lease.fence) && lease.fence > 0;

export function forwardRelease(status) {
  const next = status?.release?.target;
  if (status?.deploymentId !== SELFSERVE_RELEASE_HOST_ID || status.origin !== SELFSERVE_RELEASE_ORIGIN
    || status.protectedReleaseProfile !== SELFSERVE_RELEASE_PROFILE || ![2, 3].includes(status.writeIntentProtocolVersion)
    || !isDeepStrictEqual(status.target, target) || status.phase !== "RECOVERY_REQUIRED" || status.rollbackRecorded !== true
    || !validLease(status) || !validLease(status.originatingLease) || status.originatingLease.fence > status.fence
    || (status.originatingLease.fence === status.fence && status.originatingLease.leaseId !== status.leaseId)
    || typeof status.expiresAt !== "string" || !(Date.parse(status.expiresAt) < Date.now())
    || next?.kind !== "FORWARD" || !tag(next.imageTag) || !tag(status.release.baselineImageTag)
    || next.imageTag === status.release.baselineImageTag || typeof next.version !== "string"
    || !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(next.version)) return null;
  return { gitSha: next.imageTag.slice(4), imageTag: next.imageTag, version: next.version };
}

export async function webHealth(release, fetchImpl) {
  const response = await fetchImpl(SELFSERVE_RELEASE_ORIGIN + "/api/health", {
    method: "GET", redirect: "error", headers: { "Cache-Control": "no-cache" }, signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok || response.headers.get("content-type")?.split(";")[0].trim() !== "application/json") return false;
  const body = await response.json();
  return managedAzureHealthReady(body, release) && body.release.runtime?.evidence === "baked"
    && body.release.runtime.gitSha === release.gitSha && body.release.configured?.gitSha === release.gitSha
    && !healthReleaseValidationMismatch(body, release.gitSha, { requireConfiguredMatch: true });
}

export function matchesOriginalReceipt(result, operationId, sha) {
  return result?.accepted === true && result.status === "COMPLETED" && result.operationId === operationId
    && result.expectedGitSha === sha && result.webGitSha === sha && result.receipt?.workerGitSha === sha
    && ["workspaceId", "nonce", "jobId"].every(key => uuid(result[key]))
    && ["operationId", "expectedGitSha", "webGitSha", "workspaceId", "nonce", "jobId"].every(key => result[key] === result.receipt[key]);
}

export async function registryDigest(role, imageTag) {
  const { stdout } = await promisify(execFile)("az", ["acr", "manifest", "show-metadata",
    "--subscription", target.subscriptionId, "--registry", target.acrName, "--name", `corgtex/${role}:${imageTag}`,
    "--only-show-errors", "--query", "digest", "--output", "tsv"], { timeout: 30_000, maxBuffer: 16_384 });
  return stdout.trim();
}

function azureReaders(fetchImpl) {
  const { readApp, readRevisionState } = createManagedAzurePacedContainerAppTransport({
    fetchImpl(url, init) {
      if (init.method !== "GET" || new URL(url).origin !== "https://management.azure.com") throw new Error("Read only");
      return fetchImpl(url, init);
    },
  });
  return { readApp, readRevisionState, registryDigest };
}

export async function inspectRole(role, release, { leaseId, fence }, azure, expectedDigest) {
  const app = await azure.readApp({ target, role, release });
  if (app.revisionSuffix !== managedAzureRevisionSuffix({ leaseId, fence, role, phase: "forward" })) {
    return { message: "revision does not belong to the original release" };
  }
  const revision = await azure.readRevisionState({ target, role, revisionName: app.revisionName, expectedTemplate: app.template });
  if (revision?.kind !== "READY") return { message: "active revision and running replicas unverified" };
  const digest = await azure.registryDigest(role, release.imageTag).catch(() => null);
  if (typeof digest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(digest) || digest !== app.imageDigest || (expectedDigest && digest !== expectedDigest)) {
    return { message: "original revision ready, registry digest unverified" };
  }
  return { ok: true, message: "original revision ready, registry matches " + digest };
}

// Never return raw errors, recovery IDs, template fields or diagnostic responses.
export async function inspectSelfserveRecovery(env, fetchImpl = fetch, azure = azureReaders(fetchImpl)) {
  const stop = message => ({ ok: false, summary: message + " No recovery action taken." });
  if (env.AZURE_SUBSCRIPTION_ID !== target.subscriptionId) return stop("Selfserve subscription mismatch.");
  if (env.MANAGED_AZURE_ACR_NAME !== target.acrName) return stop("Selfserve registry mismatch.");
  if (env.CONTROL_PLANE_URL?.replace(/\/$/, "") !== "https://ops.corgtex.com") return stop("Selfserve Ops origin mismatch.");
  const ops = recoveryReader(env, fetchImpl);
  const status = await ops.status().catch(() => null);
  if (!status) return stop("Could not read the retained release. Check Ops access and release status.");
  const release = forwardRelease(status);
  if (!release) return stop("No expired forward recovery record verified for the protected Selfserve host. Check Ops.");
  const { originatingLease } = status;
  const health = await webHealth(release, fetchImpl).catch(() => false);
  const receipt = await ops.receipt(originatingLease.leaseId, release.gitSha)
    .then(result => matchesOriginalReceipt(result, originatingLease.leaseId, release.gitSha)).catch(() => null);
  const roles = [];
  for (const role of ["web", "worker"]) {
    const result = await inspectRole(role, release, originatingLease, azure).catch(error => ({
      message: new Set(["AZURE_BASELINE_NOT_READY", "AZURE_RELEASE_IDENTITY_MISMATCH", "AZURE_IMAGE_MISMATCH",
        "AZURE_ACCESS_TOKEN_UNAVAILABLE", "AZURE_READ_FAILED", "AZURE_REVISION_TEMPLATE_DRIFT",
        "AZURE_REVISION_HTTP_403", "AZURE_REVISION_REPLICAS_HTTP_403"]).has(error?.code)
        ? error.code : "could not verify Single mode, release identity and revision readiness",
    }));
    roles.push({ role, ...result });
  }
  const after = await ops.status().catch(() => null);
  if (!isDeepStrictEqual(status, after)) return stop("The retained record changed or could not be read again. Discard the inspection.");

  const intents = status.recovery?.intents;
  const recorded = Array.isArray(intents) && intents.length > 0;
  const ok = !recorded && health && receipt === true && roles.every(result => result.ok === true);
  const rejection = status.recovery?.stage === "FENCING" && status.recovery.code === "MANAGED_RELEASE_CONTROL_PLANE_REJECTED";
  return { ok, summary: [
    "### Selfserve inspection only · RECOVERY_REQUIRED",
    `- Retained fence ${status.fence}, originating fence ${originatingLease.fence}. Rollback record present.`,
    `- Previous ${status.release.baselineImageTag.slice(4)}. Intended ${release.gitSha}.`,
    rejection ? "- Ops rejected a release request during fencing." : "- Check the original failure in private Ops evidence.",
    recorded ? "- Recorded recovery writes need separate inspection." : "- Review the retained write history before any recovery.",
    ...roles.map(({ role, message }) => "- " + role + " · " + message),
    "- Public baked web version, database and schema health · " + (health ? "match" : "unverified"),
    "- Original worker receipt · " + (receipt === null ? "unavailable" : receipt ? "matched at release time" : "unverified"),
    "The lock remains. Confirm the rollback record, schema history and current worker activity before authorizing recovery.",
  ].join("\n") };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const report = await inspectSelfserveRecovery(process.env).catch(() => ({
    ok: false, summary: "Inspection incomplete. Keep the release on hold.",
  }));
  console.log(report.summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report.summary + "\n");
  if (!report.ok) process.exitCode = 1;
}
