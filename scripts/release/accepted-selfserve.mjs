// Only the two existing repository variables below are in scope. The dedicated
// credential is never passed to app code, validation fixtures, or build steps.
import { pathToFileURL } from "node:url";
import { scheduledHealth } from "../production-scheduled-health.mjs";
import { trustedRun } from "./guided-release.mjs";
import { retained } from "./retained-selfserve.mjs";
import { isReleaseOwner } from "./release-operator.mjs";

const web = "SELFSERVE_ISOLATED_WEB_IMAGE";
const accepted = "SELFSERVE_VALIDATION_ACCEPTED_SHA";
const base = "https://api.github.com/repos/Corgtexdotcom/corgtex/actions/variables/";
const prefix = "ghcr.io/corgtexdotcom/corgtex/web@";
const sha = /^[a-f0-9]{40}$/;
const digest = /^sha256:[a-f0-9]{64}$/;
function requireProof(ok, code) {
  if (!ok) throw new Error("ACCEPTANCE_RECORD_" + code);
}

export async function recordSelfserve(mode, env, { fetchImpl = fetch, health = scheduledHealth } = {}) {
  await trustedRun(env);
  requireProof(mode === "check" || mode === "record", "INVALID_MODE");
  requireProof(env.RECORD_TOKEN?.trim(), "TOKEN_MISSING");
  const reconcile = env.OPERATION === "reconcile" && env.AUTO_OPERATION === "reconcile"
    && isReleaseOwner(env.GITHUB_ACTOR) && env.AUTO_CREDENTIAL_SOURCE === "dedicated" && env.AUTO_RECORD_ACCEPTANCE === "true";
  requireProof(env.CREDENTIAL_SOURCE === "dedicated" && (env.OPERATION === "release" || reconcile)
    && env.RECORD_ACCEPTANCE === "true", "NOT_REQUESTED");
  // The verifier is newer than the serving source during a retained release.
  // Never use a dispatch input to choose the SHA or digest to write.
  const servingSha = reconcile ? retained.sha : env.GITHUB_SHA;
  const { BASELINE, BASELINE_DIGEST, WEB_DIGEST } = reconcile
    ? { BASELINE: retained.baseline, BASELINE_DIGEST: retained.baselineWeb, WEB_DIGEST: retained.web } : env;
  requireProof(sha.test(BASELINE) && digest.test(BASELINE_DIGEST) && digest.test(WEB_DIGEST), "INVALID_PAIR");
  requireProof(BASELINE !== servingSha || BASELINE_DIGEST === WEB_DIGEST, "INCONSISTENT_PAIR");
  const request = async (name, value) => {
    const read = value === undefined;
    const response = await fetchImpl(base + name, {
      method: read ? "GET" : "PATCH", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { Authorization: "Bearer " + env.RECORD_TOKEN, Accept: "application/vnd.github+json",
        "Content-Type": "application/json" },
      ...(read ? {} : { body: JSON.stringify({ name, value }) }),
    });
    requireProof(response.status === (read ? 200 : 204), read ? "READ_FAILED" : "WRITE_FAILED");
    if (read) {
      const data = await response.json();
      requireProof(data.name === name, "WRONG_VARIABLE");
      return data.value;
    }
  };
  const checkPair = async (version, image) => {
    requireProof(await request(accepted) === version && await request(web) === prefix + image, "DRIFT");
  };
  if (mode === "check") {
    await checkPair(BASELINE, BASELINE_DIGEST);
    return;
  }
  requireProof(env.EXECUTE === "success" && env.VALIDATION === "success" && env.APPROVAL === "success"
    && env.SMOKE === "true" && env.FOCUS === "true" && env.OBSERVED === "true" && env.VERIFIED_SHA === servingSha
    && /^[a-f0-9]{64}$/.test(env.APPROVED_PLAN) && env.EXECUTED_PLAN === env.APPROVED_PLAN, "UNVERIFIED");
  requireProof((await health({ acceptedSha: servingSha })).ok, "HEALTH_DRIFT");
  await checkPair(BASELINE, BASELINE_DIGEST);
  if (servingSha === BASELINE) return;
  // GitHub has no multi-variable transaction. Write and verify the image first,
  // keeping the old accepted SHA as a stop if the second operation fails.
  await request(web, prefix + WEB_DIGEST);
  await checkPair(BASELINE, WEB_DIGEST);
  await request(accepted, servingSha);
  await checkPair(servingSha, WEB_DIGEST);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  recordSelfserve(process.argv[2], process.env).catch(error => {
    const code = /^ACCEPTANCE_RECORD_[A-Z_]+$/.test(error.message) ? error.message : "ACCEPTANCE_RECORD_UNAVAILABLE";
    console.error("::error::" + code + ". Reconcile the serving pair and both repository variables before another release.");
    process.exitCode = 1;
  });
}
