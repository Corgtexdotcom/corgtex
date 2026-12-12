import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { fullReleaseSha, SELFSERVE_VALIDATION_TARGET } from "./lib/selfserve-validation-target.mjs";
import { readOpsPublicHealth } from "./ops-public-health.mjs";
import { healthPayloadMismatch, healthReleaseValidationMismatch } from "./railway-smoke.mjs";

function safeSha(value) {
  try { return fullReleaseSha(value); } catch { return null; }
}

// Never echo error bodies, server-controlled messages or unvalidated settings
// into the public log. This checks availability and drift, not release acceptance.
async function selfserveHealth(fetchImpl) {
  const response = await fetchImpl(`${SELFSERVE_VALIDATION_TARGET.origin}/api/health`, {
    method: "GET", redirect: "error", signal: AbortSignal.timeout(10_000),
    headers: { Accept: "application/json", "Cache-Control": "no-cache" },
  });
  if (!response.ok || response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") return null;
  const health = await response.json();
  const runtime = health?.release?.runtime;
  const sha = runtime?.evidence === "baked" && safeSha(runtime.gitSha);
  if (!sha || healthPayloadMismatch(response, health)
    || healthReleaseValidationMismatch(health, sha, { requireConfiguredMatch: true })) return null;
  return sha;
}

export async function scheduledHealth({ acceptedSha, fetchImpl = fetch }) {
  const accepted = safeSha(acceptedSha);
  const [serving, ops] = await Promise.all([
    selfserveHealth(fetchImpl).catch(() => null),
    readOpsPublicHealth({ fetchImpl }).then(() => true, () => false),
  ]);
  const lines = [
    "## Public web health",
    `- Selfserve baked SHA · ${serving ?? "unverified"}`,
    `- Accepted SHA · ${accepted ?? "missing or invalid"}`,
    `- Ops · ${ops ? "healthy" : "unverified"}`,
  ];
  if (!serving || !ops) lines.push("Check public health, database and schema readiness for each unverified host.");
  if (!accepted || (serving && accepted !== serving)) {
    lines.push("Reconcile the release record and run explicit validation before updating SELFSERVE_VALIDATION_ACCEPTED_SHA.");
  }
  return { ok: Boolean(ops && serving && serving === accepted), summary: lines.join("\n") + "\n" };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const result = await scheduledHealth({ acceptedSha: process.env.SELFSERVE_VALIDATION_ACCEPTED_SHA });
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, result.summary);
  console.log(result.summary);
  if (!result.ok) process.exitCode = 1;
}
