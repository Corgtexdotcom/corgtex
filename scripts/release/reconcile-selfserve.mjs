import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { approved, trustedRun } from "./guided-release.mjs";
import { fullCiRun, isReleaseOwner, readReleaseEvidence } from "./release-operator.mjs";
import { forwardRelease, inspectRole, matchesOriginalReceipt, registryDigest, webHealth } from "./inspect-selfserve-recovery.mjs";
import { recoveryReader } from "./managed-azure-readiness.mjs";
import { runtimeDependencies, verifyForwardRole } from "./managed-azure-release-recovery.mjs";
import { managedAzureRevisionSuffix } from "./managed-azure-container-app-transport.mjs";
import { snapshotManagedAzureExclusiveActivation } from "./managed-azure-exclusive-activation.mjs";
import { SELFSERVE_ARM_TARGET as target } from "./managed-azure-selfserve-baseline.mjs";
import { SELFSERVE_RELEASE_HOST_ID as deploymentId } from "./managed-azure-selfserve-profile.mjs";
import { retained } from "./retained-selfserve.mjs";

const roles = ["web", "worker"];
class Stop extends Error {}
function requireMatch(ok, code) { if (!ok) throw new Stop(code); }

// The prior approval only identifies the failed attempt. The new, read-only
// plan is bound to this workflow run and requires a fresh environment review.
export async function checkSource(env, read = readReleaseEvidence) {
  await trustedRun(env, read);
  requireMatch(isReleaseOwner(env.GITHUB_ACTOR) && env.AUTO_OPERATION === "reconcile"
    && /^[1-9][0-9]+$/.test(env.GITHUB_RUN_ID) && env.GITHUB_RUN_ID !== retained.run
    && env.AUTO_CREDENTIAL_SOURCE === "dedicated" && env.AUTO_RECORD_ACCEPTANCE === "true"
    && env.AZURE_SUBSCRIPTION_ID === target.subscriptionId && env.MANAGED_AZURE_ACR_NAME === target.acrName
    && env.CONTROL_PLANE_URL?.replace(/\/$/, "") === "https://ops.corgtex.com", "SCOPE");
  const main = await read("branches/main");
  requireMatch(main.protected && main.commit?.sha === env.GITHUB_SHA && main.commit.commit?.verification?.verified
    && await fullCiRun(env.GITHUB_SHA, read, true) && await fullCiRun(retained.sha, read), "SOURCE");
  const path = "actions/runs/" + retained.run;
  const prior = await read(path);
  requireMatch(prior.path === ".github/workflows/guided-release.yml" && prior.head_branch === "main"
    && prior.event === "workflow_dispatch" && prior.run_attempt === 1 && prior.conclusion === "failure"
    && prior.head_sha === retained.sha, "ORIGINAL_RUN");
  const { jobs } = await read(path + "/attempts/1/jobs?per_page=100");
  requireMatch(jobs.some(j => j.name === "Approve Selfserve plan " + retained.originalPlan && j.conclusion === "success")
    && jobs.some(j => j.name === "Recheck the approved plan and run the existing managed transaction" && j.conclusion === "failure"),
  "ORIGINAL_PLAN");
  await approved({ GITHUB_ACTOR: prior.actor.login, GITHUB_RUN_ID: retained.run }, read);
}

async function checkReceipt(deps, status, release) {
  const { workspaceId } = await deps.authPreflight({ deploymentId });
  const operationId = status.originatingLease.leaseId;
  const result = await deps.receipt(operationId, release.gitSha);
  requireMatch(matchesOriginalReceipt(result, operationId, release.gitSha)
    && result.workspaceId === workspaceId && result.attempts === 1 && result.receipt.schemaVersion === 1
    && Number.isFinite(Date.parse(result.receipt.completedAt)), "ORIGINAL_RECEIPT");
  return result;
}

