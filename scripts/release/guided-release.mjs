import { timeSelfserveUpdate } from "./selfserve-timing.mjs";
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { managedAzureFailureDetail, runManagedAzureReleaseTransaction, runtimeDependencies } from "./managed-azure-release-transaction.mjs";
import { verifyPreflight } from "./managed-azure-single-run-preflight.mjs";
import { SELFSERVE_RELEASE_HOST_ID } from "./managed-azure-selfserve-profile.mjs";

const repository = "Corgtexdotcom/corgtex";
const approvalEnvironment = "selfserve-release-approval";
const operators = new Set(["puncar-dev", "beepto-codex", "Corgtex-builder"]);
const sha = /^[a-f0-9]{40}$/;
const digest = /^sha256:[a-f0-9]{64}$/;
class Stop extends Error {}
function requireFact(value, message) {
  if (!value) throw new Stop(message);
}
function opsSummary({ ops }) {
  if (!ops) return "";
  const status = ops.httpStatus ? `HTTP ${ops.httpStatus}, ` : "";
  return ` Ops rejected ${ops.operation} (${status}${ops.code}).`;
}

export function trustedRun(env) {
  requireFact(env.GITHUB_REPOSITORY === repository && env.GITHUB_EVENT_NAME === "workflow_dispatch"
    && env.GITHUB_WORKFLOW_REF === repository + "/.github/workflows/guided-release.yml@refs/heads/main"
    && env.GITHUB_REF === "refs/heads/main" && env.GITHUB_REF_PROTECTED === "true"
    && env.GITHUB_RUN_ATTEMPT === "1" && operators.has(env.GITHUB_ACTOR)
    && sha.test(env.GITHUB_SHA) && env.RELEASE_INPUT_DEPLOYMENT_ID === SELFSERVE_RELEASE_HOST_ID
    && env.RELEASE_INPUT_RELEASE_SHA === env.GITHUB_SHA && env.RELEASE_INPUT_WORKLOAD_CLASS === "ACTIVE_CLIENT_PRIMARY",
  "Start a fresh Selfserve run on protected main with an authorized owner. Do not rerun a previous plan.");
  const reason = env.RELEASE_INPUT_REASON ?? "";
  requireFact(reason.trim().length >= 8 && reason.length <= 256 && !/[\r\n]/.test(reason),
    "Give a short public-safe reason of 8–256 characters.");
}

async function github(path) {
  const response = await fetch("https://api.github.com/repos/" + repository + "/" + path, {
    headers: { Authorization: "Bearer " + process.env.GITHUB_TOKEN, Accept: "application/vnd.github+json" },
    redirect: "error", signal: AbortSignal.timeout(20000),
  });
  requireFact(response.ok, "Unable to verify GitHub Actions evidence. Check Actions read permission and the run history.");
  return response.json();
}

// Only exact full-suite results from this repository qualify. A docs route
// reports green wrappers too, so require real build, DB, native and shard jobs.
export async function fullCiRun(source, read = github) {
  const { workflow_runs: runs } = await read("actions/workflows/ci.yml/runs?branch=main&head_sha=" + source + "&per_page=100");
  const last = runs.find(run => run.head_branch === "main" && run.head_sha === source
    && run.head_repository?.full_name === repository && ["push", "workflow_dispatch"].includes(run.event));
  if (!last || last.conclusion !== "success" || last.status !== "completed") return null;
  const { jobs } = await read("actions/runs/" + last.id + "/jobs?per_page=100");
  const required = ["Lint, Typecheck & Native Checks", "Lint, Typecheck & Test", "Build application and site",
    "Verify database fixtures and schema", ...Array.from({ length: 5 }, (_, i) => "Unit & Integration Tests (" + (i + 1) + "/5)")];
  return required.every(name => jobs.some(job => job.name === name && job.conclusion === "success")) ? last.id : null;
}

export async function approved(env, read = github) {
  // A missing environment is created without protection by GitHub. A successful
  // environment job alone is therefore insufficient evidence of approval.
  const reviews = await read("actions/runs/" + env.GITHUB_RUN_ID + "/approvals");
  requireFact(reviews.some(r => r.state === "approved" && operators.has(r.user?.login)
    && r.environments?.some(e => e.name === approvalEnvironment)),
  "Missing owner approval for this run. Configure required reviewers on selfserve-release-approval.");
}

