import { appendFileSync } from "node:fs";
import { SELFSERVE_RELEASE_HOST_ID, SELFSERVE_RELEASE_ORIGIN } from "./managed-azure-selfserve-profile.mjs";

const intervalMs = 10_000;

function duration(ms) {
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

// Measure reachability independently of release acceptance. Both the old and
// new versions count as available. Never pass credentials or log a response.
export async function timeSelfserveUpdate({ deploymentId, execute }, run, summary = process.env.GITHUB_STEP_SUMMARY) {
  if (!execute || deploymentId !== SELFSERVE_RELEASE_HOST_ID || !summary) return run();

  const started = performance.now();
  const stop = new AbortController();
  let checks = 0, failures = 0, probeErrors = 0;
  let firstFailed = false, downSince = null, unavailableMs = 0;

  async function sample() {
    const at = performance.now();
    let healthy = false;
    try {
      const response = await fetch(SELFSERVE_RELEASE_ORIGIN + "/api/health", {
        redirect: "error", cache: "no-store", credentials: "omit",
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(4_000)]),
      });
      if (response.ok) {
        const body = await response.json();
        healthy = body?.status === "ok" && body.service === "web" && body.database === "up" && body.schema === "ready";
      } else {
        await response.body?.cancel();
      }
    } catch {
      if (stop.signal.aborted) return;
      probeErrors++;
    }
    if (stop.signal.aborted) return;
    if (!checks) firstFailed = !healthy;
    checks++;
    if (!healthy) {
      failures++;
      downSince ??= at;
    } else if (downSince !== null) {
      unavailableMs += at - downSince;
      downSince = null;
    }
  }

  void sample();
  const timer = setInterval(sample, intervalMs).unref();
  try {
    return await run();
  } finally {
    clearInterval(timer);
    stop.abort();
    let gap = failures ? "about " + duration(unavailableMs) : "none observed";
    if (checks < 2) gap = "too few checks";
    else if (downSince !== null) gap = "incomplete, last check failed";
    else if (firstFailed) gap = "incomplete, first check failed";
    try {
      appendFileSync(summary, [
        "### Selfserve timing", "",
        "- Command including verification — " + duration(performance.now() - started),
        "- Public web interruption from this runner — " + gap,
        `- Health checks every ${intervalMs / 1000}s — ${checks} completed, ${failures} failed (probe errors included — ${probeErrors})`,
        "", "",
      ].join("\n"));
    } catch { /* Measurement must never change the release result. */ }
  }
}