async function checkRuntime(deps, status, release) {
  requireMatch(await deps.health(release), "HEALTH");
  for (const role of roles) {
    const proof = await inspectRole(role, release, status.originatingLease, deps, retained[role]);
    requireMatch(proof.ok, role === "web" ? "WEB_IDENTITY" : "WORKER_IDENTITY");
  }
}

export async function planReconciliation(env, deps) {
  const status = await deps.status();
  const release = forwardRelease(status);
  requireMatch(release?.gitSha === retained.sha && status.fence === retained.fence
    && status.writeIntentProtocolVersion === 3 && status.originatingLease.fence === retained.fence
    && release.version === "main-" + retained.sha.slice(0, 12) && status.release.baselineImageTag === "sha-" + retained.baseline
    && status.release.baselineVersion === "main-" + retained.baseline.slice(0, 12)
    && isDeepStrictEqual(status.recovery, { stage: "DIAGNOSTIC", code: "MANAGED_RELEASE_DIAGNOSTIC_UNPROVEN" }),
  "RETAINED_ATTEMPT");
  const receipt = await checkReceipt(deps, status, release);
  await checkRuntime(deps, status, release);
  requireMatch(isDeepStrictEqual(status, await deps.status()), "ATTEMPT_CHANGED");
  const plan = createHash("sha256").update(JSON.stringify([retained, env.GITHUB_SHA, env.GITHUB_RUN_ID,
    status.leaseId, release.version, receipt.workspaceId, receipt.jobId, receipt.nonce, receipt.receipt.completedAt])).digest("hex");
  return { plan, status, release, receipt };
}

function checkRollback(rollback, status) {
  requireMatch(rollback.schemaVersion === 3 && isDeepStrictEqual(rollback.target, target)
    && rollback.previous.releaseVersion === status.release.baselineVersion
    && rollback.previous.web.image.endsWith("@" + retained.baselineWeb)
    && rollback.incoming.webDigest === retained.web && rollback.incoming.workerDigest === retained.worker
    && rollback.incoming.schemaApprovalDigest === retained.schema
    && rollback.compatibleRecovery.activationPolicy === "EXCLUSIVE" && rollback.compatibleRecovery.gitSha === retained.recovery
    && rollback.compatibleRecovery.web.digest === retained.recoveryWeb && rollback.compatibleRecovery.worker.digest === retained.recoveryWorker
    && rollback.compatibleRecovery.acceptancePolicy === "AUTHENTICATED_WEB_AND_WORKER_IDENTITY_SCHEMA_V1"
    && rollback.compatibleRecovery.schemaCompatibilityApprovalDigest === retained.compatibility, "ROLLBACK_PROOF");
}