export async function guidedTransaction(env, execute, deps, now = Date.now) {
  const { baseline_sha: baseline, baseline_version: version, recovery_sha: recovery } = JSON.parse(env.READINESS);
  const images = JSON.parse(env.PROVEN_IMAGES);
  const validUntil = Date.parse(env.INVENTORY_EXPIRY);
  requireFact(sha.test(baseline) && sha.test(recovery) && recovery !== env.GITHUB_SHA
    && ["web_digest", "worker_digest", "recovery_web_digest", "recovery_worker_digest", "baseline_web_digest"]
      .every(key => digest.test(images[key])), "Missing source or immutable image proof. Prepare both pairs again.");
  const input = {
    deploymentId: SELFSERVE_RELEASE_HOST_ID, workloadClass: "ACTIVE_CLIENT_PRIMARY",
    releaseSha: env.GITHUB_SHA, releaseVersion: baseline === env.GITHUB_SHA ? version : "main-" + env.GITHUB_SHA.slice(0, 12),
    inventoryRef: env.INVENTORY_REF, inventorySha256: env.INVENTORY_HASH,
    acrName: env.MANAGED_AZURE_ACR_NAME, acrResourceGroup: env.MANAGED_AZURE_ACR_RESOURCE_GROUP,
    reason: env.RELEASE_INPUT_REASON, execute,
  };
  function fresh() {
    requireFact(validUntil > now(), "Inventory expired. Preview a new release before approval.");
  }
  fresh();
  let plan, schemaDigest, recoveryDigest;
  const result = await runManagedAzureReleaseTransaction(input, {
    ...deps,
    // Compare the same values the transaction will use to prepare rollback
    // and import. Never resolve a mutable tag again after this comparison.
    verifyPlan({ rollback, baselineRelease, targetDigest }) {
      fresh();
      const r = rollback.compatibleRecovery;
      requireFact(rollback.schemaVersion === 3 && r.activationPolicy === "EXCLUSIVE"
        && baselineRelease.gitSha === baseline && baselineRelease.version === version
        && rollback.previous.web.image.endsWith("@" + images.baseline_web_digest)
        && rollback.incoming.webDigest === images.web_digest && rollback.incoming.workerDigest === images.worker_digest
        && r.gitSha === recovery && r.web.digest === images.recovery_web_digest && r.worker.digest === images.recovery_worker_digest,
      "Serving baseline or image proof changed. Stop and prepare a new plan.");
      schemaDigest = rollback.incoming.schemaApprovalDigest;
      recoveryDigest = r.schemaCompatibilityApprovalDigest;
      // Hash only, never log templates or private control-plane inputs.
      plan = createHash("sha256").update(JSON.stringify({
        run: env.GITHUB_RUN_ID, input: { ...input, execute: false }, validUntil, targetDigest, rollback,
        recordAcceptance: env.RECORD_ACCEPTANCE === "true",
      })).digest("hex");
      if (execute) requireFact(plan === env.APPROVED_PLAN, "The preview changed after approval. Start a new run.");
    },
  });
  requireFact(plan, "Transaction did not bind the expected preview.");
  if (!execute) verifyPreflight(result, input);
  else requireFact(result.status === "SUCCEEDED" || (result.status === "ALREADY_CURRENT" && result.providerEffects === 0
      && result.verificationEffect === "AUTHENTICATED_DIAGNOSTIC_AND_OBSERVATION"),
    result.status === "RECOVERY_REQUIRED" ? "RECOVERY_REQUIRED. Stop all writers and inspect the retained V3 recovery record." + opsSummary(result)
      : "Release ended in " + result.status + ". Inspect both roles and the recorded lease before another attempt.");
  return { plan, result, schemaDigest, recoveryDigest };
}

async function main(mode, env) {
  trustedRun(env);
  const output = (name, value) => appendFileSync(env.GITHUB_OUTPUT, name + "=" + value + "\n");
  const summary = value => appendFileSync(env.GITHUB_STEP_SUMMARY, value + "\n");
  if (mode === "ci") {
    const run = await fullCiRun(env.GITHUB_SHA);
    output("validated", Boolean(run));
    summary(run ? "Reused full CI run " + run + " on " + env.GITHUB_SHA : "Running full CI for " + env.GITHUB_SHA);
    return;
  }
  if (mode === "approval") return approved(env);
  requireFact(["preview", "execute"].includes(mode), "Unknown release operation.");
  const execute = mode === "execute";
  const { plan, result, schemaDigest, recoveryDigest } = await timeSelfserveUpdate(
    { deploymentId: env.RELEASE_INPUT_DEPLOYMENT_ID, execute }, () => guidedTransaction(env, execute, runtimeDependencies(env)));
  output("plan", plan);
  summary("### Selfserve • " + result.status + "\n\nRelease " + result.releaseSha + "\n\nPlan " + plan);
  if (mode === "preview") {
    const target = JSON.parse(env.READINESS);
    const images = JSON.parse(env.PROVEN_IMAGES);
    summary(["", "Target " + SELFSERVE_RELEASE_HOST_ID, "Serving " + target.baseline_sha,
      env.RECORD_ACCEPTANCE === "true" ? "After verified deployment, record this image and revision as accepted." : "Acceptance recording is manual.",
      "Candidate web " + images.web_digest, "Candidate worker " + images.worker_digest,
      "Recovery " + target.recovery_sha, "Recovery web " + images.recovery_web_digest,
      "Recovery worker " + images.recovery_worker_digest, "Schema approval " + schemaDigest, "Recovery approval " + recoveryDigest,
      "Inventory " + result.inventorySha256 + " valid until " + env.INVENTORY_EXPIRY,
      result.status === "ALREADY_CURRENT" ? "Verify in place without a new rollout."
        : "Exclusive activation drains both writers. Expect a short interruption. Review the migration and recovery proofs before approving.",
    ].join("\n\n"));
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv[2], process.env).catch(error => {
    const detail = managedAzureFailureDetail(error);
    const message = error instanceof Stop ? error.message : (detail.failureCode ?? "Managed release check failed.") + opsSummary(detail);
    console.error("::error::" + message);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, "### Stopped\n\n" + message + "\n");
    process.exitCode = 1;
  });
}