// Claim only after the reusable validation jobs and protected review finish.
// On any failure leave RECOVERY_REQUIRED intact. Never dispatch another job,
// deploy a revision, or replay a claim or finalization after a lost response.
export async function reconcile(env, deps) {
  requireMatch(env.VERIFIED_SHA === retained.sha && env.FOCUS === "true" && env.OBSERVED === "true"
    && env.SMOKE === "true" && env.VALIDATION === "success", "VALIDATION");
  const { status, release, receipt, plan } = await planReconciliation(env, deps);
  requireMatch(plan === env.APPROVED_PLAN, "PLAN_CHANGED");
  const reason = env.RELEASE_INPUT_REASON;
  const claim = await deps.lease("claim_recovery", { deploymentId, expectedLeaseId: status.leaseId,
    expectedFence: status.fence, owner: deps.owner, reason });
  requireMatch(claim.deploymentId === deploymentId && claim.fence === status.fence + 1
    && claim.phase === "RECOVERY_REQUIRED" && claim.leaseId && claim.capability, "CLAIM");
  const handle = { deploymentId, fence: claim.fence, leaseId: claim.leaseId, capability: claim.capability };
  async function heartbeat() {
    const proof = await deps.lease("heartbeat", { ...handle, reason });
    requireMatch(proof?.deploymentId === deploymentId && proof.fence === handle.fence && proof.leaseId === handle.leaseId
      && proof.phase === "RECOVERY_REQUIRED" && Date.parse(proof.expiresAt) > Date.now(), "HEARTBEAT");
  }
  await heartbeat();
  const rollback = await deps.lease("get_rollback", handle);
  checkRollback(rollback, status);
  const baseline = { gitSha: retained.baseline, imageTag: status.release.baselineImageTag, version: status.release.baselineVersion };

  async function checkExclusivePair() {
    const apps = {};
    for (const role of roles) {
      const state = await deps.readApp({ target, role, release, imageDigest: retained[role] });
      verifyForwardRole(role, state, status, rollback, baseline, release, managedAzureRevisionSuffix({
        ...status.originatingLease, role, phase: "forward",
      }));
      apps[role] = state;
    }
    const ownership = await snapshotManagedAzureExclusiveActivation(deps, target, apps, { onProgress: heartbeat });
    requireMatch(isDeepStrictEqual(ownership, rollback.exclusiveActivation), "EXCLUSIVE_CONFIGURATION");
  }

  await checkExclusivePair();
  const observed = await deps.observeNewRelease({ deploymentId, target, origin: status.origin, release,
    imageDigests: { web: retained.web, worker: retained.worker }, durationMs: 15 * 60_000, onProgress: heartbeat });
  requireMatch(observed?.verified === true && observed.durationMs === 15 * 60_000, "OBSERVATION");
  await checkExclusivePair();
  await checkRuntime(deps, status, release);
  requireMatch(isDeepStrictEqual(receipt, await checkReceipt(deps, status, release)), "RECEIPT_CHANGED");
  await heartbeat();
  const result = await deps.lease("finalize_success", { ...handle, reason }).catch(() => null);
  requireMatch(result?.status === "SUCCEEDED" && result.fence === handle.fence && result.deploymentId === deploymentId
    && result.releaseImageTag === release.imageTag && result.releaseVersion === release.version, "FINALIZATION_UNCONFIRMED");
  return plan;
}

function dependencies(env) {
  const { owner, lease, authPreflight, readApp, readExclusiveState, readRevisionState, observeNewRelease } =
    runtimeDependencies(env, { requireForwardAdmission: true });
  return {
    ...recoveryReader(env), owner, authPreflight, readApp, readExclusiveState, readRevisionState,
    observeNewRelease, registryDigest, health: release => webHealth(release, fetch),
    lease(operation, args) {
      requireMatch(["claim_recovery", "heartbeat", "get_rollback", "finalize_success"].includes(operation), "OPERATION");
      return lease(operation, args);
    },
  };
}

async function main(mode, env) {
  requireMatch(mode === "plan" || mode === "execute", "MODE");
  await checkSource(env);
  const deps = dependencies(env);
  const summary = line => appendFileSync(env.GITHUB_STEP_SUMMARY, line + "\n");
  if (mode === "plan") {
    const { plan } = await planReconciliation(env, deps);
    appendFileSync(env.GITHUB_OUTPUT, "plan=" + plan + "\nserving_sha=" + retained.sha + "\nweb_digest=" + retained.web + "\n");
    summary("### Retain Selfserve " + retained.sha + " · plan " + plan);
    summary("Run " + retained.run + ", fence " + retained.fence + ". Original worker receipt and both running images verified.");
    summary("After validation and approval, claim this fence, verify the V3 rollback record, observe for 15 minutes and record acceptance. No deployment or schema or flag changes.");
    return;
  }
  await approved(env);
  const plan = await reconcile(env, deps);
  appendFileSync(env.GITHUB_OUTPUT, "plan=" + plan + "\n");
  summary("Ops confirmed forward success for " + retained.sha + " after fresh observation. Verify both acceptance variables in the recording job.");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv[2], process.env).catch(error => {
    const code = error instanceof Stop ? error.message : "EVIDENCE_UNAVAILABLE";
    console.error("::error::Reconciliation stopped (" + code + "). Inspect Ops and both acceptance variables before any further action. Do not replay.");
    process.exitCode = 1;
  });
}
